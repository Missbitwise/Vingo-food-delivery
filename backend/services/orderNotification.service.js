import crypto from "node:crypto";
import logger from "../config/logger.js";
import Order from "../models/order.model.js";
import ShopOrderNotification from "../models/shopOrderNotification.model.js";

const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 8;
const BACKOFF_CAP_MS = 60 * 60_000;

const populatedOrder = async (OrderModel, orderId) => {
  let query = OrderModel.findOne({
    _id: orderId,
    $or: [
      { paymentMethod: "Online", paymentStatus: "Paid", successfulPaymentTransaction: { $ne: null } },
      { paymentMethod: { $in: ["COD", "Cash on Delivery"] }, paymentStatus: "CollectionPending" },
    ],
  });
  if (query.populate) {
    query = query.populate("user", "fullName email mobile")
      .populate({ path: "shopOrders.shop", select: "name image address" })
      .populate({ path: "shopOrders.shopOrderItems.item", select: "name price image" });
  }
  return query;
};

const retryTime = (attempts) => new Date(Date.now() + Math.min(5_000 * (2 ** Math.max(0, attempts - 1)), BACKOFF_CAP_MS));

export const notifyPlacedOrderShops = async ({ orderId, io, OrderModel = Order, NotificationModel = ShopOrderNotification }) => {
  // This marker is written in the same atomic order settlement update. It lets
  // the worker recover if the process stops before notification rows are made.
  await OrderModel.updateOne(
    { _id: orderId, shopNotificationsStatus: { $exists: false } },
    { $set: { shopNotificationsStatus: "pending" } },
  );
  const order = await populatedOrder(OrderModel, orderId);
  if (!order) return { queued: 0, sent: 0 };

  for (const subOrder of order.shopOrders || []) {
    const ownerId = subOrder.owner?._id || subOrder.owner;
    if (!ownerId || !subOrder._id) continue;
    try {
      await NotificationModel.updateOne(
        { order: order._id, subOrderId: subOrder._id },
        { $setOnInsert: { order: order._id, subOrderId: subOrder._id, owner: ownerId, status: "pending", attempts: 0 } },
        { upsert: true },
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }

  if (!io) return { queued: (order.shopOrders || []).length, sent: 0 };
  let sent = 0;
  for (let index = 0; index < (order.shopOrders || []).length; index += 1) {
    const subOrder = order.shopOrders[index];
    const leaseId = crypto.randomUUID();
    const now = new Date();
    const notice = await NotificationModel.findOneAndUpdate(
      { order: order._id, subOrderId: subOrder._id, $or: [
        { status: "pending" },
        { status: "failed", $or: [{ nextAttemptAt: { $lte: now } }, { nextAttemptAt: { $exists: false } }] },
        { status: "processing", leaseExpiresAt: { $lte: now } },
      ] },
      { $set: { status: "processing", leaseId, leaseExpiresAt: new Date(now.getTime() + LEASE_MS) }, $inc: { attempts: 1 } },
      { returnDocument: "after" },
    );
    if (!notice) continue;
    try {
      const ownerId = notice.owner?._id || notice.owner;
      if (!ownerId) throw new Error("Notification owner is missing.");
      const shopNotification = {
        notificationId: String(notice._id),
        masterOrderId: order._id,
        subOrderId: subOrder._id,
        shopName: subOrder.shop?.name || "Your shop",
        customer: order.user,
        deliveryAddress: order.deliveryAddress,
        paymentMethod: order.paymentMethod === "Online" ? "Online Payment" : "Cash on Delivery",
        paymentStatus: order.paymentStatus,
        status: subOrder.status || "Pending",
        shop: subOrder.shop,
        items: subOrder.shopOrderItems,
        subTotal: subOrder.subTotal,
        createdAt: order.createdAt,
        readAt: notice.readAt || null,
      };
      io.to(String(ownerId)).emit("shopOrderNotification", shopNotification);
      io.to(String(ownerId)).emit("newOrderReceived", shopNotification);
      await NotificationModel.updateOne(
        { _id: notice._id, status: "processing", leaseId },
        { $set: { status: "sent", sentAt: new Date(), leaseId: undefined, leaseExpiresAt: undefined, nextAttemptAt: undefined, failureCode: undefined } },
      );
      sent += 1;
    } catch (error) {
      const attempts = Number(notice.attempts || 1);
      const permanent = attempts >= MAX_ATTEMPTS;
      await NotificationModel.updateOne(
        { _id: notice._id, status: "processing", leaseId },
        { $set: {
          status: permanent ? "permanent_failure" : "failed",
          failureCode: String(error.code || error.name || "NOTIFICATION_FAILED").slice(0, 120),
          nextAttemptAt: permanent ? undefined : retryTime(attempts),
          leaseId: undefined,
          leaseExpiresAt: undefined,
        } },
      );
      logger.error("Paid shop order notification failed", { event: "order.notification.failed", orderId: String(order._id), subOrderId: String(subOrder._id), attempt: attempts, errorCode: String(error.code || error.name) });
    }
  }

  const remaining = await NotificationModel.countDocuments({ order: order._id, status: { $ne: "sent" } });
  if (remaining === 0) {
    await OrderModel.updateOne({ _id: order._id, shopNotificationsStatus: "pending" }, { $set: { shopNotificationsStatus: "sent" } });
  }
  return { queued: (order.shopOrders || []).length, sent };
};

export const notifyPaidOnlineOrderShops = notifyPlacedOrderShops;

export const dispatchPendingOnlineOrderNotifications = async ({ io, OrderModel = Order, NotificationModel = ShopOrderNotification, limit = 25 }) => {
  if (!io) return 0;
  const pending = await OrderModel.find({ shopNotificationsStatus: "pending", $or: [
    { paymentMethod: "Online", paymentStatus: "Paid", successfulPaymentTransaction: { $ne: null } },
    { paymentMethod: { $in: ["COD", "Cash on Delivery"] }, paymentStatus: "CollectionPending" },
  ] }).select("_id").sort({ updatedAt: 1 }).limit(limit).lean();
  let sent = 0;
  for (const order of pending) {
    const result = await notifyPlacedOrderShops({ orderId: order._id, io, OrderModel, NotificationModel });
    sent += result.sent;
  }
  return sent;
};
