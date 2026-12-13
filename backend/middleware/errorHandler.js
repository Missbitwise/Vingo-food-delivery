import logger from "../config/logger.js";

export const errorHandler = (error, req, res, next) => {
  const candidateStatus = Number(error.status || error.statusCode);
  const statusCode = Number.isInteger(candidateStatus) && candidateStatus >= 400 && candidateStatus < 600
    ? candidateStatus
    : 500;
  const isServerError = statusCode >= 500;

  logger.log({
    level: isServerError ? "error" : "warn",
    message: "Unhandled HTTP error",
    requestId: req.requestId,
    method: req.method,
    path: req.route?.path ? `${req.baseUrl || ""}${req.route.path}` : req.path,
    statusCode,
    error,
  });

  if (res.headersSent) return next(error);
  const message = process.env.NODE_ENV === "production"
    ? (statusCode === 404 ? "Route not found." : isServerError ? "Internal server error." : "Request could not be processed.")
    : (statusCode === 404 ? "Route not found." : error.message || "Request failed.");
  return res.status(statusCode).json({ success: false, message, requestId: req.requestId });
};
