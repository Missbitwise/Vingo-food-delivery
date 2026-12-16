import express from "express";
import { 
  signUp, 
  signIn, 
  signOut, 
  sendOtp, 
  verifyOtp, 
  resetPassword,
  googleAuth
} from "../controllers/auth.controller.js";
import { validateRequest } from "../middleware/validateRequest.js";
import { emailBodySchema, googleAuthSchema, resetPasswordSchema, signInSchema, signUpSchema, verifyOtpSchema } from "../validations/auth.validation.js";
import { googleAuthRateLimit, otpSendRateLimit, otpVerifyRateLimit, passwordResetRateLimit, signInRateLimit, signUpRateLimit } from "../middleware/authRateLimit.js";
import isAuth from "../middleware/isAuth.js";
import { clearAuthCookieOptions } from "../utils/authCookie.js";
import { requireTrustedOrigin } from "../middleware/csrfProtection.js";
import upload from "../middleware/multer.js";
import fs from "node:fs";


const authRouter = express.Router();

const signupImage = (req, res, next) => upload.single("shopImage")(req, res, (error) => {
  if (error) return res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ message: error.message || "Invalid shop image upload." });
  return next();
});
const signupValidation = (req, res, next) => {
  const finish = () => { if (res.statusCode >= 400 && req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); };
  res.once("finish", finish);
  return validateRequest(signUpSchema)(req, res, next);
};
authRouter.post("/signup", signUpRateLimit, signupImage, signupValidation, signUp);
authRouter.post("/signin", signInRateLimit, validateRequest(signInSchema), signIn);
// Preserve the legacy GET response for existing clients; new clients should use POST.
authRouter.get("/signout", requireTrustedOrigin, (_req, res) => res.status(200).clearCookie("token", clearAuthCookieOptions).json({ message: "User signed out successfully" }));
authRouter.post("/signout", isAuth, signOut);

// These will now work because they are included in the import above
authRouter.post("/send-otp", otpSendRateLimit, validateRequest(emailBodySchema), sendOtp);
authRouter.post("/verify-otp", otpVerifyRateLimit, validateRequest(verifyOtpSchema), verifyOtp);
authRouter.post("/reset-password", passwordResetRateLimit, validateRequest(resetPasswordSchema), resetPassword);
authRouter.post("/google-auth", googleAuthRateLimit, validateRequest(googleAuthSchema), googleAuth);


export default authRouter;
