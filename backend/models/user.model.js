import mongoose from "mongoose";

const userSchema = new mongoose.Schema({
    fullName: {
        type: String,
        required: true,
    },
    email: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true,
    },
    googleId: { type: String, default: undefined },
    password: {
        type: String,
    },
    mobile: {
        type: String,
        required: true,
    },
    role:{
        type: String,
        enum: ['user', 'owner', 'deliveryBoy', 'admin'],
        required: true,
    },
    verificationStatus: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },
    verificationReason: { type: String, maxlength: 1000 },
    verificationReviewedAt: Date,
    verificationReviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    deliveryProfile: {
        address: { type: String, maxlength: 500 },
        vehicleType: { type: String, maxlength: 80 },
        vehicleRegistration: { type: String, maxlength: 40 },
        identityDocument: { type: String, maxlength: 80 },
    },
    tokenVersion: { type: Number, min: 0, default: 0 },
    // Transactional rider lock: prevents accepting different jobs concurrently.
    activeDeliveryAssignment: { type: mongoose.Schema.Types.ObjectId, ref: "DeliveryAssignment", default: undefined },
    notificationPreferences: {
        emailEnabled: { type: Boolean, default: true },
    },
    resetOtp: {
        type: String,
    },
    isOtpVerified: {
        type: Boolean,
        default: false,
    },
    otpAttempts: {
        type: Number,
        min: 0,
        default: 0,
    },
    otpExpires:{
        type: Date,

    },
}, { timestamps: true });

userSchema.index({ googleId: 1 }, { unique: true, sparse: true });
userSchema.index({ activeDeliveryAssignment: 1 }, { sparse: true, name: "user_active_delivery_assignment" });
const User = mongoose.models.User || mongoose.model("User", userSchema);
export default User;
