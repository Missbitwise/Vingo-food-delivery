import test from "node:test";
import assert from "node:assert/strict";
import { enqueueCustomerNotification, processCustomerNotificationBatch } from "../services/customerNotification.service.js";
import { getNotifications, getUnreadNotificationCount, markNotificationRead, markAllNotificationsRead } from "../controllers/notification.controller.js";
import CustomerNotification from "../models/customerNotification.model.js";
import ShopOrderNotification from "../models/shopOrderNotification.model.js";
import User from "../models/user.model.js";

const ids = { order: "507f1f77bcf86cd799439011", sub: "507f1f77bcf86cd799439012", customer: "507f1f77bcf86cd799439013", owner: "507f1f77bcf86cd799439014", notification: "507f1f77bcf86cd799439015" };
const makeResponse = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } });

test("customer event enqueue is stable-key idempotent and associates only trusted order data", async () => {
  let query;
  let update;
  const Model = { updateOne: async (filter, value) => { query = filter; update = value; return { modifiedCount: 1 }; } };
  const order = { _id: ids.order, user: ids.customer };
  const subOrder = { _id: ids.sub, owner: ids.owner };
  const inserted = await enqueueCustomerNotification({ order, subOrder, eventKey: `order:${ids.order}:placed`, type: "order_placed", title: "Placed", message: "Order placed", Model });
  assert.equal(inserted, true);
  assert.equal(String(query.order), ids.order);
  assert.equal(String(query.subOrderId), ids.sub);
  assert.equal(update.$push.customerEvents.customer, ids.customer);
  assert.equal(update.$push.customerEvents.eventKey, `order:${ids.order}:placed`);
  assert.match(JSON.stringify(query), /eventKey/);
});

test("an existing event is not inserted a second time", async () => {
  let upserts = 0;
  const Model = {
    updateOne: async (_filter, _value, options = {}) => { if (options.upsert) upserts += 1; return { modifiedCount: 0, upsertedCount: 0 }; },
    exists: async () => ({ _id: ids.order }),
  };
  const inserted = await enqueueCustomerNotification({ order: { _id: ids.order, user: ids.customer }, subOrder: { _id: ids.sub, owner: ids.owner }, eventKey: "stable-event", type: "order_placed", title: "Placed", message: "Order placed", Model });
  assert.equal(inserted, false);
  assert.equal(upserts, 0);
});

test("worker persists inbox before emitting, uses an idempotent inbox key, and completes the outbox event", async () => {
  let inboxPersisted = false;
  const event = { eventKey: "order:event:placed", customer: ids.customer, type: "order_placed", title: "Order placed", message: "We have it", emailImportant: false, status: "pending", attempts: 0 };
  const parent = { _id: ids.order, order: ids.order, subOrderId: ids.sub, customerEvents: [event] };
  const Model = {
    findOneAndUpdate: async (_filter, update) => { event.status = "processing"; event.leaseId = update.$set["customerEvents.$.leaseId"]; return parent; },
    findOne: () => ({ select() { return this; }, lean: async () => ({ customerEvents: [event] }) }),
    updateOne: async (_filter, update) => { Object.assign(event, Object.fromEntries(Object.entries(update.$set || {}).map(([key, value]) => [key.split(".").at(-1), value]))); return { matchedCount: 1 }; },
  };
  const InboxModel = { findOneAndUpdate: async (filter, update) => { assert.equal(filter.eventKey, event.eventKey); assert.equal(update.$setOnInsert.customer, ids.customer); inboxPersisted = true; return { _id: ids.notification, ...update.$setOnInsert }; } };
  let emitted = 0;
  const io = { to(room) { assert.equal(room, ids.customer); return { emit(name, payload) { assert.equal(inboxPersisted, true); assert.equal(name, "customerNotification"); assert.equal(payload._id, ids.notification); assert.equal(payload.eventKey, undefined); emitted += 1; } }; } };
  const processed = await processCustomerNotificationBatch({ io, Model, InboxModel, limit: 1 });
  assert.equal(processed, 1);
  assert.equal(event.status, "sent");
  assert.ok(event.completedAt);
  assert.equal(emitted, 1);
});

test("notification APIs scope all list, count, and read mutations to the authenticated customer", async (context) => {
  const original = {
    find: CustomerNotification.find,
    countDocuments: CustomerNotification.countDocuments,
    findOneAndUpdate: CustomerNotification.findOneAndUpdate,
    exists: CustomerNotification.exists,
    updateMany: CustomerNotification.updateMany,
  };
  context.after(() => Object.assign(CustomerNotification, original));
  const filters = [];
  CustomerNotification.find = (filter) => { filters.push(filter); return { select() { return this; }, sort() { return this; }, skip() { return this; }, limit() { return this; }, lean: async () => [{ _id: ids.notification }] }; };
  CustomerNotification.countDocuments = async (filter) => { filters.push(filter); return 2; };
  CustomerNotification.findOneAndUpdate = (filter) => { filters.push(filter); return { select() { return this; }, lean: async () => ({ _id: ids.notification, customer: ids.customer, readAt: new Date() }) }; };
  CustomerNotification.updateMany = async (filter) => { filters.push(filter); return { modifiedCount: 2 }; };
  CustomerNotification.exists = async (filter) => { filters.push(filter); return null; };
  const req = { user: { _id: ids.customer }, query: { page: "1", limit: "500" }, params: { notificationId: ids.notification } };
  const listResponse = makeResponse();
  await getNotifications(req, listResponse);
  assert.equal(listResponse.body.pagination.limit, 50);
  const countResponse = makeResponse();
  await getUnreadNotificationCount(req, countResponse);
  const readResponse = makeResponse();
  await markNotificationRead(req, readResponse);
  const readAllResponse = makeResponse();
  await markAllNotificationsRead(req, readAllResponse);
  assert.ok(filters.every((filter) => String(filter.customer) === ids.customer));
  assert.equal(readResponse.statusCode, 200);
  assert.equal(readAllResponse.body.modifiedCount, 2);
});

test("notification read endpoint validates IDs", async () => {
  const response = makeResponse();
  await markNotificationRead({ user: { _id: ids.customer }, params: { notificationId: "bad-id" } }, response);
  assert.equal(response.statusCode, 400);
});

test("worker retries persisted inbox failures with bounded backoff after restartable lease release", async () => {
  const event = { eventKey: "retry-event", customer: ids.customer, type: "order_placed", title: "Placed", message: "Order placed", status: "processing", attempts: 1, leaseId: null, leaseExpiresAt: new Date(Date.now() - 1000) };
  const parent = { _id: ids.order, order: ids.order, subOrderId: ids.sub, customerEvents: [event] };
  const filters = [];
  const Model = {
    findOneAndUpdate: async (filter, update) => { filters.push(filter); event.status = "processing"; event.leaseId = update.$set["customerEvents.$.leaseId"]; event.attempts += 1; return parent; },
    updateOne: async (_filter, update) => { Object.assign(event, Object.fromEntries(Object.entries(update.$set || {}).map(([key, value]) => [key.split(".").at(-1), value]))); return { matchedCount: 1 }; },
  };
  const processed = await processCustomerNotificationBatch({ Model, InboxModel: { findOneAndUpdate: async () => { throw Object.assign(new Error("temporary Mongo failure"), { code: "TEMPORARY" }); } }, limit: 1 });
  assert.equal(processed, 0);
  assert.equal(event.status, "failed");
  assert.ok(event.nextAttemptAt instanceof Date);
  assert.ok(event.nextAttemptAt.getTime() > Date.now());
  assert.match(JSON.stringify(filters[0]), /leaseExpiresAt/);
});

test("email retries are independent of persisted in-app delivery and honor customer preferences", async () => {
  const event = { eventKey: "email-retry", customer: ids.customer, type: "order_delivered", title: "Delivered", message: "Done", emailImportant: true, emailStatus: "pending", status: "pending", attempts: 0, emailAttempts: 0 };
  const parent = { _id: ids.order, order: ids.order, subOrderId: ids.sub, customerEvents: [event] };
  const Model = {
    findOneAndUpdate: async (_filter, update) => { event.status = "processing"; event.leaseId = update.$set["customerEvents.$.leaseId"]; event.attempts += 1; return parent; },
    findOne: () => ({ select() { return this; }, lean: async () => ({ customerEvents: [event] }) }),
    updateOne: async (_filter, update) => { Object.assign(event, Object.fromEntries(Object.entries(update.$set || {}).map(([key, value]) => [key.split(".").at(-1), value]))); return { matchedCount: 1 }; },
  };
  let sends = 0;
  let inboxWrites = 0;
  const options = { Model, UserModel: { findById: () => ({ select() { return this; }, lean: async () => ({ email: "customer@example.com", notificationPreferences: { emailEnabled: true } }) }) }, InboxModel: { findOneAndUpdate: async () => { inboxWrites += 1; return { _id: ids.notification, eventKey: event.eventKey }; } }, EmailConfigured: () => true, EmailSender: async () => { sends += 1; if (sends === 1) throw Object.assign(new Error("SMTP retry"), { code: "ECONNECTION" }); } };
  await processCustomerNotificationBatch({ ...options, limit: 1 });
  assert.equal(event.status, "sent");
  assert.equal(event.emailStatus, "failed");
  event.emailNextAttemptAt = undefined;
  await processCustomerNotificationBatch({ ...options, limit: 1 });
  assert.equal(event.emailStatus, "sent");
  assert.equal(sends, 2);
  assert.equal(inboxWrites, 2);
});

test("email preference defaults on for existing profiles and suppresses only email", async () => {
  const profile = new User({ fullName: "Customer", email: "customer@example.com", mobile: "1234567890", role: "user" });
  assert.equal(profile.notificationPreferences.emailEnabled, true);
  const event = { eventKey: "email-disabled", customer: ids.customer, type: "order_delivered", title: "Delivered", message: "Done", emailImportant: true, emailStatus: "pending", status: "pending", attempts: 0 };
  const Model = {
    findOneAndUpdate: async (_filter, update) => { event.status = "processing"; event.leaseId = update.$set["customerEvents.$.leaseId"]; return { _id: ids.order, order: ids.order, subOrderId: ids.sub, customerEvents: [event] }; },
    findOne: () => ({ select() { return this; }, lean: async () => ({ customerEvents: [event] }) }),
    updateOne: async (_filter, update) => { Object.assign(event, Object.fromEntries(Object.entries(update.$set || {}).map(([key, value]) => [key.split(".").at(-1), value]))); return { matchedCount: 1 }; },
  };
  let sends = 0;
  await processCustomerNotificationBatch({ Model, InboxModel: { findOneAndUpdate: async () => ({ _id: ids.notification }) }, UserModel: { findById: () => ({ select() { return this; }, lean: async () => ({ email: "customer@example.com", notificationPreferences: { emailEnabled: false } }) }) }, EmailConfigured: () => true, EmailSender: async () => { sends += 1; }, limit: 1 });
  assert.equal(sends, 0);
  assert.equal(event.emailStatus, "skipped");
  assert.equal(event.status, "sent");
});

test("notification inbox and customer event keys declare unique and customer pagination indexes", () => {
  const inboxIndexes = CustomerNotification.schema.indexes();
  assert.ok(inboxIndexes.some(([keys, options]) => keys.eventKey === 1 && options.unique));
  assert.ok(inboxIndexes.some(([keys]) => keys.customer === 1 && keys.createdAt === -1));
  const outboxIndexes = ShopOrderNotification.schema.indexes();
  assert.ok(outboxIndexes.some(([keys, options]) => keys["customerEvents.eventKey"] === 1 && options.unique));
});
