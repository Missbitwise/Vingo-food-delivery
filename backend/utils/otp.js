import crypto from "node:crypto";

export const generateOtp = () => String(crypto.randomInt(100000, 1_000_000));

export const hashOtp = (otp) => {
  const secret = process.env.OTP_HMAC_SECRET || process.env.JWT_SECRET;
  if (!secret) throw new Error("OTP signing secret is not configured.");
  return crypto.createHmac("sha256", secret).update(String(otp)).digest("hex");
};

export const verifyOtpHash = (otp, expectedHash) => {
  if (typeof expectedHash !== "string" || !/^[a-f\d]{64}$/i.test(expectedHash)) return false;
  const expected = Buffer.from(expectedHash, "hex");
  const actual = Buffer.from(hashOtp(otp), "hex");
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
};
