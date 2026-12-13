import rateLimit, { ipKeyGenerator } from "express-rate-limit";

const keyGenerator = (req) => `delivery:${req.user?._id?.toString?.() || "unknown"}:${ipKeyGenerator(req.ip || "127.0.0.1")}`;
const createLimiter = (limit, message) => rateLimit({
  windowMs: 10 * 60_000,
  limit,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator,
  message: { success: false, code: "DELIVERY_OTP_RATE_LIMITED", message },
});

export const sendDeliveryOtpRateLimit = createLimiter(5, "Too many delivery code requests. Try again shortly.");
export const verifyDeliveryOtpRateLimit = createLimiter(10, "Too many delivery code attempts. Try again shortly.");
