import mongoose from "mongoose";

const webhookEventSchema = new mongoose.Schema({
  provider: { type: String, enum: ["razorpay"], required: true, default: "razorpay" },
  eventId: { type: String, required: true, trim: true },
  eventType: { type: String, required: true, maxlength: 120 },
  status: { type: String, enum: ["processing", "processed", "failed", "permanent_failure"], required: true, default: "processing" },
  eventData: { type: mongoose.Schema.Types.Mixed, required: true },
  attempts: { type: Number, default: 1, min: 1 },
  nextAttemptAt: { type: Date, default: undefined },
  lastFailureAt: { type: Date, default: undefined },
  processingLeaseId: { type: String, default: undefined },
  processingLeaseExpiresAt: Date,
  processedAt: Date,
  failureCode: { type: String, maxlength: 120 },
}, { timestamps: true });

webhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true, name: "payment_webhook_event_unique" });
webhookEventSchema.index({ status: 1, nextAttemptAt: 1, processingLeaseExpiresAt: 1 }, { name: "payment_webhook_retry_queue" });

const PaymentWebhookEvent = mongoose.models.PaymentWebhookEvent || mongoose.model("PaymentWebhookEvent", webhookEventSchema);
export default PaymentWebhookEvent;
