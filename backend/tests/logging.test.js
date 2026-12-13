import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import logger, { sanitize } from "../config/logger.js";
import { requestLogger } from "../middleware/requestLogger.js";
import { errorHandler } from "../middleware/errorHandler.js";

test("Winston exposes expected levels and initializes a console transport", () => {
  for (const level of ["error", "warn", "info", "debug"]) {
    assert.equal(typeof logger[level], "function");
  }
  assert.ok(logger.transports.length >= 1);
});

test("structured logging redacts credential fields, JWTs, and email addresses", () => {
  const safe = sanitize({
    password: "do-not-log",
    nested: { otp: "123456", email: "person@example.com" },
    message: "token=eyJabcdefghijk.abcdefghijk.abcdefghijk",
  });
  assert.equal(safe.password, "[REDACTED]");
  assert.equal(safe.nested.otp, "[REDACTED]");
  assert.equal(safe.nested.email, "[REDACTED_EMAIL]");
  assert.equal(safe.message, "token=[REDACTED]");
  const safeError = sanitize({ error: new Error("password=topsecret otp 123456") });
  assert.equal(safeError.error.message, undefined);
  assert.doesNotMatch(JSON.stringify(safe), /do-not-log|123456|person@example\.com|eyJabcdefghijk/);
  assert.doesNotMatch(JSON.stringify(safeError), /topsecret|123456/);
});

test("request logger records status and duration without query strings", () => {
  const originalInfo = logger.info;
  let logged;
  logger.info = (message, metadata) => { logged = { message, metadata }; };
  try {
    const res = new EventEmitter();
    let requestIdHeader;
    res.setHeader = (name, value) => { if (name === "X-Request-Id") requestIdHeader = value; };
    res.statusCode = 200;
    const req = { method: "GET", path: "/api/items", baseUrl: "/api", route: { path: "/items" } };
    let nextCalled = false;
    requestLogger(req, res, () => { nextCalled = true; });
    res.emit("finish");

    assert.equal(nextCalled, true);
    assert.match(requestIdHeader, /^[a-f\d-]{36}$/i);
    assert.equal(logged.metadata.method, "GET");
    assert.equal(logged.metadata.path, "/api/items");
    assert.equal(logged.metadata.statusCode, 200);
    assert.equal(typeof logged.metadata.durationMs, "number");
  } finally {
    logger.info = originalInfo;
  }
});

test("central error handler logs unexpected failures and hides details in production", () => {
  const originalLog = logger.log;
  const originalNodeEnv = process.env.NODE_ENV;
  let logged;
  let statusCode;
  let payload;
  logger.log = (entry) => { logged = entry; };
  process.env.NODE_ENV = "production";
  const res = {
    headersSent: false,
    status(code) { statusCode = code; return this; },
    json(body) { payload = body; return this; },
  };
  try {
    errorHandler(new Error("private database detail"), { requestId: "request-1", method: "POST", path: "/example" }, res, () => {});
    assert.equal(statusCode, 500);
    assert.equal(payload.message, "Internal server error.");
    assert.doesNotMatch(JSON.stringify(payload), /private database detail/);
    assert.equal(logged.statusCode, 500);
  } finally {
    logger.log = originalLog;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  }
});
