import crypto from "node:crypto";
import mongoose from "mongoose";
import logger from "../config/logger.js";
import ShopOrderNotification from "../models/shopOrderNotification.model.js";
import CustomerNotification from "../models/customerNotification.model.js";
import User from "../models/user.model.js";
import { sendCustomerNotificationMail, isEmailConfigured } from "../utils/mail.js";

const MAX_ATTEMPTS = 8;
const LEASE_MS = 60_000;
const BACKOFF_CAP_MS = 60 * 60_000;
const retryAt = (attempts) => new Date(Date.now() + Math.min(5_000 * (2 ** Math.max(0, attempts - 1)), BACKOFF_CAP_MS));
const claimedFilter = (parentId, eventKey, leaseId) => ({ _id: parentId, customerEvents: { $elemMatch: { eventKey, leaseId } } });

export const enqueueCustomerNotification = async ({ order, subOrder, customerId, eventKey, type, title, message, metadata, emailImportant = false, session, Model = ShopOrderNotification }) => {
  if (Model === ShopOrderNotification && mongoose.connection.readyState !== 1) return false;
  const resolvedCustomer = customerId || order?.user?._id || order?.user;
  const resolvedSubOrder = subOrder?._id || subOrder;
  if (!order?._id || !resolvedSubOrder || !resolvedCustomer || !eventKey) throw new Error("Customer notification requires persisted order, suborder, customer and event key.");
  const event = { eventKey, customer: resolvedCustomer, type, title, message, ...(metadata ? { metadata } : {}), emailImportant,
    status: "pending", attempts: 0, emailStatus: "pending", emailAttempts: 0 };
  const options = { ...(session ? { session } : {}) };
  try {
    const appended = await Model.updateOne(
      { order: order._id, subOrderId: resolvedSubOrder, customerEvents: { $not: { $elemMatch: { eventKey } } } },
      { $push: { customerEvents: event } },
      options,
    );
    if (appended.modifiedCount) return true;
    const existingQuery = Model.exists({ "customerEvents.eventKey": eventKey });
    if (session) existingQuery.session(session);
    if (await existingQuery) return false;
    const result = await Model.updateOne(
      { order: order._id, subOrderId: resolvedSubOrder },
      { $setOnInsert: { order: order._id, subOrderId: resolvedSubOrder, owner: subOrder?.owner || order.shopOrders?.id?.(resolvedSubOrder)?.owner }, $push: { customerEvents: event } },
      { ...options, upsert: true, setDefaultsOnInsert: true },
    );
    return Boolean(result.upsertedCount || result.modifiedCount);
  } catch (error) {
    if (error.code === 11000) {
      const existsQuery = Model.exists({ "customerEvents.eventKey": eventKey });
      const exists = await existsQuery;
      if (exists) return false;
    }
    throw error;
  }
};

const claimEvent = async ({ Model, now }) => {
  const leaseId = crypto.randomUUID();
  const eventReady = { $or: [
    { status: "pending" },
    { status: "failed", $or: [{ nextAttemptAt: { $lte: now } }, { nextAttemptAt: { $exists: false } }] },
    { status: "processing", leaseExpiresAt: { $lte: now } },
    { status: "sent", emailImportant: true, emailStatus: { $in: ["pending", "failed"] }, $or: [{ emailNextAttemptAt: { $lte: now } }, { emailNextAttemptAt: { $exists: false } }] },
  ] };
  const parent = await Model.findOneAndUpdate(
    { customerEvents: { $elemMatch: eventReady } },
    { $set: { "customerEvents.$.status": "processing", "customerEvents.$.leaseId": leaseId, "customerEvents.$.leaseExpiresAt": new Date(now.getTime() + LEASE_MS) }, $inc: { "customerEvents.$.attempts": 1 } },
    { returnDocument: "after", sort: { updatedAt: 1 } },
  );
  if (!parent) return null;
  const event = parent.customerEvents.find((entry) => entry.status === "processing" && entry.leaseId === leaseId);
  return event ? { parent, event, leaseId } : null;
};

const processEmail = async ({ event, Model, parent, leaseId, UserModel, emailSender = sendCustomerNotificationMail, emailConfigured = isEmailConfigured }) => {
  const current = await Model.findOne({ _id: parent._id, "customerEvents.eventKey": event.eventKey }).select("customerEvents").lean();
  const latest = current?.customerEvents?.find((candidate) => candidate.eventKey === event.eventKey);
  if (!latest || latest.emailStatus === "sent" || latest.emailStatus === "skipped" || latest.emailStatus === "permanent_failure") return;
  const now = new Date();
  if (latest.emailNextAttemptAt && latest.emailNextAttemptAt > now) return;
  if (!event.emailImportant || !emailConfigured()) {
    await Model.updateOne(claimedFilter(parent._id, event.eventKey, leaseId), { $set: { "customerEvents.$.emailStatus": "skipped" } });
    return;
  }
  const customer = await UserModel.findById(event.customer).select("email notificationPreferences").lean();
  if (customer?.notificationPreferences?.emailEnabled === false || !customer?.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) {
    await Model.updateOne(claimedFilter(parent._id, event.eventKey, leaseId), { $set: { "customerEvents.$.emailStatus": "skipped" } });
    return;
  }
  const attempts = Number(latest.emailAttempts || 0) + 1;
  try {
    await emailSender(customer.email, { title: event.title, message: event.message, eventKey: event.eventKey, metadata: event.metadata });
    await Model.updateOne(claimedFilter(parent._id, event.eventKey, leaseId), { $set: { "customerEvents.$.emailStatus": "sent", "customerEvents.$.emailAttempts": Number(latest.emailAttempts || 0) + 1, "customerEvents.$.emailFailureCode": undefined, "customerEvents.$.emailNextAttemptAt": undefined } });
  } catch (error) {
    const permanent = attempts >= MAX_ATTEMPTS;
    await Model.updateOne(claimedFilter(parent._id, event.eventKey, leaseId), { $set: {
      "customerEvents.$.emailStatus": permanent ? "permanent_failure" : "failed",
      "customerEvents.$.emailAttempts": attempts,
      "customerEvents.$.emailFailureCode": String(error.code || error.name || "EMAIL_FAILED").slice(0, 120),
      "customerEvents.$.emailNextAttemptAt": permanent ? undefined : retryAt(attempts),
    } });
    logger.warn("Customer notification email delivery failed", { event: "customer.notification.email_failed", eventKey: event.eventKey, attempt: attempts, errorCode: String(error.code || error.name) });
  }
  // The lease is still held while email handling is performed; this check is intentionally last.
  await Model.updateOne(claimedFilter(parent._id, event.eventKey, leaseId), { $set: { "customerEvents.$.leaseExpiresAt": new Date(Date.now() + LEASE_MS) } });
};

export const processCustomerNotificationBatch = async ({ io, Model = ShopOrderNotification, InboxModel = CustomerNotification, UserModel = User, EmailSender, EmailConfigured, limit = 25, now = new Date() } = {}) => {
  let processed = 0;
  for (let index = 0; index < limit; index += 1) {
    const claimed = await claimEvent({ Model, now });
    if (!claimed) break;
    const { parent, event, leaseId } = claimed;
    const heartbeat = setInterval(() => {
      void Model.updateOne(claimedFilter(parent._id, event.eventKey, leaseId), { $set: { "customerEvents.$.leaseExpiresAt": new Date(Date.now() + LEASE_MS) } })
        .catch((error) => logger.warn("Customer notification lease heartbeat failed", { event: "customer.notification.heartbeat_failed", eventKey: event.eventKey, errorCode: String(error.code || error.name) }));
    }, Math.floor(LEASE_MS / 3));
    heartbeat.unref?.();
    try {
      const inbox = await InboxModel.findOneAndUpdate({ eventKey: event.eventKey }, { $setOnInsert: {
        eventKey: event.eventKey, customer: event.customer, type: event.type, title: event.title, message: event.message,
        relatedOrder: parent.order, relatedSubOrder: parent.subOrderId, ...(event.metadata ? { metadata: event.metadata } : {}),
      } }, { upsert: true, returnDocument: "after", setDefaultsOnInsert: true });
      if (io && inbox && !event.inboxCreatedAt) {
        const payload = inbox.toObject ? inbox.toObject() : { ...inbox };
        delete payload.eventKey;
        io.to(String(event.customer)).emit("customerNotification", payload);
      }
      await processEmail({ event, Model, parent, leaseId, UserModel, emailSender: EmailSender, emailConfigured: EmailConfigured });
      const completed = await Model.updateOne(claimedFilter(parent._id, event.eventKey, leaseId), { $set: {
        "customerEvents.$.status": "sent", "customerEvents.$.inboxCreatedAt": new Date(), "customerEvents.$.completedAt": new Date(),
        "customerEvents.$.failureCode": undefined, "customerEvents.$.nextAttemptAt": undefined,
        "customerEvents.$.leaseId": undefined, "customerEvents.$.leaseExpiresAt": undefined,
      } });
      if (!completed.matchedCount) throw Object.assign(new Error("Customer notification worker lease expired."), { code: "NOTIFICATION_LEASE_LOST" });
      processed += 1;
    } catch (error) {
      const attempts = Number(event.attempts || 1);
      const permanent = attempts >= MAX_ATTEMPTS;
      await Model.updateOne(claimedFilter(parent._id, event.eventKey, leaseId), { $set: {
        "customerEvents.$.status": permanent ? "permanent_failure" : "failed",
        "customerEvents.$.failureCode": String(error.code || error.name || "NOTIFICATION_FAILED").slice(0, 120),
        "customerEvents.$.nextAttemptAt": permanent ? undefined : retryAt(attempts),
        "customerEvents.$.leaseId": undefined, "customerEvents.$.leaseExpiresAt": undefined,
      } });
      logger.warn("Customer notification processing failed", { event: "customer.notification.failed", eventKey: event.eventKey, attempt: attempts, errorCode: String(error.code || error.name) });
    } finally { clearInterval(heartbeat); }
  }
  return processed;
};
