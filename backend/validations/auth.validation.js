import { z } from "zod";
import { email, nonEmpty } from "./common.validation.js";

const password = z.string().min(6).max(128);

export const signUpSchema = z.object({ body: z.object({
  fullName: nonEmpty(120), email, password,
  mobile: z.union([z.string(), z.number()]).transform(String).refine((value) => /^\d{10}$/.test(value), "Mobile number must contain 10 digits."),
  // Keep compatibility with clients sending their normal role, but never
  // accept a privileged role through this public registration endpoint.
  role: z.literal("user").optional(),
}) });
export const signInSchema = z.object({ body: z.object({ email, password: z.string().min(1).max(128) }) });
export const emailBodySchema = z.object({ body: z.object({ email }) });
export const verifyOtpSchema = z.object({ body: z.object({ email, otp: z.union([z.string(), z.number()]).transform(String).refine((value) => /^\d{6}$/.test(value), "OTP must contain six digits.") }) });
export const resetPasswordSchema = z.object({ body: z.object({ email, newPassword: password }) });
export const googleAuthSchema = z.object({ body: z.object({
  idToken: z.string().min(1).max(8192).optional(),
  id_token: z.string().min(1).max(8192).optional(),
  credential: z.string().min(1).max(8192).optional(),
}).refine((body) => Boolean(body.idToken || body.credential), "A Google ID token is required.") });
