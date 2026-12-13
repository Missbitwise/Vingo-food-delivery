import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "dotenv/config";
import winston from "winston";
import DailyRotateFile from "winston-daily-rotate-file";

const isProduction = process.env.NODE_ENV === "production";
const defaultLevel = isProduction ? "info" : "debug";
const supportedLogLevels = new Set(Object.keys(winston.config.npm.levels));
const configuredLogLevel = process.env.LOG_LEVEL || defaultLevel;
const logLevel = supportedLogLevels.has(configuredLogLevel) ? configuredLogLevel : defaultLevel;
const logDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../logs");
const reportToStderr = (record) => {
  try { process.stderr.write(`${JSON.stringify(record)}\n`); }
  catch { /* Never let a failed fallback logger prevent startup or request handling. */ }
};

const sensitiveKey = /(password|passwd|token|authorization|cookie|secret|otp|signature|api[_-]?key)/i;
const sensitiveText = [
  /(\b(?:password|passwd|token|authorization|cookie|secret|otp|signature|api[_-]?key)\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi,
  /\beyJ[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]{8,}\b/g,
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
];

const redactText = (value) => {
  let result = value;
  result = result.replace(sensitiveText[0], "$1[REDACTED]");
  result = result.replace(sensitiveText[1], "[REDACTED_TOKEN]");
  return result.replace(sensitiveText[2], "[REDACTED_EMAIL]");
};

const sanitize = (value, seen = new WeakSet()) => {
  if (typeof value === "string") return redactText(value);
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (value instanceof Error) {
    return {
      name: value.name,
      ...(value.stack ? { stack: redactText(value.stack.split("\n").slice(1).join("\n")) } : {}),
      ...(value.code ? { code: value.code } : {}),
    };
  }
  if (Array.isArray(value)) return value.map((entry) => sanitize(entry, seen));
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
    key,
    sensitiveKey.test(key) ? "[REDACTED]" : sanitize(entry, seen),
  ]));
};

const redactFormat = winston.format((info) => {
  for (const key of Object.keys(info)) {
    info[key] = sensitiveKey.test(key) ? "[REDACTED]" : sanitize(info[key]);
  }
  return info;
});
const baseFormat = winston.format.combine(
  winston.format.errors({ stack: true }),
  winston.format.timestamp(),
  redactFormat(),
);

const developmentFormat = winston.format.combine(
  baseFormat,
  winston.format.colorize({ all: true }),
  winston.format.printf(({ timestamp, level, message, ...metadata }) => {
    const context = Object.keys(metadata).length ? ` ${JSON.stringify(metadata)}` : "";
    return `${timestamp} ${level}: ${message}${context}`;
  }),
);

const productionFormat = winston.format.combine(baseFormat, winston.format.json());
const transports = [new winston.transports.Console({ format: isProduction ? productionFormat : developmentFormat })];
const exceptionHandlers = [];
const rejectionHandlers = [];
const fileTransports = [];

if (isProduction) {
  try {
    // Create file transports during startup, never in the request path. Console remains
    // available if the deployment filesystem is read-only or the log volume is unavailable.
    fs.mkdirSync(logDirectory, { recursive: true });
    const createRotatingTransport = (filename) => new DailyRotateFile({
      dirname: logDirectory,
      filename,
      datePattern: "YYYY-MM-DD",
      maxSize: "20m",
      maxFiles: "14d",
      zippedArchive: true,
      level: logLevel,
      format: productionFormat,
    });
    const applicationFile = createRotatingTransport("application-%DATE%.log");
    const exceptionFile = createRotatingTransport("exceptions-%DATE%.log");
    const rejectionFile = createRotatingTransport("rejections-%DATE%.log");
    fileTransports.push(applicationFile, exceptionFile, rejectionFile);
    transports.push(applicationFile);
    exceptionHandlers.unshift(exceptionFile);
    rejectionHandlers.unshift(rejectionFile);
  } catch (error) {
    reportToStderr({ level: "warn", event: "logging.file_transport_unavailable", errorName: error.name });
  }
  exceptionHandlers.unshift(new winston.transports.Console({ format: productionFormat }));
  rejectionHandlers.unshift(new winston.transports.Console({ format: productionFormat }));
} else {
  exceptionHandlers.push(new winston.transports.Console({ format: developmentFormat }));
  rejectionHandlers.push(new winston.transports.Console({ format: developmentFormat }));
}

let logger;
const reportTransportFailure = (error) => {
  if (logger && error?.transport) logger.remove(error.transport);
  reportToStderr({ level: "error", event: "logging.transport_failure", errorName: error?.name || "Error" });
};

for (const transport of fileTransports) {
  transport.on("error", (error) => {
    if (logger) logger.remove(transport);
    reportTransportFailure(error);
  });
}

logger = winston.createLogger({
  level: logLevel,
  levels: winston.config.npm.levels,
  defaultMeta: { service: "vingo-backend", environment: process.env.NODE_ENV || "development" },
  format: baseFormat,
  transports,
  ...(exceptionHandlers.length ? { exceptionHandlers } : {}),
  ...(rejectionHandlers.length ? { rejectionHandlers } : {}),
  exitOnError: true,
});

logger.on("error", reportTransportFailure);

export { logDirectory, redactText, sanitize };
export default logger;
