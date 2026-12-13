import mongoose from "mongoose";

const customerOutboxEventSchema = new mongoose.Schema({
  eventKey: { type: String, required: true, maxlength: 250 },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  type: { type: String, required: true, maxlength: 80 },
  title: { type: String, required: true, maxlength: 160 },
  message: { type: String, required: true, maxlength: 500 },
  metadata: { type: mongoose.Schema.Types.Mixed, default: undefined },
  emailImportant: { type: Boolean, default: false },
  status: { type: String, enum: ["pending", "processing", "failed", "sent", "permanent_failure"], default: "pending" },
  attempts: { type: Number, min: 0, default: 0 },
  nextAttemptAt: Date,
  leaseId: String,
  leaseExpiresAt: Date,
  failureCode: { type: String, maxlength: 120 },
  inboxCreatedAt: Date,
  emailStatus: { type: String, enum: ["pending", "sent", "skipped", "failed", "permanent_failure"], default: "pending" },
  emailAttempts: { type: Number, min: 0, default: 0 },
  emailNextAttemptAt: Date,
  emailFailureCode: { type: String, maxlength: 120 },
  completedAt: Date,
}, { _id: false });

const shopOrderNotificationSchema = new mongoose.Schema({
  order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true },
  subOrderId: { type: mongoose.Schema.Types.ObjectId, required: true },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  status: { type: String, enum: ["pending", "processing", "failed", "sent", "permanent_failure"], required: true, default: "pending" },
  attempts: { type: Number, min: 0, default: 0 },
  nextAttemptAt: { type: Date, default: undefined },
  leaseId: { type: String, default: undefined },
  leaseExpiresAt: { type: Date, default: undefined },
  failureCode: { type: String, maxlength: 120, default: undefined },
  sentAt: { type: Date, default: undefined },
  readAt: { type: Date, default: null },
  customerEvents: { type: [customerOutboxEventSchema], default: undefined },
}, { timestamps: true });

shopOrderNotificationSchema.index({ order: 1, subOrderId: 1 }, { unique: true, name: "shop_order_notification_unique" });
shopOrderNotificationSchema.index({ status: 1, nextAttemptAt: 1, leaseExpiresAt: 1 }, { name: "shop_order_notification_retry_queue" });
shopOrderNotificationSchema.index({ "customerEvents.eventKey": 1 }, { unique: true, sparse: true, name: "customer_notification_event_key_unique" });
shopOrderNotificationSchema.index({ "customerEvents.status": 1, "customerEvents.nextAttemptAt": 1, "customerEvents.leaseExpiresAt": 1 }, { name: "customer_notification_outbox_retry_queue" });
shopOrderNotificationSchema.index({ "customerEvents.status": 1, "customerEvents.emailImportant": 1, "customerEvents.emailStatus": 1, "customerEvents.emailNextAttemptAt": 1, "customerEvents.leaseExpiresAt": 1 }, { name: "customer_notification_email_retry_queue" });

const ShopOrderNotification = mongoose.models.ShopOrderNotification || mongoose.model("ShopOrderNotification", shopOrderNotificationSchema);
export default ShopOrderNotification;
