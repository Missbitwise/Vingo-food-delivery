import mongoose from "mongoose";
import logger from "./logger.js";
import "../models/user.model.js";
import "../models/shop.model.js";
import "../models/item.model.js";
import "../models/order.model.js";
import "../models/deliveryAssignment.model.js";
import "../models/Review.js";
import "../models/payment.model.js";
import "../models/paymentTransaction.model.js";
import "../models/paymentWebhookEvent.model.js";
import "../models/shopOrderNotification.model.js";
import "../models/customerNotification.model.js";

let indexesReady = false;
let databaseReady = false;
let hasConnected = false;

mongoose.connection.on("connected", () => {
  hasConnected = true;
  databaseReady = indexesReady;
  logger.info("MongoDB connection established", { database: mongoose.connection.name });
});
mongoose.connection.on("reconnected", () => {
  databaseReady = indexesReady;
  logger.info("MongoDB connection restored", { database: mongoose.connection.name });
});
mongoose.connection.on("disconnected", () => {
  databaseReady = false;
  if (hasConnected) logger.warn("MongoDB connection lost");
  else logger.debug("MongoDB is not connected yet");
});
mongoose.connection.on("error", (error) => logger.error("MongoDB connection error", { error: { name: error.name, code: error.code } }));

export const initializeModelIndexes = async (models = Object.values(mongoose.models)) => {
  // Model.init() waits for each declared index to be created or verified.
  await Promise.all(models.map((model) => model.init()));
};

export const isDatabaseReady = () => databaseReady && mongoose.connection.readyState === 1;

export const connectDB = async ({
  uri = process.env.MONGO_URL,
  connect = mongoose.connect.bind(mongoose),
  disconnect = mongoose.disconnect.bind(mongoose),
  models = Object.values(mongoose.models),
} = {}) => {
  indexesReady = false;
  databaseReady = false;
  try {
    if (!uri) throw new Error("MONGO_URL is not configured.");
    await connect(uri);
    await initializeModelIndexes(models);
    indexesReady = true;
    databaseReady = true;
    return true;
  } catch (error) {
    indexesReady = false;
    databaseReady = false;
    logger.error("MongoDB connection or index initialization failed", { error: { name: error.name, code: error.code } });
    try { await disconnect(); }
    catch (disconnectError) { logger.warn("MongoDB cleanup after startup failure failed", { error: { name: disconnectError.name, code: disconnectError.code } }); }
    return false;
  }
};

export default connectDB;
