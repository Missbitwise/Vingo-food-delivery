import mongoose from "mongoose";
import CustomerNotification from "../models/customerNotification.model.js";
import User from "../models/user.model.js";
import ShopOrderNotification from "../models/shopOrderNotification.model.js";
import logger from "../config/logger.js";

export const getNotifications = async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
  const filter = { customer: req.user._id };
  try {
    const [notifications, total, unreadCount] = await Promise.all([
      CustomerNotification.find(filter).select("-eventKey").sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      CustomerNotification.countDocuments(filter),
      CustomerNotification.countDocuments({ ...filter, readAt: null }),
    ]);
    return res.status(200).json({ success: true, notifications, pagination: { page, limit, total, hasMore: page * limit < total }, unreadCount });
  } catch (error) {
    logger.error("Customer notification inbox lookup failed", { errorName: error.name });
    return res.status(500).json({ success: false, message: "Could not retrieve notifications." });
  }
};

export const getUnreadNotificationCount = async (req, res) => {
  try {
    const count = await CustomerNotification.countDocuments({ customer: req.user._id, readAt: null });
    return res.status(200).json({ success: true, unreadCount: count });
  } catch (error) {
    logger.error("Customer unread notification count failed", { errorName: error.name });
    return res.status(500).json({ success: false, message: "Could not retrieve unread count." });
  }
};

export const markNotificationRead = async (req, res) => {
  const { notificationId } = req.params;
  if (!/^[a-f\d]{24}$/i.test(notificationId) || !mongoose.isValidObjectId(notificationId)) return res.status(400).json({ success: false, message: "Invalid notification ID." });
  try {
    const notification = await CustomerNotification.findOneAndUpdate({ _id: notificationId, customer: req.user._id, readAt: null }, { $set: { readAt: new Date() } }, { returnDocument: "after" }).select("-eventKey").lean();
    if (notification) return res.status(200).json({ success: true, notification });
    const existing = await CustomerNotification.exists({ _id: notificationId, customer: req.user._id });
    if (existing) return res.status(200).json({ success: true, alreadyRead: true });
    return res.status(404).json({ success: false, message: "Notification not found." });
  } catch (error) {
    logger.error("Customer notification read update failed", { errorName: error.name });
    return res.status(500).json({ success: false, message: "Could not update notification." });
  }
};

export const markAllNotificationsRead = async (req, res) => {
  try {
    const result = await CustomerNotification.updateMany({ customer: req.user._id, readAt: null }, { $set: { readAt: new Date() } });
    return res.status(200).json({ success: true, modifiedCount: result.modifiedCount });
  } catch (error) {
    logger.error("Customer notifications read-all update failed", { errorName: error.name });
    return res.status(500).json({ success: false, message: "Could not update notifications." });
  }
};

export const getNotificationPreferences = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select("notificationPreferences").lean();
    if (!user) return res.status(404).json({ success: false, message: "Customer not found." });
    return res.status(200).json({ success: true, preferences: { emailEnabled: user.notificationPreferences?.emailEnabled !== false } });
  } catch (error) {
    logger.error("Customer notification preference lookup failed", { errorName: error.name });
    return res.status(500).json({ success: false, message: "Could not retrieve notification preferences." });
  }
};

export const updateNotificationPreferences = async (req, res) => {
  const { emailEnabled } = req.body || {};
  if (typeof emailEnabled !== "boolean") return res.status(400).json({ success: false, message: "emailEnabled must be a boolean." });
  try {
    const user = await User.findOneAndUpdate({ _id: req.user._id, role: "user" }, { $set: { "notificationPreferences.emailEnabled": emailEnabled } }, { returnDocument: "after" }).select("notificationPreferences").lean();
    if (!user) return res.status(404).json({ success: false, message: "Customer not found." });
    return res.status(200).json({ success: true, preferences: user.notificationPreferences });
  } catch (error) {
    logger.error("Customer notification preference update failed", { errorName: error.name });
    return res.status(500).json({ success: false, message: "Could not update notification preferences." });
  }
};

const ownerNotificationQuery = (ownerId) => ShopOrderNotification.find({ owner: ownerId })
  .sort({ createdAt: -1, _id: -1 });

const ownerNotificationView = (notification) => {
  const row = notification.toObject ? notification.toObject() : notification;
  const order = row.order && typeof row.order === "object" ? row.order : null;
  const subOrder = order?.shopOrders?.find((entry) => String(entry._id) === String(row.subOrderId));
  return {
    _id: row._id,
    masterOrderId: order?._id || row.order,
    subOrderId: row.subOrderId,
    shopName: subOrder?.shop?.name || "Your shop",
    customerName: order?.user?.fullName || "Customer",
    items: (subOrder?.shopOrderItems || []).map((line) => ({ name: line.item?.name || "Item", quantity: line.quantity })),
    subTotal: subOrder?.subTotal,
    paymentMethod: order?.paymentMethod,
    paymentStatus: order?.paymentStatus,
    status: subOrder?.status,
    createdAt: row.createdAt,
    readAt: row.readAt,
  };
};

export const getOwnerNotifications = async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
  const owner = req.user._id;
  try {
    const [rows, total, unreadCount] = await Promise.all([
      ownerNotificationQuery(owner).skip((page - 1) * limit).limit(limit)
        .populate({ path: "order", select: "user paymentMethod paymentStatus shopOrders createdAt", populate: [
          { path: "user", select: "fullName" },
          { path: "shopOrders.shop", select: "name" },
          { path: "shopOrders.shopOrderItems.item", select: "name" },
        ] }).lean(),
      ShopOrderNotification.countDocuments({ owner }),
      ShopOrderNotification.countDocuments({ owner, readAt: null }),
    ]);
    return res.status(200).json({ success: true, notifications: rows.map(ownerNotificationView), pagination: { page, limit, total, hasMore: page * limit < total }, unreadCount });
  } catch (error) {
    logger.error("Shop notification inbox lookup failed", { errorName: error.name });
    return res.status(500).json({ success: false, message: "Could not retrieve notifications." });
  }
};

export const markOwnerNotificationRead = async (req, res) => {
  const { notificationId } = req.params;
  if (!/^[a-f\\d]{24}$/i.test(notificationId) || !mongoose.isValidObjectId(notificationId)) return res.status(400).json({ success: false, message: "Invalid notification ID." });
  try {
    const notification = await ShopOrderNotification.findOneAndUpdate({ _id: notificationId, owner: req.user._id, readAt: null }, { $set: { readAt: new Date() } }, { returnDocument: "after" }).lean();
    if (notification) return res.status(200).json({ success: true, notification: ownerNotificationView(notification) });
    const existing = await ShopOrderNotification.exists({ _id: notificationId, owner: req.user._id });
    if (existing) return res.status(200).json({ success: true, alreadyRead: true });
    return res.status(404).json({ success: false, message: "Notification not found." });
  } catch (error) {
    logger.error("Shop notification read update failed", { errorName: error.name });
    return res.status(500).json({ success: false, message: "Could not update notification." });
  }
};

export const markAllOwnerNotificationsRead = async (req, res) => {
  try {
    const result = await ShopOrderNotification.updateMany({ owner: req.user._id, readAt: null }, { $set: { readAt: new Date() } });
    return res.status(200).json({ success: true, modifiedCount: result.modifiedCount });
  } catch (error) {
    logger.error("Shop notifications read-all update failed", { errorName: error.name });
    return res.status(500).json({ success: false, message: "Could not update notifications." });
  }
};

export const getOwnerUnreadNotificationCount = async (req, res) => {
  try {
    const unreadCount = await ShopOrderNotification.countDocuments({ owner: req.user._id, readAt: null });
    return res.status(200).json({ success: true, unreadCount });
  } catch (error) {
    logger.error("Shop unread notification count failed", { errorName: error.name });
    return res.status(500).json({ success: false, message: "Could not retrieve unread count." });
  }
};
