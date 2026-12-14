import { parseClientOrigins } from "./environment.js";
import cors from "cors";

export const getAllowedOrigins = (env = process.env) => {
  try { return parseClientOrigins(env.CLIENT_ORIGINS, { production: env.NODE_ENV === "production" }); }
  catch { return []; }
};

export const isAllowedConfiguredOrigin = (origin, env = process.env) => getAllowedOrigins(env).includes(origin);

export const isAllowedRequestOrigin = (origin, req) => {
  if (isAllowedConfiguredOrigin(origin)) return true;
  if (!req?.get("host")) return false;
  try {
    const parsedOrigin = new URL(origin);
    const forwardedProto = req.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const protocol = forwardedProto || req.protocol;
    return parsedOrigin.origin === `${protocol}://${req.get("host")}`;
  } catch {
    return false;
  }
};

// Keep the HTTP CORS policy in one place so the server and its tests exercise
// the same origin check, preflight handling, and credential settings.
export const createCorsMiddleware = () => (req, res, next) => cors({
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  origin(origin, callback) {
    if (!origin || isAllowedRequestOrigin(origin, req)) return callback(null, true);
    return callback(new Error("The CORS policy does not allow this origin."), false);
  },
})(req, res, next);
