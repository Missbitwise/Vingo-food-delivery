import { parseClientOrigins } from "./environment.js";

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
