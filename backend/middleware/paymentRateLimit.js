import rateLimit, { ipKeyGenerator } from "express-rate-limit";

const customerKey = (req) => {
  const customerId = req.user?._id?.toString?.() || "unauthenticated";
  return `payment:${customerId}:${ipKeyGenerator(req.ip || "127.0.0.1")}`;
};

const createLimiter = ({ limit, windowMs, message }) => rateLimit({
  windowMs,
  limit,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: customerKey,
  message: { success: false, code: "PAYMENT_RATE_LIMITED", message },
});

export const checkoutRateLimit = createLimiter({ limit: 8, windowMs: 10 * 60_000, message: "Too many checkout attempts. Please try again shortly." });
export const paymentRetryRateLimit = createLimiter({ limit: 5, windowMs: 10 * 60_000, message: "Too many payment retries. Please try again shortly." });
export const paymentVerifyRateLimit = createLimiter({ limit: 20, windowMs: 10 * 60_000, message: "Too many payment verification attempts. Please try again shortly." });

