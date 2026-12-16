import User from "../models/user.model.js";
import { generateOtp, hashOtp, verifyOtpHash } from "../utils/otp.js";
import bcrypt from "bcryptjs";
import genToken from "../utils/genToken.js";
import {sendOtpMail} from "../utils/mail.js";
import { authCookieOptions, clearAuthCookieOptions } from "../utils/authCookie.js";
import logger from "../config/logger.js";
import { verifyGoogleIdentity } from "../utils/googleIdentity.js";
import Shop from "../models/shop.model.js";
import uploadOnCloudinary from "../utils/cloudinary.js";
import { isSupportedImageBuffer } from "../utils/imageValidation.js";
import fs from "node:fs";
import { invalidatePublicDataCache } from "../utils/publicDataCache.js";
import { notifyAdminOfApplication } from "../services/applicationNotification.service.js";
import { provisionVerifiedAdmin } from "../services/adminProvisioning.service.js";


export const signUp = async (req, res) => {
    try {
        const { fullName, email, password, mobile } = req.body;
        const role = req.body.role || "user";
        const configuredAdminEmail = String(process.env.ADMIN_EMAIL || "urmilarajapurkar953@gmail.com").trim().toLowerCase();

        if (email.toLowerCase() === configuredAdminEmail) {
            if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
            return res.status(403).json({ message: "This email is reserved for the platform administrator. Sign in with its verified Google identity." });
        }

        if (!fullName?.trim() || !email?.trim() || !password || !mobile) {
            return res.status(400).json({ message: "Full name, email, password, and mobile are required." });
        }

        // 1. Check if user already exists
        const existingUser = await User.findOne({ email });
        if (existingUser) {
            return res.status(400).json({ message: "User already exists" });
        }

        // 2. Validation (MUST happen before saving)
        if (password.length < 6) {
            return res.status(400).json({ message: "Password must be at least 6 characters long" });
        }

        if (String(mobile).length !== 10) {
            return res.status(400).json({ message: "Mobile number must be 10 digits long" });
        }

        let approvedCity;
        if (role === "owner") {
            const supportedCities = await Shop.distinct("city", { city: { $type: "string", $ne: "" } });
            const requestedCity = String(req.body.shopCity || "").trim().replace(/\s+/g, " ");
            approvedCity = supportedCities.find((value) => String(value).trim().replace(/\s+/g, " ").toLocaleLowerCase("en-IN") === requestedCity.toLocaleLowerCase("en-IN"));
            if (!approvedCity) return res.status(400).json({ message: "Choose one of Vingo's currently supported cities." });
        }

        // 3. Hash the password BEFORE creating the user
        const hashedPassword = await bcrypt.hash(password, 10);

        // 4. Create and Save the user ONLY ONCE
        let imageUrl;
        if (role === "owner") {
            if (!req.file) return res.status(400).json({ message: "A shop image is required." });
            const fd = fs.openSync(req.file.path, "r");
            const header = Buffer.alloc(12);
            let bytesRead;
            try { bytesRead = fs.readSync(fd, header, 0, header.length, 0); } finally { fs.closeSync(fd); }
            if (bytesRead < 8 || !isSupportedImageBuffer(header.subarray(0, bytesRead), req.file.mimetype)) {
                if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
                return res.status(400).json({ message: "The uploaded file is not a supported image." });
            }
            imageUrl = (await uploadOnCloudinary(req.file.path, { folder: "vingo/shops" }))?.secure_url;
            if (!imageUrl) return res.status(503).json({ message: "Shop image upload is temporarily unavailable. Please try again." });
        }

        const newUser = await User.create({ 
            fullName, 
            email, 
            password: hashedPassword, 
            mobile: String(mobile),
            role,
            verificationStatus: role === "user" ? "approved" : "pending",
            ...(role === "deliveryBoy" ? { deliveryProfile: { address: req.body.address, vehicleType: req.body.vehicleType, vehicleRegistration: req.body.vehicleRegistration, identityDocument: req.body.identityDocument } } : {}),
        });
        let shop;
        if (role === "owner") {
            try {
                shop = await Shop.create({ name: req.body.shopName, city: approvedCity, state: req.body.shopState, address: req.body.shopAddress, image: imageUrl, owner: newUser._id, verificationStatus: "pending" });
                invalidatePublicDataCache();
            } catch (error) {
                await User.deleteOne({ _id: newUser._id });
                throw error;
            }
        }
        logger.info("Account registered", { event: "auth.signup.success", role });

        // 5. Generate Token
        const token = await genToken(newUser._id, newUser.tokenVersion || 0);

        // 6. Set Cookie
        res.cookie("token", token, authCookieOptions);

        // 7. Send the FINAL and ONLY response
        if (role !== "user") notifyAdminOfApplication({ role, user: newUser, shop });

        return res.status(201).json({ 
            message: role === "owner"
                ? "Your account has been created successfully! Your shop is currently awaiting verification. Once your shop is verified and approved by Vingo, it will become visible to customers."
                : role === "deliveryBoy"
                    ? "Your account has been created successfully! Your delivery partner profile is awaiting verification. You will be able to accept delivery assignments once your profile is approved."
                    : "User created successfully",
            token,
            user: {
                _id: newUser._id,
                fullName: newUser.fullName,
                email: newUser.email,
                role: newUser.role,
                verificationStatus: newUser.verificationStatus,
                ...(newUser.deliveryProfile ? { deliveryProfile: newUser.deliveryProfile } : {}),
            },
            ...(shop ? { shop: { _id: shop._id, name: shop.name, image: shop.image, address: shop.address, city: shop.city, state: shop.state, verificationStatus: shop.verificationStatus } } : {}),
        });

    } catch (error) {
        logger.error("Account registration failed", { event: "auth.signup.failure", error });
        if (error?.code === 11000) return res.status(409).json({ message: "An account with this email already exists." });
        return res.status(500).json({ message: "Could not create account." });
    }
}

export const signIn = async (req, res) => {
    try {
        const { email, password } = req.body;
        const user = await User.findOne({ email });
        
        if (!user) {
            logger.warn("Sign-in rejected", { event: "auth.signin.failure", reason: "unknown_account" });
            return res.status(400).json({ message: "User does not exist" });
        }
        if (user.role === "admin") return res.status(403).json({ message: "The administrator account must sign in with its verified Google identity." });
        
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            logger.warn("Sign-in rejected", { event: "auth.signin.failure", reason: "invalid_credentials" });
            return res.status(400).json({ message: "Invalid credentials" });
        }
        
        const token = await genToken(user._id, user.tokenVersion || 0);
        logger.info("User signed in", { event: "auth.signin.success", role: user.role });
        
        res.cookie("token", token, authCookieOptions);
        
        return res.status(200).json({ 
            message: "User signed in successfully", 
            token,
            user: {
                _id: user._id,
                fullName: user.fullName,
                email: user.email,
                role: user.role,
                verificationStatus: user.verificationStatus,
            }
        });
    } catch (error) {
        logger.error("Sign-in failed unexpectedly", { event: "auth.signin.error", error });
        return res.status(500).json({ message: "Could not sign in." });
    }
}

export const signOut = async (req, res) => {
    try {
        if (req.user?._id) {
            await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });
            req.app?.get("io")?.in(String(req.user._id)).disconnectSockets(true);
        }
        res.clearCookie("token", clearAuthCookieOptions);
        return res.status(200).json({ success: true, message: "User signed out successfully" });
    } catch (error) {
        logger.error("Sign-out failed", { event: "auth.signout.failure", error });
        return res.status(500).json({ message: "Could not sign out." });
    }
}

export const sendOtp = async (req, res) => {
    try {
        const { email } = req.body;
        const user = await User.findOne({ email });
        // Keep the response uniform to avoid disclosing whether an address has an account.
        if (!user) return res.status(200).json({ message: "If the account exists, a verification code has been sent." });

        const otp = generateOtp();
        user.resetOtp = hashOtp(otp);
        user.otpExpires = new Date(Date.now() + 10 * 60 * 1000);
        user.otpAttempts = 0;
        user.isOtpVerified = false;
        await user.save();

        // Send OTP via email
        await sendOtpMail(user.email, otp);

        return res.status(200).json({ message: "If the account exists, a verification code has been sent." });
    } catch (error) {
        logger.error("Password reset OTP request failed", { event: "auth.otp.send.failure", error });
        return res.status(500).json({ message: "Could not send verification code." });
    }
}

export const verifyOtp = async (req, res) => {
    try {
        const { email, otp } = req.body;
        const user = await User.findOne({ email });

        if (!user) {
            return res.status(400).json({ message: "Invalid or expired verification code." });
        }

        if (!user.resetOtp || !user.otpExpires || Date.now() >= new Date(user.otpExpires).getTime()) {
            return res.status(400).json({ message: "Invalid or expired verification code." });
        }
        if (Number(user.otpAttempts || 0) >= 5) return res.status(429).json({ message: "Too many verification attempts. Request a new code." });
        const matches = verifyOtpHash(otp, user.resetOtp);
        const now = new Date();
        if (!matches) {
            const counted = await User.updateOne(
                { _id: user._id, resetOtp: user.resetOtp, otpExpires: { $gt: now }, $or: [{ otpAttempts: { $lt: 5 } }, { otpAttempts: { $exists: false } }] },
                { $inc: { otpAttempts: 1 } },
            );
            const attempts = Number(user.otpAttempts || 0) + (counted.modifiedCount ? 1 : 0);
            return res.status(attempts >= 5 ? 429 : 400).json({ message: attempts >= 5 ? "Too many verification attempts. Request a new code." : "Invalid or expired verification code." });
        }
        const verified = await User.findOneAndUpdate(
            { _id: user._id, resetOtp: user.resetOtp, otpExpires: { $gt: now }, $or: [{ otpAttempts: { $lt: 5 } }, { otpAttempts: { $exists: false } }] },
            { $set: { isOtpVerified: true }, $unset: { resetOtp: 1, otpExpires: 1, otpAttempts: 1 } },
            { returnDocument: "after" },
        );
        if (!verified) return res.status(400).json({ message: "Invalid or expired verification code." });

        return res.status(200).json({ message: "OTP verified successfully" });
    } catch (error) {
        logger.error("Password reset OTP verification failed", { event: "auth.otp.verify.failure", error });
        return res.status(500).json({ message: "Could not verify the code." });
    }
}

 export const resetPassword = async (req, res) => {
    try {
        const { email, newPassword } = req.body;
        const user = await User.findOne({ email });

        if (!user) {
            return res.status(400).json({ message: "User does not exist" });
        }

        if (!user.isOtpVerified) {
            return res.status(400).json({ message: "Please verify OTP before resetting password" });
        }

        const hashedPassword = await bcrypt.hash(newPassword, 10);
        const updated = await User.findOneAndUpdate(
            { _id: user._id, isOtpVerified: true },
            { $set: { password: hashedPassword, isOtpVerified: false }, $inc: { tokenVersion: 1 }, $unset: { resetOtp: 1, otpExpires: 1, otpAttempts: 1 } },
            { returnDocument: "after" },
        );
        if (!updated) return res.status(400).json({ message: "Please verify OTP before resetting password." });

        return res.status(200).json({ message: "Password reset successfully" });
    } catch (error) {
        logger.error("Password reset failed", { event: "auth.password.reset.failure", error });
        return res.status(500).json({ message: "Could not reset password." });
    }
 } 

export const googleAuth = async (req, res) => {
    try {
        const identity = await verifyGoogleIdentity(req.body.idToken || req.body.id_token || req.body.credential);
        const configuredAdminEmail = String(process.env.ADMIN_EMAIL || "urmilarajapurkar953@gmail.com").trim().toLowerCase();
        let user;
        if (identity.email === configuredAdminEmail) {
            user = await provisionVerifiedAdmin(identity, { configuredEmail: configuredAdminEmail });
        } else {
            user = await User.findOne({ googleId: identity.googleId });
            if (user && user.email !== identity.email) return res.status(401).json({ message: "Google identity could not be linked to this account." });
            if (!user) {
                user = await User.findOne({ email: identity.email });
                if (user?.googleId && user.googleId !== identity.googleId) return res.status(401).json({ message: "Google identity could not be linked to this account." });
                if (user) {
                    user.googleId = identity.googleId;
                    await user.save();
                } else {
                    user = await User.create({ fullName: identity.fullName, email: identity.email, mobile: `google_${identity.googleId}`, googleId: identity.googleId, role: "user", verificationStatus: "approved" });
                }
            }
        }
        const token = await genToken(user._id, user.tokenVersion || 0);
        res.cookie("token", token, authCookieOptions);
        return res.status(200).json({
            message: "Google authentication successful",
            token,
            user: { _id: user._id, fullName: user.fullName, email: user.email, role: user.role, verificationStatus: user.verificationStatus },
        });
    } catch (error) {
        logger.error("Google profile sign-in failed", { event: "auth.google.failure", error });
        const status = error.statusCode || (error.message?.includes("Google ID token") || error.message?.includes("Google authentication is not configured") ? 401 : 500);
        return res.status(status).json({ message: status === 401 || status === 409 ? error.message : "Google authentication failed." });
    }
};
