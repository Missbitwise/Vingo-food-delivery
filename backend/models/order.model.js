import mongoose from "mongoose";

// 1. Schema for individual items within a shop order
const shopOrderItemSchema = new mongoose.Schema({
    item: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Item",
        required: true
    },
    price: {
        type: Number,
        required: true
    },
    quantity: {
        type: Number,
        required: true,
        min: 1 
    }
}, {
    timestamps: true
});

const cancellationSchema = new mongoose.Schema({
    status: { type: String, enum: ["not_applicable", "pending", "refunded", "failed", "cancellation_amount_outstanding"], required: true },
    cancelledAt: { type: Date, required: true },
    cancelledBy: { type: String, enum: ["customer", "owner"], required: true },
    originalAmountPaise: { type: Number, min: 0, validate: Number.isSafeInteger, required: true },
    foodSubtotalPaise: { type: Number, min: 0, validate: Number.isSafeInteger, required: true },
    allocatedDeliveryFeePaise: { type: Number, min: 0, validate: Number.isSafeInteger, required: true },
    cancellationChargePaise: { type: Number, min: 0, validate: Number.isSafeInteger, required: true },
    refundAmountPaise: { type: Number, min: 0, validate: Number.isSafeInteger, required: true },
    outstandingAmountPaise: { type: Number, min: 0, validate: Number.isSafeInteger },
    idempotencyKey: { type: String, maxlength: 128 },
}, { _id: false });

// 2. Schema for an order grouped by a specific shop
const shopOrderSchema = new mongoose.Schema({
    shop: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Shop", // 🌟 FIXED: Changed from "User" to "Shop" so population connects correctly
        required: true
    },
    owner: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    subTotal: {
        type: Number,
        required: true
    },
    deliveryBoy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null
    },
    status: {
        type: String,
        enum: ["Pending", "Accepted", "Preparing", "Ready for pickup", "Driver Assigned", "Out for Delivery", "Completed", "Delivered", "Cancelled", "Rejected"],
        default: "Pending"
    },
    shopOrderItems: [shopOrderItemSchema],

    // 🌟 ADD THESE CODE FIELDS HERE FOR DOORSTEP VERIFICATION
    deliveryOTP: {
        type: String,
        default: null
    },
    deliveryOTPAttempts: { type: Number, min: 0, default: 0 },
    cancellation: { type: cancellationSchema, default: undefined },
    deliveryOTPExpires: {
        type: Date,
        default: null
    },
}, {
    timestamps: true
});

// 3. Main Order Schema
const orderSchema = new mongoose.Schema({
    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    paymentMethod: {
        type: String,
        required: true,
        enum: ["COD", "Online", "Cash on Delivery"] // 🌟 UPDATED: Added "Cash on Delivery" to match your frontend checkout button payload string
    },
    paymentStatus: {
        type: String,
        enum: ["Pending", "Paid", "Failed", "PartiallyRefunded", "Refunded", "CollectionPending", "Collected"],
        default: "Pending",
        index: true,
    },
    paymentProvider: { type: String, enum: ["razorpay", "cash_on_delivery"] },
    paymentCurrency: { type: String, uppercase: true, default: "INR" },
    paymentAmountPaise: { type: Number, min: 0 },
    successfulPayment: { type: mongoose.Schema.Types.ObjectId, ref: "Payment", default: null },
    successfulPaymentTransaction: { type: mongoose.Schema.Types.ObjectId, ref: "PaymentTransaction", default: null },
    shopNotificationsStatus: { type: String, enum: ["pending", "sent"], default: undefined },
    fulfillmentStatus: {
        type: String,
        enum: ["PendingPayment", "Pending", "Processing", "Delivered", "Cancelled"],
        default: "Pending",
    },
    checkoutIdempotencyKey: { type: String, default: undefined },
    checkoutRequestHash: { type: String, default: undefined },
    deliveryAddress: {
        text: String, 
        city: String,
        lat: Number, 
        lon: Number  
    },
    shopOrders: [shopOrderSchema], 
    items: [
        {
            product: {
                type: mongoose.Schema.Types.ObjectId,
                ref: "Item", 
                required: true
            },
            quantity: {
                type: Number,
                required: true,
                min: 1
            }
        }
    ],
    totalAmount: {
        type: Number,
        required: true
    }
}, {
    timestamps: true,
    strictPopulate: false // 🌟 FIXED: Safety flag to stop strict populating errors from breaking runtime queries
});

orderSchema.index(
    { user: 1, checkoutIdempotencyKey: 1 },
    { unique: true, partialFilterExpression: { checkoutIdempotencyKey: { $type: "string" } }, name: "order_checkout_idempotency_unique" }
);
orderSchema.index(
    { successfulPayment: 1 },
    { unique: true, partialFilterExpression: { successfulPayment: { $type: "objectId" } }, name: "order_successful_payment_unique" }
);
orderSchema.index(
    { successfulPaymentTransaction: 1 },
    { unique: true, partialFilterExpression: { successfulPaymentTransaction: { $type: "objectId" } }, name: "order_successful_transaction_unique" }
);
orderSchema.index({ paymentMethod: 1, paymentStatus: 1, shopNotificationsStatus: 1 }, { name: "order_paid_notification_recovery" });

// Clean up existing models cache in modern Next/Node ESM setups to prevent model re-compilation crashes
const Order = mongoose.models.Order || mongoose.model("Order", orderSchema);
export default Order;
