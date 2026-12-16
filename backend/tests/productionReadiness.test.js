import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { EventEmitter } from "node:events";
import { connectDB, initializeModelIndexes, isDatabaseReady } from "../config/db.js";
import { listenAfterDatabaseReady } from "../config/serverStartup.js";
import { getAuthCookieOptions, getClearAuthCookieOptions } from "../utils/authCookie.js";
import { csrfProtection } from "../middleware/csrfProtection.js";
import { createHealthRouter } from "../routes/health.routes.js";
import { generateOtp, hashOtp, verifyOtpHash } from "../utils/otp.js";
import { parseClientOrigins, validateEnvironment } from "../config/environment.js";
import { isAllowedConfiguredOrigin } from "../config/origins.js";

test("database connection failure returns not-ready and performs cleanup", async () => {
  let disconnected = false;
  const connected = await connectDB({ uri: "mongodb://not-used", connect: async () => { throw new Error("connection refused"); }, disconnect: async () => { disconnected = true; }, models: [] });
  assert.equal(connected, false);
  assert.equal(disconnected, true);
  assert.equal(isDatabaseReady(), false);
});

test("required model index initialization failure aborts database readiness", async () => {
  let disconnected = false;
  const connected = await connectDB({ uri: "mongodb://not-used", connect: async () => {}, disconnect: async () => { disconnected = true; }, models: [{ init: async () => { throw new Error("index conflict"); } }] });
  assert.equal(connected, false);
  assert.equal(disconnected, true);
  await assert.rejects(initializeModelIndexes([{ init: async () => { throw new Error("duplicate unique key"); } }]), /duplicate unique key/);
});

test("HTTP listener is not started when database/index readiness fails", async () => {
  const server = new EventEmitter();
  let listenCalled = false;
  let failed = false;
  server.listen = () => { listenCalled = true; };
  const started = await listenAfterDatabaseReady({ server, port: 0, connectDB: async () => false, onFailure: () => { failed = true; } });
  assert.equal(started, false);
  assert.equal(listenCalled, false);
  assert.equal(failed, true);
});

test("HTTP listener starts only after database readiness succeeds", async () => {
  const server = new EventEmitter();
  let connectFinished = false;
  let listening = false;
  server.listen = (_port, callback) => { assert.equal(connectFinished, true); listening = true; callback(); };
  const started = await listenAfterDatabaseReady({ server, port: 0, connectDB: async () => { connectFinished = true; return true; } });
  assert.equal(started, true);
  assert.equal(listening, true);
});

test("readiness endpoint becomes unavailable when MongoDB readiness is false", async (t) => {
  let ready = false;
  const app = express().use("/health", createHealthRouter(() => ready));
  const server = app.listen(0);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/health`;
  assert.equal((await fetch(`${base}/live`)).status, 200);
  assert.equal((await fetch(`${base}/ready`)).status, 503);
  ready = true;
  assert.equal((await fetch(`${base}/ready`)).status, 200);
});

test("CSRF trusts configured production and local origins despite cross-site fetch metadata", async (t) => {
  const previousOrigins = process.env.CLIENT_ORIGINS;
  const previousNodeEnv = process.env.NODE_ENV;
  const productionOrigin = "https://vingo-98ez.onrender.com";
  const localOrigin = "http://localhost:5173";
  process.env.NODE_ENV = "production";
  process.env.CLIENT_ORIGINS = productionOrigin;
  t.after(() => {
    if (previousOrigins === undefined) delete process.env.CLIENT_ORIGINS;
    else process.env.CLIENT_ORIGINS = previousOrigins;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });
  const app = express();
  app.post("/api/payment/webhook", (_req, res) => res.status(200).end("webhook"));
  app.use(csrfProtection);
  app.post("/api/mutate", (_req, res) => res.status(200).json({ ok: true }));
  const server = app.listen(0);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, origin, headers = {}) => fetch(`${base}${path}`, {
    method: "POST", headers: { ...headers, ...(origin ? { origin } : {}) },
  });
  const productionResponse = await post("/api/mutate", productionOrigin, { "sec-fetch-site": "cross-site" });
  assert.equal(productionResponse.status, 200);
  assert.equal(isAllowedConfiguredOrigin(productionOrigin), true);
  assert.equal(isAllowedConfiguredOrigin(`${productionOrigin}/`), false);
  process.env.NODE_ENV = "development";
  process.env.CLIENT_ORIGINS = localOrigin;
  assert.equal((await post("/api/mutate", localOrigin)).status, 200);
  const unknown = await post("/api/mutate", "https://attacker.example");
  assert.equal(unknown.status, 403);
  assert.equal((await unknown.json()).code, "CSRF_ORIGIN_REJECTED");
  const missing = await post("/api/mutate");
  assert.equal(missing.status, 403);
  assert.equal((await missing.json()).code, "CSRF_ORIGIN_REQUIRED");
  const malformed = await post("/api/mutate", "not-an-origin");
  assert.equal(malformed.status, 403);
  assert.equal((await malformed.json()).code, "CSRF_ORIGIN_REJECTED");
  assert.equal(isAllowedConfiguredOrigin(localOrigin), true);
  assert.equal((await post("/api/payment/webhook")).status, 200);
});

test("auth cookie settings remain HTTP-only and clear with matching environment attributes", () => {
  assert.deepEqual(getAuthCookieOptions(false), { httpOnly: true, secure: false, sameSite: "lax", path: "/", maxAge: 604800000 });
  assert.deepEqual(getAuthCookieOptions(true), { httpOnly: true, secure: true, sameSite: "none", path: "/", maxAge: 604800000 });
  assert.deepEqual(getClearAuthCookieOptions(true), { httpOnly: true, secure: true, sameSite: "none", path: "/" });
});

test("authentication OTPs use cryptographic randomness and keyed hashes", () => {
  process.env.JWT_SECRET ||= "test-only-otp-key";
  const otp = generateOtp();
  const digest = hashOtp(otp);
  assert.match(otp, /^\d{6}$/);
  assert.match(digest, /^[a-f\d]{64}$/);
  assert.equal(verifyOtpHash(otp, digest), true);
  assert.equal(verifyOtpHash("000000", digest), false);
});

test("production configuration reports missing names without including configured secrets", () => {
  const result = validateEnvironment({ NODE_ENV: "production", JWT_SECRET: "secret-value-that-must-not-be-printed" });
  assert.equal(result.valid, false);
  assert.ok(result.issues.some((issue) => issue.startsWith("MONGO_URL is required")));
  assert.ok(result.issues.some((issue) => issue.startsWith("RAZORPAY_WEBHOOK_SECRET is required")));
  assert.equal(result.issues.join(" ").includes("secret-value-that-must-not-be-printed"), false);
});

test("production configuration accepts complete settings with verified admin identity", () => {
  const result = validateEnvironment({
    NODE_ENV: "production", PORT: "8000", LOG_LEVEL: "info",
    MONGO_URL: "mongodb+srv://user:password@example.mongodb.net/vingo",
    JWT_SECRET: "j".repeat(40), OTP_HMAC_SECRET: "o".repeat(40),
    CLIENT_ORIGINS: "https://staging.example.com,https://admin.example.com",
    RAZORPAY_KEY_ID: "rzp_test_key", RAZORPAY_KEY_SECRET: "razorpay-secret", RAZORPAY_WEBHOOK_SECRET: "webhook-secret",
    EMAIL: "mailer@example.com", PASS: "mail-password", GOOGLE_CLIENT_ID: "google-client-id",
    ADMIN_EMAIL: "urmilarajapurkar953@gmail.com",
    CLOUDINARY_CLOUD_NAME: "cloud", CLOUDINARY_API_KEY: "cloud-key", CLOUDINARY_API_SECRET: "cloud-secret",
  });
  assert.equal(result.valid, true, result.issues.join("; "));
  assert.deepEqual(result.clientOrigins, ["https://staging.example.com", "https://admin.example.com"]);
  assert.deepEqual(parseClientOrigins("https://staging.example.com", { production: true }), ["https://staging.example.com"]);
});

test("production origin validation rejects wildcard, non-HTTPS, and malformed entries", () => {
  assert.throws(() => parseClientOrigins("*", { production: true }), /CLIENT_ORIGINS/);
  assert.throws(() => parseClientOrigins("http://staging.example.com", { production: true }), /HTTPS/);
  assert.throws(() => parseClientOrigins("https://staging.example.com/path", { production: true }), /invalid origin/);
});

test("dedicated OTP HMAC secret takes precedence over the JWT secret", (t) => {
  const priorJwt = process.env.JWT_SECRET;
  const priorOtp = process.env.OTP_HMAC_SECRET;
  process.env.JWT_SECRET = "jwt-key-for-test";
  process.env.OTP_HMAC_SECRET = "dedicated-otp-key-for-test";
  const dedicatedHash = hashOtp("123456");
  process.env.OTP_HMAC_SECRET = "another-dedicated-otp-key";
  assert.notEqual(hashOtp("123456"), dedicatedHash);
  t.after(() => {
    if (priorJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = priorJwt;
    if (priorOtp === undefined) delete process.env.OTP_HMAC_SECRET;
    else process.env.OTP_HMAC_SECRET = priorOtp;
  });
});
