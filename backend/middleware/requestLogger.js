import { randomUUID } from "node:crypto";
import logger from "../config/logger.js";

export const requestLogger = (req, res, next) => {
  const requestId = randomUUID();
  const startedAt = process.hrtime.bigint();
  const requestPath = req.path;
  req.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);

  res.on("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const details = {
      requestId,
      method: req.method,
      path: requestPath,
      statusCode: res.statusCode,
      durationMs: Number(durationMs.toFixed(2)),
    };

    if (res.statusCode >= 500) logger.error("HTTP request completed", details);
    else if (res.statusCode >= 400) logger.warn("HTTP request completed", details);
    else logger.info("HTTP request completed", details);
  });

  next();
};
