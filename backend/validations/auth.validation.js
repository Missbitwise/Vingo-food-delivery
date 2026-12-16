import { z } from "zod";
import { email, nonEmpty } from "./common.validation.js";

const password = z.string().min(6).max(128);

const signupBody = z.object({
  fullName: nonEmpty(120), email: email.transform((value) => value.toLowerCase()), password,
  mobile: z.union([z.string(), z.number()]).transform(String).refine((value) => /^\d{10}$/.test(value), "Mobile number must contain 10 digits."),
  role: z.enum(["user", "owner", "deliveryBoy"]).optional(),
  shopName: z.string().trim().max(160).optional(), shopAddress: z.string().trim().max(500).optional(), shopCity: z.string().trim().max(120).optional(), shopState: z.string().trim().max(120).optional(),
  address: z.string().trim().max(500).optional(), vehicleType: z.string().trim().max(80).optional(), vehicleRegistration: z.string().trim().max(40).optional(), identityDocument: z.string().trim().max(80).optional(),
}).superRefine((body, ctx) => {
  const required = body.role === "owner"
    ? [["shopName", 1], ["shopAddress", 1], ["shopCity", 1], ["shopState", 1]]
    : body.role === "deliveryBoy" ? [["address", 5], ["vehicleType", 1], ["vehicleRegistration", 1]] : [];
  for (const [field, min] of required) if ((body[field] || "").length < min) ctx.addIssue({ code: "custom", path: [field], message: "This field is required." });
});

export const signUpSchema = z.object({ body: signupBody });
export const signInSchema = z.object({ body: z.object({ email, password: z.string().min(1).max(128) }) });
export const emailBodySchema = z.object({ body: z.object({ email }) });
export const verifyOtpSchema = z.object({ body: z.object({ email, otp: z.union([z.string(), z.number()]).transform(String).refine((value) => /^\d{6}$/.test(value), "OTP must contain six digits.") }) });
export const resetPasswordSchema = z.object({ body: z.object({ email, newPassword: password }) });
export const googleAuthSchema = z.object({ body: z.object({
  idToken: z.string().min(1).max(8192).optional(),
  id_token: z.string().min(1).max(8192).optional(),
  credential: z.string().min(1).max(8192).optional(),
}).refine((body) => Boolean(body.idToken || body.credential), "A Google ID token is required.") });
