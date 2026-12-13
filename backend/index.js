import "dotenv/config";

import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import http from "node:http";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { Server } from "socket.io";
import swaggerUi from "swagger-ui-express";

import connectDB from "./config/db.js";
import { isDatabaseReady } from "./config/db.js";
import { listenAfterDatabaseReady } from "./config/serverStartup.js";
import logger from "./config/logger.js";
import { isAllowedConfiguredOrigin, isAllowedRequestOrigin } from "./config/origins.js";
import { validateEnvironment } from "./config/environment.js";
import { openApiSpec } from "./config/swagger.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { notFoundHandler } from "./middleware/notFound.js";
import { requestLogger } from "./middleware/requestLogger.js";
import { csrfProtection } from "./middleware/csrfProtection.js";
import userRouter from "./routes/user.routes.js";
import authRouter from "./routes/auth.routes.js";
import shopRouter from "./routes/shop.routes.js";
import itemRouter from "./routes/item.routes.js";
import orderRouter from "./routes/order.routes.js";
import deliveryRouter from "./routes/delivery.routes.js";
import paymentRouter from "./routes/payment.routes.js";
import notificationRouter from "./routes/notification.routes.js";
import { createHealthRouter } from "./routes/health.routes.js";
import { razorpayWebhook } from "./controllers/payment.controller.js";
import { startPaymentReconciliationWorker, stopPaymentReconciliationWorker } from "./services/paymentReconciliation.worker.js";
import User from "./models/user.model.js";
import Order from "./models/order.model.js";
import { registerDeliveryTrackingSocketHandlers } from "./services/deliveryTracking.service.js";

const startupConfiguration = validateEnvironment();
if (!startupConfiguration.valid) {
  const startupError = {
    level: "error",
    message: "Application startup configuration is invalid",
    event: "startup.configuration.invalid",
    nodeEnv: startupConfiguration.nodeEnv || "missing",
    issues: startupConfiguration.issues,
  };
  logger.error(startupError.message, { event: startupError.event, nodeEnv: startupError.nodeEnv, issues: startupError.issues });
  try { process.stderr.write(`${JSON.stringify(startupError)}\n`); } catch { /* Preserve a clear exit even if stderr is unavailable. */ }
  process.exit(1);
}

const app = express();
const corsOptions = {
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
};

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    ...corsOptions,
    origin(origin, callback) {
      if (!origin || isAllowedConfiguredOrigin(origin)) return callback(null, true);
      return callback(new Error("The Socket.IO CORS policy does not allow this origin."), false);
    },
  },
});
app.set("io", io);

const readCookie = (header, name) => {
  const entry = header?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  if (!entry) return undefined;
  try { return decodeURIComponent(entry.slice(name.length + 1)); } catch { return undefined; }
};

io.use(async (socket, next) => {
  try {
    const token = readCookie(socket.handshake.headers.cookie, "token");
    if (!token) return next(new Error("Authentication required."));
    const claims = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(claims.id || claims._id).select("role tokenVersion").lean();
    if (!user || Number(claims.tokenVersion || 0) !== Number(user.tokenVersion || 0)) return next(new Error("Authentication required."));
    socket.data.user = { id: (claims.id || claims._id).toString(), role: user.role };
    return next();
  } catch {
    return next(new Error("Authentication required."));
  }
});

io.on("connection", (socket) => {
  logger.debug("Socket.IO client connected");
  registerDeliveryTrackingSocketHandlers(io, socket);
  // Private events are addressed to user ID rooms; join only the verified identity's room.
  socket.join(socket.data.user.id);
  socket.on("joinRoom", (id) => {
    if (!mongoose.isValidObjectId(id)) return;
    const userId = socket.data.user.id;
    void Order.exists({ $or: [
      { _id: id, user: userId },
      { _id: id, shopOrders: { $elemMatch: { owner: userId } } },
      { _id: id, shopOrders: { $elemMatch: { deliveryBoy: userId } } },
      { shopOrders: { $elemMatch: { _id: id, owner: userId } } },
      { shopOrders: { $elemMatch: { _id: id, deliveryBoy: userId } } },
    ] }).then((authorized) => {
      if (authorized) socket.join(id.toString());
      else logger.warn("Socket.IO room join denied", { requestId: socket.id, roomType: "order" });
    }).catch((error) => logger.warn("Socket.IO room authorization failed", { errorName: error.name }));
  });
  socket.on("joinUserRoom", (userId) => {
    if (userId?.toString() === socket.data.user.id) socket.join(socket.data.user.id);
    else logger.warn("Socket.IO user room join denied", { requestId: socket.id });
  });
  socket.on("joinDeliveryRoom", () => {
    if (socket.data.user.role === "deliveryBoy") socket.join("delivery_drivers_room");
    else logger.warn("Socket.IO delivery room join denied", { requestId: socket.id });
  });
  socket.on("disconnect", () => logger.debug("Socket.IO client disconnected"));
});

app.use(requestLogger);
app.use((req, res, next) => cors({
  ...corsOptions,
  origin(origin, callback) {
    if (!origin || isAllowedRequestOrigin(origin, req)) return callback(null, true);
    return callback(new Error("The CORS policy does not allow this origin."), false);
  },
})(req, res, next));
// Razorpay signs the exact byte sequence; this route must run before express.json().
app.post("/api/payment/webhook", express.raw({ type: "application/json", limit: "1mb" }), razorpayWebhook);
app.use(csrfProtection);
app.use(express.json());
app.use(cookieParser());

app.use("/health", createHealthRouter(isDatabaseReady));

app.get("/api-docs/openapi.json", (_req, res) => res.json(openApiSpec));
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(openApiSpec, {
  customSiteTitle: "Vingo Backend API",
  swaggerOptions: { persistAuthorization: true, withCredentials: true },
}));

app.use("/api/auth", authRouter);
app.use("/api/user", userRouter);
app.use("/api/item", itemRouter);
app.use("/api/orders", orderRouter);
app.use("/api/v1/shops", shopRouter);
app.use("/api/delivery", deliveryRouter);
app.use("/api/payment", paymentRouter);
app.use("/api/notifications", notificationRouter);

app.use(notFoundHandler);
app.use(errorHandler);

const PORT = process.env.PORT || 8000;
server.on("error", (error) => logger.error("HTTP server error", { error: { name: error.name, code: error.code } }));
void listenAfterDatabaseReady({
  server,
  port: PORT,
  connectDB,
  onReady: () => {
    logger.info("HTTP server listening after database and index readiness", { port: PORT });
    startPaymentReconciliationWorker({ io });
  },
  onFailure: () => {
    logger.error("HTTP server startup aborted because database readiness failed");
    process.exitCode = 1;
  },
}).catch(async (error) => {
  logger.error("HTTP server failed to start", { error: { name: error.name, code: error.code } });
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});

let isShuttingDown = false;
const shutdown = (signal) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  logger.info("Graceful shutdown started", { signal });
  stopPaymentReconciliationWorker();
  const forceExit = setTimeout(() => {
    logger.error("Graceful shutdown timed out", { signal });
    process.exit(1);
  }, 10_000);
  forceExit.unref();

  io.close(async () => {
    try {
      await mongoose.disconnect();
      logger.info("MongoDB disconnected during shutdown");
      clearTimeout(forceExit);
      logger.end();
      logger.once("finish", () => process.exit(0));
    } catch (error) {
      logger.error("Shutdown cleanup failed", { error: { name: error.name, code: error.code } });
      clearTimeout(forceExit);
      process.exit(1);
    }
  });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
