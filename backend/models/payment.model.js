import mongoose from "mongoose";

const failureSchema = new mongoose.Schema({
  code: { type: String, maxlength: 120 },
  description: { type: String, maxlength: 500 },
  source: { type: String, maxlength: 80 },
}, { _id: false });

const collectionSchema = new mongoose.Schema({
  subOrderId: { type: mongoose.Schema.Types.ObjectId, required: true },
  rider: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  amountPaise: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  collectedAt: { type: Date, required: true, default: Date.now },
}, { _id: false });

const paymentSchema = new mongoose.Schema({
  order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true, index: true },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  provider: { type: String, enum: ["razorpay", "cash_on_delivery"], required: true, default: "razorpay" },
  razorpayOrderId: { type: String, trim: true, default: undefined },
  razorpayPaymentId: { type: String, trim: true, default: undefined },
  amountPaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  currency: { type: String, required: true, uppercase: true, default: "INR", enum: ["INR"] },
  status: {
    type: String,
    enum: ["creating_order", "reconciliation_required", "created", "authorized", "captured", "failed", "capture_unapplied", "collection_pending", "collected", "refund_pending", "partially_refunded", "refunded", "refund_failed"],
    required: true,
    default: "creating_order",
    index: true,
  },
  idempotencyKey: { type: String, required: true, trim: true, maxlength: 128 },
  attemptNumber: { type: Number, required: true, min: 1, default: 1 },
  receipt: { type: String, required: true, unique: true },
  creationLeaseId: { type: String, default: undefined },
  creationLeaseExpiresAt: { type: Date, default: undefined },
  orderCreateStartedAt: { type: Date, default: undefined },
  failure: { type: failureSchema, default: undefined },
  collections: { type: [collectionSchema], default: [] },
  refundedAmountPaise: { type: Number, min: 0, default: 0 },
  settledTransaction: { type: mongoose.Schema.Types.ObjectId, ref: "PaymentTransaction", default: null },
  captureReviewRequired: { type: Boolean, default: false },
  verifiedAt: { type: Date, default: undefined },
  capturedAt: { type: Date, default: undefined },
}, { timestamps: true });

paymentSchema.index({ customer: 1, idempotencyKey: 1 }, { unique: true, name: "payment_customer_idempotency_unique" });
paymentSchema.index({ razorpayOrderId: 1 }, { unique: true, sparse: true, name: "payment_razorpay_order_unique" });
paymentSchema.index({ razorpayPaymentId: 1 }, { unique: true, sparse: true, name: "payment_razorpay_payment_unique" });
paymentSchema.index({ order: 1, createdAt: -1 }, { name: "payment_order_history" });
paymentSchema.index({ order: 1, status: 1 }, { name: "payment_order_status" });
paymentSchema.index({ customer: 1, createdAt: -1 }, { name: "payment_customer_history" });

const Payment = mongoose.models.Payment || mongoose.model("Payment", paymentSchema);
export default Payment;
