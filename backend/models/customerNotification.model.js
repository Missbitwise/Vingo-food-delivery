import mongoose from "mongoose";

const customerNotificationSchema = new mongoose.Schema({
  eventKey: { type: String, required: true, trim: true, maxlength: 250 },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  type: { type: String, required: true, maxlength: 80 },
  title: { type: String, required: true, maxlength: 160 },
  message: { type: String, required: true, maxlength: 500 },
  relatedOrder: { type: mongoose.Schema.Types.ObjectId, ref: "Order", default: undefined },
  relatedSubOrder: { type: mongoose.Schema.Types.ObjectId, default: undefined },
  readAt: { type: Date, default: null },
  metadata: { type: mongoose.Schema.Types.Mixed, default: undefined },
}, { timestamps: { createdAt: true, updatedAt: false } });

customerNotificationSchema.index({ eventKey: 1 }, { unique: true, name: "customer_notification_event_unique" });
customerNotificationSchema.index({ customer: 1, createdAt: -1, _id: -1 }, { name: "customer_notification_inbox_page" });
customerNotificationSchema.index({ customer: 1, readAt: 1 }, { name: "customer_notification_unread_count" });

const CustomerNotification = mongoose.models.CustomerNotification || mongoose.model("CustomerNotification", customerNotificationSchema);
export default CustomerNotification;
