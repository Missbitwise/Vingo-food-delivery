import test from "node:test";
import assert from "node:assert/strict";
import { fetchRazorpayPayment, RAZORPAY_PAYMENT_FETCH_TIMEOUT_MS } from "../config/razorpay.js";

test("Razorpay payment lookup uses authenticated API access with a finite timeout", async () => {
  let request;
  const payment = { id: "pay_123", order_id: "order_123", status: "captured" };
  const result = await fetchRazorpayPayment({
    paymentId: payment.id,
    keyId: "test_key",
    keySecret: "test_secret",
    fetchImpl: async (...args) => {
      request = args;
      return { ok: true, async json() { return payment; } };
    },
  });
  assert.deepEqual(result, payment);
  assert.equal(request[0], "https://api.razorpay.com/v1/payments/pay_123");
  assert.equal(request[1].headers.Authorization, `Basic ${Buffer.from("test_key:test_secret").toString("base64")}`);
  assert.ok(request[1].signal instanceof AbortSignal);
  assert.equal(RAZORPAY_PAYMENT_FETCH_TIMEOUT_MS, 8_000);
});

test("Razorpay payment lookup turns an upstream abort into a retryable timeout", async () => {
  await assert.rejects(fetchRazorpayPayment({
    paymentId: "pay_123",
    keyId: "test_key",
    keySecret: "test_secret",
    fetchImpl: async () => { const error = new Error("aborted"); error.name = "TimeoutError"; throw error; },
  }), (error) => error.code === "RAZORPAY_API_TIMEOUT" && error.statusCode === 503);
});
