import rateLimit from "express-rate-limit";

const limiter = (limit, windowMs, message) => rateLimit({
  limit,
  windowMs,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { success: false, code: "AUTH_RATE_LIMITED", message },
});

export const signUpRateLimit = limiter(10, 60 * 60_000, "Too many registration attempts. Try again later.");
export const signInRateLimit = limiter(10, 15 * 60_000, "Too many sign-in attempts. Try again later.");
export const otpSendRateLimit = limiter(5, 60 * 60_000, "Too many OTP requests. Try again later.");
export const otpVerifyRateLimit = limiter(10, 15 * 60_000, "Too many OTP verification attempts. Try again later.");
export const passwordResetRateLimit = limiter(5, 15 * 60_000, "Too many password reset attempts. Try again later.");
export const googleAuthRateLimit = limiter(10, 15 * 60_000, "Too many Google authentication attempts. Try again later.");
