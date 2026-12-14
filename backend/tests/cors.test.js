import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import cookieParser from "cookie-parser";
import { createCorsMiddleware, getAllowedOrigins, isAllowedConfiguredOrigin } from "../config/origins.js";

const frontendOrigin = "https://vingo-98ez.onrender.com";

test("production frontend origin is parsed and matched exactly", () => {
  assert.deepEqual(getAllowedOrigins({ NODE_ENV: "production", CLIENT_ORIGINS: frontendOrigin }), [frontendOrigin]);
  assert.equal(isAllowedConfiguredOrigin(frontendOrigin, { NODE_ENV: "production", CLIENT_ORIGINS: frontendOrigin }), true);
  assert.equal(isAllowedConfiguredOrigin(`${frontendOrigin}/`, { NODE_ENV: "production", CLIENT_ORIGINS: frontendOrigin }), false);
});

test("CORS handles production preflight and credentialed cookie requests", async (t) => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousClientOrigins = process.env.CLIENT_ORIGINS;
  process.env.NODE_ENV = "production";
  process.env.CLIENT_ORIGINS = frontendOrigin;
  t.after(() => {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousClientOrigins === undefined) delete process.env.CLIENT_ORIGINS;
    else process.env.CLIENT_ORIGINS = previousClientOrigins;
  });

  const app = express();
  app.use(createCorsMiddleware());
  app.use(cookieParser());
  app.get("/api/user/current", (req, res) => res.json({ cookie: req.cookies.token || null }));
  const server = app.listen(0);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const preflight = await fetch(`${base}/api/user/current`, {
    method: "OPTIONS",
    headers: {
      Origin: frontendOrigin,
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "content-type",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), frontendOrigin);
  assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");
  assert.match(preflight.headers.get("access-control-allow-methods"), /GET/);
  assert.match(preflight.headers.get("access-control-allow-headers"), /content-type/i);
  assert.doesNotMatch(preflight.headers.get("access-control-allow-origin"), /\*/);

  const response = await fetch(`${base}/api/user/current`, {
    headers: { Origin: frontendOrigin, Cookie: "token=test-session" },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), frontendOrigin);
  assert.equal(response.headers.get("access-control-allow-credentials"), "true");
  assert.deepEqual(await response.json(), { cookie: "test-session" });
});
