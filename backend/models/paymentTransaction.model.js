import mongoose from "mongoose";

const failureSchema = new mongoose.Schema({
  code: { type: String, maxlength: 120 },
  description: { type: String, maxlength: 500 },
  source: { type: String, maxlength: 80 },
}, { _id: false });

const refundReferenceSchema = new mongoose.Schema({
  providerRefundId: { type: String, maxlength: 128 },
  idempotencyKey: { type: String, maxlength: 128 },
  subOrderId: { type: mongoose.Schema.Types.ObjectId },
  amountPaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  status: { type: String, enum: ["queued", "initiating", "pending", "checking", "processed", "failed"], required: true },
  attempts: { type: Number, min: 0, default: 0 },
  reconciliationAttempts: { type: Number, min: 0, default: 0 },
  nextAttemptAt: Date,
  leaseId: String,
  leaseExpiresAt: Date,
  failureCode: { type: String, maxlength: 120 },
  createdAt: { type: Date, default: Date.now },
}, { _id: false });

const paymentTransactionSchema = new mongoose.Schema({
  payment: { type: mongoose.Schema.Types.ObjectId, ref: "Payment", required: true },
  order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  provider: { type: String, enum: ["razorpay"], required: true, default: "razorpay" },
  razorpayOrderId: { type: String, required: true, trim: true, maxlength: 128 },
  razorpayPaymentId: { type: String, required: true, trim: true, maxlength: 128 },
  amountPaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  currency: { type: String, required: true, uppercase: true, enum: ["INR"] },
  providerStatus: { type: String, required: true, enum: ["created", "authorized", "captured", "failed", "refunded", "unknown"] },
  reconciliationStatus: { type: String, required: true, enum: ["pending", "settled", "capture_unapplied", "partially_refunded", "refunded"], default: "pending" },
  capturedAt: { type: Date, default: undefined },
  lastVerifiedAt: { type: Date, default: Date.now },
  failure: { type: failureSchema, default: undefined },
  refunds: { type: [refundReferenceSchema], default: [] },
  refundedAmountPaise: { type: Number, min: 0, default: 0 },
}, { timestamps: true });

paymentTransactionSchema.index({ provider: 1, razorpayPaymentId: 1 }, { unique: true, name: "payment_transaction_provider_id_unique" });
paymentTransactionSchema.index({ payment: 1, createdAt: -1 }, { name: "payment_transaction_history" });
paymentTransactionSchema.index({ payment: 1, reconciliationStatus: 1 }, { name: "payment_transaction_payment_reconciliation" });
paymentTransactionSchema.index({ provider: 1, razorpayOrderId: 1 }, { name: "payment_transaction_provider_order" });
paymentTransactionSchema.index({ order: 1, reconciliationStatus: 1 }, { name: "payment_transaction_order_reconciliation" });
paymentTransactionSchema.index({ "refunds.providerRefundId": 1 }, { unique: true, sparse: true, name: "payment_transaction_refund_id_unique" });
paymentTransactionSchema.index({ "refunds.idempotencyKey": 1 }, { unique: true, sparse: true, name: "payment_transaction_refund_request_unique" });

const PaymentTransaction = mongoose.models.PaymentTransaction || mongoose.model("PaymentTransaction", paymentTransactionSchema);
export default PaymentTransaction;
