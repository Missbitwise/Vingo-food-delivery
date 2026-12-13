import Razorpay from "razorpay";

let client;
export const RAZORPAY_PAYMENT_FETCH_TIMEOUT_MS = 8_000;

export const fetchRazorpayPayment = async ({
  paymentId,
  keyId = process.env.RAZORPAY_KEY_ID,
  keySecret = process.env.RAZORPAY_KEY_SECRET,
  fetchImpl = fetch,
  timeoutMs = RAZORPAY_PAYMENT_FETCH_TIMEOUT_MS,
}) => {
  if (!paymentId || !keyId || !keySecret) {
    const error = new Error("Razorpay payment lookup is not configured.");
    error.code = "RAZORPAY_NOT_CONFIGURED";
    error.statusCode = 503;
    throw error;
  }

  let response;
  try {
    response = await fetchImpl(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
      headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (cause) {
    const error = new Error("Razorpay payment lookup failed or timed out.", { cause });
    error.code = cause?.name === "TimeoutError" || cause?.name === "AbortError" ? "RAZORPAY_API_TIMEOUT" : "RAZORPAY_API_UNAVAILABLE";
    error.statusCode = 503;
    throw error;
  }

  let payload;
  try { payload = await response.json(); } catch { payload = null; }
  if (!response.ok) {
    const error = new Error("Razorpay could not confirm this payment yet.");
    error.code = String(payload?.error?.code || "RAZORPAY_API_REJECTED").slice(0, 120);
    error.statusCode = response.status >= 500 ? 503 : response.status;
    throw error;
  }
  return payload;
};

export const getRazorpayClient = () => {
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
    const error = new Error("Razorpay is not configured.");
    error.statusCode = 503;
    error.code = "RAZORPAY_NOT_CONFIGURED";
    throw error;
  }
  if (!client) {
    client = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
    // The official SDK's internal Axios client has no default request timeout.
    // Keep the existing SDK for other operations and use bounded fetches for payment status.
    client.fetchPayment = (paymentId) => fetchRazorpayPayment({ paymentId });
  }
  return client;
};

export const createRazorpayRefund = async ({ paymentId, amountPaise, idempotencyKey, receipt, notes = {} }) => {
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(String(idempotencyKey || ""))) {
    const error = new Error("Refund idempotency key is invalid.");
    error.statusCode = 400;
    error.code = "INVALID_REFUND_IDEMPOTENCY_KEY";
    throw error;
  }
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    const error = new Error("Razorpay is not configured.");
    error.statusCode = 503;
    error.code = "RAZORPAY_NOT_CONFIGURED";
    throw error;
  }
  const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}/refund`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
      "Content-Type": "application/json",
      "X-Refund-Idempotency": idempotencyKey,
    },
    body: JSON.stringify({ amount: amountPaise, receipt, notes }),
    signal: AbortSignal.timeout(15_000),
  });
  let payload;
  try { payload = await response.json(); } catch { payload = null; }
  if (!response.ok) {
    const error = new Error("Razorpay could not initiate the refund.");
    error.statusCode = response.status;
    error.code = String(payload?.error?.code || "RAZORPAY_REFUND_FAILED");
    throw error;
  }
  if (!payload?.id || payload.payment_id !== paymentId || Number(payload.amount) !== Number(amountPaise)) {
    const error = new Error("Razorpay returned refund details that do not match the request.");
    error.code = "RAZORPAY_REFUND_MISMATCH";
    throw error;
  }
  return payload;
};
