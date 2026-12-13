import test from "node:test";
import assert from "node:assert/strict";
import { isVerifiedPaymentResponse, PAYMENT_VERIFY_TIMEOUT_MS, requestPaymentVerification } from "../src/utils/paymentVerification.js";

test("payment verification request has a finite timeout and preserves the callback payload", async () => {
  let call;
  const client = { post: async (...args) => { call = args; return { data: { success: true } }; } };
  const payload = {
    paymentAttemptId: "64c000000000000000000001",
    razorpay_order_id: "order_123",
    razorpay_payment_id: "pay_123",
    razorpay_signature: "signature",
  };
  await requestPaymentVerification(client, "/api/payment/verify", payload, { withCredentials: true });
  assert.equal(call[0], "/api/payment/verify");
  assert.deepEqual(call[1], payload);
  assert.deepEqual(call[2], { withCredentials: true, timeout: PAYMENT_VERIFY_TIMEOUT_MS });
});

test("only a server-confirmed paid order is treated as successful verification", () => {
  assert.equal(isVerifiedPaymentResponse({ success: true, paymentStatus: "Paid", order: { paymentStatus: "Paid" } }), true);
  assert.equal(isVerifiedPaymentResponse({ success: true, paymentStatus: "Pending", order: { paymentStatus: "Pending" } }), false);
  assert.equal(isVerifiedPaymentResponse({ success: true, paymentStatus: "Paid", order: { paymentStatus: "Pending" } }), false);
  assert.equal(isVerifiedPaymentResponse({ success: false, paymentStatus: "Paid", order: { paymentStatus: "Paid" } }), false);
});
