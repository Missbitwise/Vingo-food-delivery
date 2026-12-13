import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { placeOrderSchema } from "../validations/order.validation.js";
import { verifyPaymentSchema } from "../validations/payment.validation.js";
import { calculateOrderPricing } from "../utils/orderCart.js";
import { openApiSpec } from "../config/swagger.js";
import PaymentTransaction from "../models/paymentTransaction.model.js";
import {
  applyCapturedPayment,
  createCODOrder,
  createOnlineCheckout,
  createPaymentRetry,
  confirmCODCollection,
  PaymentServiceError,
  PAYMENT_SETTLEMENT_COMMIT_TIMEOUT_MS,
  processRazorpayWebhook,
  recordRefund,
  validateProviderPayment,
  verifyAndSettlePayment,
  verifyRazorpaySignature,
  verifyWebhookSignature,
  withOptionalTransaction,
} from "../services/payment.service.js";

const ids = {
  customer: "64a000000000000000000001",
  order: "64b000000000000000000001",
  attempt: "64c000000000000000000001",
  attempt2: "64c000000000000000000002",
};
const secret = "razorpay-test-secret";
const signatureFor = (orderId, paymentId) => crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
const valueFor = (value, operator, expected) => {
  if (operator === "$exists") return expected ? value !== undefined : value === undefined;
  if (operator === "$lte") return value <= expected;
  if (operator === "$ne") return value !== expected;
  if (operator === "$nin") return !expected.includes(value);
  if (operator === "$in") return expected.includes(value);
  return false;
};
const matchesValue = (actual, expected) => {
  if (expected && typeof expected === "object" && !Array.isArray(expected)) {
    return Object.entries(expected).every(([operator, value]) => valueFor(actual, operator, value));
  }
  return expected === null ? actual == null : actual === expected;
};

test("payment verification contract requires the checkout paymentAttemptId and Razorpay fields", () => {
  const payload = {
    paymentAttemptId: ids.attempt,
    razorpay_order_id: "order_provider_1",
    razorpay_payment_id: "payment_provider_1",
    razorpay_signature: "a".repeat(64),
  };
  assert.equal(verifyPaymentSchema.safeParse({ body: payload }).success, true);
  assert.equal(verifyPaymentSchema.safeParse({ body: { ...payload, paymentAttemptId: undefined } }).success, false);
});

test("Mongo payment transactions bound commit time without a client operation deadline", async (t) => {
  let receivedOptions;
  const session = {
    async withTransaction(work, options) { receivedOptions = options; await work(); },
    async endSession() {},
  };
  t.mock.method(mongoose.connection, "getClient", () => ({ topology: { description: { type: "ReplicaSetWithPrimary" } } }));
  t.mock.method(mongoose, "startSession", async () => session);
  await withOptionalTransaction(async () => "completed", { maxCommitTimeMS: PAYMENT_SETTLEMENT_COMMIT_TIMEOUT_MS });
  assert.deepEqual(receivedOptions, { maxCommitTimeMS: 5_000 });
});

function stores({ order = {}, payments = [], transactions = [] } = {}) {
  const orderDoc = { _id: ids.order, paymentStatus: "Pending", successfulPayment: null, ...order };
  const paymentDocs = new Map(payments.map((payment) => [String(payment._id), { ...payment }]));
  const transactionDocs = new Map(transactions.map((transaction) => [String(transaction._id), { refunds: [], refundedAmountPaise: 0, ...transaction }]));
  const paymentMatches = (doc, filter) => Object.entries(filter).every(([key, expected]) => {
    if (key === "$or") return expected.some((branch) => paymentMatches(doc, branch));
    if (key.includes(".")) {
      const [root, child] = key.split(".");
      return matchesValue(doc[root]?.[child], expected);
    }
    return matchesValue(doc[key], expected);
  });
  const orderMatches = (doc, filter) => Object.entries(filter).every(([key, expected]) => {
    if (key === "$or") return expected.some((branch) => orderMatches(doc, branch));
    return matchesValue(doc[key], expected);
  });
  const updateDoc = (doc, update) => {
    for (const [key, value] of Object.entries(update.$set || {})) doc[key] = value;
    for (const [key, value] of Object.entries(update.$inc || {})) doc[key] = (doc[key] || 0) + value;
    for (const [key, value] of Object.entries(update.$max || {})) doc[key] = Math.max(doc[key] || 0, value);
    for (const key of Object.keys(update.$unset || {})) delete doc[key];
    for (const [key, value] of Object.entries(update.$push || {})) doc[key].push(value);
  };

  const PaymentModel = {
    async findOne(filter) {
      return [...paymentDocs.values()].find((doc) => paymentMatches(doc, filter)) || null;
    },
    async findById(id) { return paymentDocs.get(String(id)) || null; },
    async findOneAndUpdate(filter, update) {
      const doc = [...paymentDocs.values()].find((entry) => paymentMatches(entry, filter));
      if (!doc) return null;
      updateDoc(doc, update);
      return doc;
    },
    async updateOne(filter, update) {
      const doc = [...paymentDocs.values()].find((entry) => paymentMatches(entry, filter));
      if (!doc) return { modifiedCount: 0 };
      updateDoc(doc, update);
      return { modifiedCount: 1 };
    },
    async findOneAndUpdateWithUpsert(filter, update) { return this.findOneAndUpdate(filter, update); },
    async countDocuments(filter) { return [...paymentDocs.values()].filter((doc) => paymentMatches(doc, filter)).length; },
    async create(data) {
      const doc = { _id: ids.attempt2, status: "creating_order", refunds: [], collections: [], ...data };
      paymentDocs.set(String(doc._id), doc);
      return doc;
    },
    async findOneAndUpdateUpsert(filter, update) {
      let doc = [...paymentDocs.values()].find((entry) => paymentMatches(entry, filter));
      if (!doc) {
        doc = { _id: ids.attempt2, refunds: [], collections: [], ...update.$setOnInsert };
        paymentDocs.set(String(doc._id), doc);
      }
      return doc;
    },
  };

  // The ODM's upsert method is represented separately to keep the mock's returned
  // record behavior close to findOneAndUpdate({ upsert: true }).
  const originalFindOneAndUpdate = PaymentModel.findOneAndUpdate.bind(PaymentModel);
  PaymentModel.findOneAndUpdate = async (filter, update, options = {}) => {
    const existing = [...paymentDocs.values()].find((entry) => paymentMatches(entry, filter));
    if (existing) return originalFindOneAndUpdate(filter, update);
    if (!options.upsert) return null;
    const doc = { _id: ids.attempt2, refunds: [], collections: [], ...update.$setOnInsert };
    paymentDocs.set(String(doc._id), doc);
    return doc;
  };

  const OrderModel = {
    async findOne(filter) { return orderMatches(orderDoc, filter) ? orderDoc : null; },
    async findById(id) { return String(id) === String(orderDoc._id) ? orderDoc : null; },
    async findOneAndUpdate(filter, update, options = {}) {
      if (!orderMatches(orderDoc, filter)) {
        if (!options.upsert) return null;
        Object.assign(orderDoc, update.$setOnInsert);
      } else updateDoc(orderDoc, update);
      return orderDoc;
    },
    async updateOne(filter, update) {
      if (!orderMatches(orderDoc, filter)) return { modifiedCount: 0 };
      updateDoc(orderDoc, update);
      return { modifiedCount: 1 };
    },
  };
  const transactionMatches = (doc, filter) => Object.entries(filter).every(([key, expected]) => {
    if (key === "$or") return expected.some((branch) => transactionMatches(doc, branch));
    if (key === "refunds.providerRefundId") return expected.$ne ? !doc.refunds.some((entry) => entry.providerRefundId === expected.$ne) : doc.refunds.some((entry) => entry.providerRefundId === expected);
    if (key === "refunds") return expected.$elemMatch ? doc.refunds.some((entry) => Object.entries(expected.$elemMatch).every(([field, condition]) => matchesValue(entry[field], condition))) : true;
    return matchesValue(doc[key], expected);
  });
  const PaymentTransactionModel = {
    async findOne(filter) { return [...transactionDocs.values()].find((doc) => transactionMatches(doc, filter)) || null; },
    async findById(id) { return transactionDocs.get(String(id)) || null; },
    async create(data) {
      if ([...transactionDocs.values()].some((doc) => doc.provider === data.provider && doc.razorpayPaymentId === data.razorpayPaymentId)) {
        const error = new Error("duplicate provider transaction"); error.code = 11000; throw error;
      }
      const _id = `64e000000000000000${String(transactionDocs.size + 1).padStart(4, "0")}`;
      const doc = { _id, refunds: [], refundedAmountPaise: 0, reconciliationStatus: "pending", ...data };
      transactionDocs.set(String(_id), doc);
      return doc;
    },
    async updateOne(filter, update) {
      const doc = [...transactionDocs.values()].find((entry) => transactionMatches(entry, filter));
      if (!doc) return { modifiedCount: 0, matchedCount: 0 };
      if (update.$set?.["refunds.$.status"]) {
        const id = filter.refunds.$elemMatch.providerRefundId;
        const refund = doc.refunds.find((entry) => entry.providerRefundId === id);
        if (refund) refund.status = update.$set["refunds.$.status"];
      }
      const set = { ...(update.$set || {}) };
      delete set["refunds.$.status"];
      updateDoc(doc, { ...update, $set: set });
      return { modifiedCount: 1, matchedCount: 1 };
    },
    async findOneAndUpdate(filter, update) {
      const doc = [...transactionDocs.values()].find((entry) => transactionMatches(entry, filter));
      if (!doc) return null;
      await this.updateOne(filter, update);
      return doc;
    },
    find(filter) { return { lean: async () => [...transactionDocs.values()].filter((doc) => transactionMatches(doc, filter)) }; },
  };
  return { OrderModel, PaymentModel, PaymentTransactionModel, orderDoc, paymentDocs, transactionDocs };
}

function shopNotificationStore() {
  const rows = [];
  let nextId = 0;
  const NotificationModel = {
    async updateOne(filter, update, options = {}) {
      let row = filter._id
        ? rows.find((entry) => entry._id === filter._id && (!filter.status || entry.status === filter.status) && (!filter.leaseId || entry.leaseId === filter.leaseId))
        : rows.find((entry) => String(entry.order) === String(filter.order) && String(entry.subOrderId) === String(filter.subOrderId));
      if (!row && options.upsert) {
        row = { _id: `notice-${++nextId}`, ...update.$setOnInsert };
        rows.push(row);
      }
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      for (const [key, value] of Object.entries(update.$set || {})) row[key] = value;
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async findOneAndUpdate(filter, update) {
      const row = rows.find((entry) => String(entry.order) === String(filter.order) && String(entry.subOrderId) === String(filter.subOrderId)
        && (entry.status === "pending" || (entry.status === "failed" && (!entry.nextAttemptAt || entry.nextAttemptAt <= new Date())) || (entry.status === "processing" && entry.leaseExpiresAt <= new Date())));
      if (!row) return null;
      Object.assign(row, update.$set);
      row.attempts += update.$inc?.attempts || 0;
      return row;
    },
    async countDocuments(filter) { return rows.filter((entry) => String(entry.order) === String(filter.order) && entry.status !== "sent").length; },
  };
  return { NotificationModel, rows };
}

const socketRecorder = ({ fail = false } = {}) => {
  const emitted = [];
  const io = { to(room) { return { emit(event, payload) { if (fail) throw new Error("socket unavailable"); emitted.push({ room, event, payload }); } }; } };
  return { io, emitted };
};

const paymentAttempt = (overrides = {}) => ({
  _id: ids.attempt,
  order: ids.order,
  customer: ids.customer,
  provider: "razorpay",
  razorpayOrderId: "order_provider_1",
  amountPaise: 12500,
  currency: "INR",
  status: "created",
  idempotencyKey: "checkout-key-0001",
  attemptNumber: 1,
  receipt: "wgp_test_receipt",
  refunds: [],
  collections: [],
  ...overrides,
});

const providerPayment = (overrides = {}) => ({
  id: "payment_provider_1",
  order_id: "order_provider_1",
  amount: 12500,
  currency: "INR",
  status: "captured",
  ...overrides,
});

test("HMAC verification uses exact identifiers, validates hex, and compares timing-safely", () => {
  const signature = signatureFor("order_provider_1", "payment_provider_1");
  assert.equal(verifyRazorpaySignature("order_provider_1", "payment_provider_1", signature, secret), true);
  assert.equal(verifyRazorpaySignature("order_provider_2", "payment_provider_1", signature, secret), false);
  assert.equal(verifyRazorpaySignature("order_provider_1", "payment_provider_1", "invalid", secret), false);
  const raw = Buffer.from('{"event":"payment.captured"}');
  const hookSignature = crypto.createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(verifyWebhookSignature(raw, hookSignature, secret), true);
  assert.equal(verifyWebhookSignature(Buffer.from("different"), hookSignature, secret), false);
});

test("provider state validation rejects wrong order, amount, currency, or payment ID", () => {
  const attempt = paymentAttempt();
  assert.equal(validateProviderPayment(attempt, providerPayment(), "payment_provider_1"), "captured");
  for (const invalid of [
    providerPayment({ order_id: "another_order" }),
    providerPayment({ amount: 12499 }),
    providerPayment({ currency: "USD" }),
    providerPayment({ id: "another_payment" }),
  ]) assert.throws(() => validateProviderPayment(attempt, invalid, "payment_provider_1"), PaymentServiceError);
});

test("successful verification records captured payment and settles the associated order", async () => {
  const attempt = paymentAttempt();
  const db = stores({ payments: [attempt] });
  let providerFetches = 0;
  const result = await verifyAndSettlePayment({
    userId: ids.customer, paymentAttemptId: ids.attempt, razorpayOrderId: attempt.razorpayOrderId,
    razorpayPaymentId: "payment_provider_1", signature: signatureFor(attempt.razorpayOrderId, "payment_provider_1"),
    razorpaySecret: secret, PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel,
    razorpay: { payments: { async fetch() { providerFetches += 1; return providerPayment(); } } },
  });
  assert.equal(providerFetches, 1);
  assert.equal(result.settled, true);
  assert.equal(db.orderDoc.paymentStatus, "Paid");
  assert.equal(String(db.orderDoc.successfulPayment), String(ids.attempt));
  assert.equal(db.paymentDocs.get(ids.attempt).status, "captured");
});

test("Mongo operation timeout after provider capture remains pending and settles idempotently on verification retry", async () => {
  const attempt = paymentAttempt();
  const db = stores({ payments: [attempt] });
  const findOneAndUpdate = db.OrderModel.findOneAndUpdate.bind(db.OrderModel);
  db.OrderModel.findOneAndUpdate = async () => {
    const error = new Error("operation exceeded transaction client-side timeout");
    error.name = "MongoOperationTimeoutError";
    throw error;
  };
  const input = {
    userId: ids.customer,
    paymentAttemptId: ids.attempt,
    razorpayOrderId: attempt.razorpayOrderId,
    razorpayPaymentId: "payment_provider_1",
    signature: signatureFor(attempt.razorpayOrderId, "payment_provider_1"),
    razorpaySecret: secret,
    requestId: "request-timeout-test",
    PaymentModel: db.PaymentModel,
    OrderModel: db.OrderModel,
    PaymentTransactionModel: db.PaymentTransactionModel,
    razorpay: { payments: { async fetch() { return providerPayment(); } } },
  };

  await assert.rejects(verifyAndSettlePayment(input), (error) => error.code === "PAYMENT_SETTLEMENT_PENDING" && error.statusCode === 503);
  assert.equal(db.orderDoc.paymentStatus, "Pending");
  assert.equal(db.paymentDocs.get(ids.attempt).status, "created");
  assert.equal(db.transactionDocs.size, 1);
  const captured = [...db.transactionDocs.values()][0];
  assert.equal(captured.providerStatus, "captured");
  assert.equal(captured.reconciliationStatus, "pending");

  db.OrderModel.findOneAndUpdate = findOneAndUpdate;
  const retry = await verifyAndSettlePayment(input);
  assert.equal(retry.settled, true);
  assert.equal(db.orderDoc.paymentStatus, "Paid");
  assert.equal(db.transactionDocs.size, 1, "retry reuses the captured provider transaction");
  assert.equal(db.paymentDocs.get(ids.attempt).settledTransaction, captured._id);
});

test("Razorpay status timeout leaves the local payment and order unsettled for safe retry or webhook recovery", async () => {
  const attempt = paymentAttempt();
  const db = stores({ payments: [attempt] });
  await assert.rejects(verifyAndSettlePayment({
    userId: ids.customer,
    paymentAttemptId: ids.attempt,
    razorpayOrderId: attempt.razorpayOrderId,
    razorpayPaymentId: "payment_provider_1",
    signature: signatureFor(attempt.razorpayOrderId, "payment_provider_1"),
    razorpaySecret: secret,
    PaymentModel: db.PaymentModel,
    OrderModel: db.OrderModel,
    PaymentTransactionModel: db.PaymentTransactionModel,
    razorpay: { fetchPayment: async () => { const error = new Error("timeout"); error.code = "RAZORPAY_API_TIMEOUT"; throw error; } },
  }), (error) => error.code === "RAZORPAY_STATUS_TIMEOUT" && error.statusCode === 503);
  assert.equal(db.paymentDocs.get(ids.attempt).status, "created");
  assert.equal(db.orderDoc.paymentStatus, "Pending");
  assert.equal(db.transactionDocs.size, 0);
});

test("failed payment is recorded but never settles the order", async () => {
  const attempt = paymentAttempt();
  const db = stores({ payments: [attempt] });
  await assert.rejects(verifyAndSettlePayment({
    userId: ids.customer, paymentAttemptId: ids.attempt, razorpayOrderId: attempt.razorpayOrderId,
    razorpayPaymentId: "payment_provider_1", signature: signatureFor(attempt.razorpayOrderId, "payment_provider_1"),
    razorpaySecret: secret, PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel,
    razorpay: { payments: { async fetch() { return providerPayment({ status: "failed", error: { code: "PAYMENT_DECLINED" } }); } } },
  }), (error) => error.code === "PAYMENT_FAILED" && error.statusCode === 402);
  assert.equal(db.paymentDocs.get(ids.attempt).status, "failed");
  assert.equal(db.orderDoc.paymentStatus, "Pending");
});

test("invalid signatures, incorrect IDs, and incorrect amounts are rejected before settlement", async () => {
  const attempt = paymentAttempt();
  const db = stores({ payments: [attempt] });
  let providerFetches = 0;
  const common = {
    userId: ids.customer, paymentAttemptId: ids.attempt, razorpayOrderId: attempt.razorpayOrderId,
    razorpayPaymentId: "payment_provider_1", signature: signatureFor(attempt.razorpayOrderId, "payment_provider_1"),
    razorpaySecret: secret, PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel,
    razorpay: { payments: { async fetch() { providerFetches += 1; return providerPayment({ amount: 12499 }); } } },
  };
  await assert.rejects(verifyAndSettlePayment({ ...common, signature: "f".repeat(64) }), (error) => error.code === "INVALID_SIGNATURE");
  await assert.rejects(verifyAndSettlePayment({ ...common, razorpayOrderId: "order_wrong" }), (error) => error.code === "RAZORPAY_ORDER_MISMATCH");
  await assert.rejects(verifyAndSettlePayment(common), (error) => error.code === "PAYMENT_MISMATCH");
  assert.equal(providerFetches, 1);
  assert.equal(db.orderDoc.paymentStatus, "Pending");
});

test("payment verification is scoped to the authenticated customer", async () => {
  const attempt = paymentAttempt();
  const db = stores({ payments: [attempt] });
  await assert.rejects(verifyAndSettlePayment({
    userId: "64a000000000000000000099", paymentAttemptId: ids.attempt,
    razorpayOrderId: attempt.razorpayOrderId, razorpayPaymentId: "payment_provider_1",
    signature: signatureFor(attempt.razorpayOrderId, "payment_provider_1"), razorpaySecret: secret,
    PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel, razorpay: { payments: { fetch: async () => providerPayment() } },
  }), (error) => error.code === "PAYMENT_NOT_FOUND" && error.statusCode === 404);
  assert.equal(db.orderDoc.paymentStatus, "Pending");
});

test("duplicate payment callbacks are idempotent and only fetch provider state once", async () => {
  const attempt = paymentAttempt();
  const db = stores({ payments: [attempt] });
  let providerFetches = 0;
  const input = {
    userId: ids.customer, paymentAttemptId: ids.attempt, razorpayOrderId: attempt.razorpayOrderId,
    razorpayPaymentId: "payment_provider_1", signature: signatureFor(attempt.razorpayOrderId, "payment_provider_1"),
    razorpaySecret: secret, PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel,
    razorpay: { payments: { async fetch() { providerFetches += 1; return providerPayment(); } } },
  };
  const first = await verifyAndSettlePayment(input);
  const second = await verifyAndSettlePayment(input);
  assert.equal(first.settled, true);
  assert.equal(second.alreadyProcessed, true);
  assert.equal(providerFetches, 1);
});

test("concurrent successful attempts can settle an order only once", async () => {
  const first = paymentAttempt();
  const second = paymentAttempt({ _id: ids.attempt2, razorpayOrderId: "order_provider_2", idempotencyKey: "retry-key-0002", attemptNumber: 2 });
  const db = stores({ payments: [first, second] });
  const [a, b] = await Promise.all([
    applyCapturedPayment({ paymentId: ids.attempt, providerPayment: providerPayment(), PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel }),
    applyCapturedPayment({ paymentId: ids.attempt2, providerPayment: providerPayment({ id: "payment_provider_2", order_id: "order_provider_2" }), PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel }),
  ]);
  assert.equal(db.orderDoc.paymentStatus, "Paid");
  assert.ok([String(ids.attempt), String(ids.attempt2)].includes(String(db.orderDoc.successfulPayment)));
  assert.equal([a, b].filter((entry) => entry.settled).length, 1);
  assert.equal([...db.paymentDocs.values()].filter((entry) => entry.status === "captured").length, 1);
  assert.equal([...db.paymentDocs.values()].filter((entry) => entry.status === "capture_unapplied").length, 1);
  const capturedTransactions = [...db.transactionDocs.values()];
  assert.equal(capturedTransactions.length, 2);
  const losingTransaction = capturedTransactions.find((entry) => entry.reconciliationStatus === "capture_unapplied");
  assert.ok(losingTransaction);
  assert.ok(losingTransaction.razorpayPaymentId);
  assert.equal(db.paymentDocs.get(String(losingTransaction.payment)).captureReviewRequired, true);
});

test("retry is rejected after settled status, successful reference, or successful payment history", async () => {
  for (const scenario of [
    { order: { paymentStatus: "Paid", successfulPayment: ids.attempt }, payment: paymentAttempt() },
    { order: { paymentStatus: "PartiallyRefunded", successfulPayment: ids.attempt }, payment: paymentAttempt({ status: "partially_refunded" }) },
    { order: { paymentStatus: "Pending", successfulPayment: null }, payment: paymentAttempt({ status: "captured" }) },
  ]) {
    const db = stores({ order: scenario.order, payments: [scenario.payment] });
    db.OrderModel.findOne = async () => ({ _id: ids.order, user: ids.customer, paymentMethod: "Online", paymentStatus: scenario.order.paymentStatus, successfulPayment: scenario.order.successfulPayment || null, paymentAmountPaise: 12500 });
    let providerCreates = 0;
    await assert.rejects(createPaymentRetry({
      orderId: ids.order, userId: ids.customer, idempotencyKey: "retry-key-0003",
      PaymentModel: db.PaymentModel, OrderModel: db.OrderModel,
      razorpay: { orders: { all: async () => ({ items: [] }), create: async () => { providerCreates += 1; } } },
    }), (error) => error.code === "ORDER_NOT_PAYABLE");
    assert.equal(providerCreates, 0);
  }
});

test("failed and authorized provider transactions are retained before a later successful transaction", async () => {
  const attempt = paymentAttempt();
  const db = stores({ payments: [attempt] });
  const responses = new Map([
    ["payment_failed_1", providerPayment({ id: "payment_failed_1", status: "failed", error: { code: "DECLINED", description: "Declined" } })],
    ["payment_auth_2", providerPayment({ id: "payment_auth_2", status: "authorized" })],
    ["payment_captured_3", providerPayment({ id: "payment_captured_3", status: "captured" })],
  ]);
  const invoke = (paymentId) => verifyAndSettlePayment({
    userId: ids.customer, paymentAttemptId: ids.attempt, razorpayOrderId: attempt.razorpayOrderId,
    razorpayPaymentId: paymentId, signature: signatureFor(attempt.razorpayOrderId, paymentId), razorpaySecret: secret,
    PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel,
    razorpay: { payments: { fetch: async (id) => responses.get(id) } },
  });
  await assert.rejects(invoke("payment_failed_1"), (error) => error.code === "PAYMENT_FAILED");
  await assert.rejects(invoke("payment_auth_2"), (error) => error.code === "PAYMENT_NOT_CAPTURED");
  assert.equal(db.paymentDocs.get(ids.attempt).status, "authorized");
  assert.equal(db.orderDoc.paymentStatus, "Pending", "authorization alone must not mark the order paid");
  const captured = await invoke("payment_captured_3");
  assert.equal(captured.settled, true);
  assert.equal(db.transactionDocs.size, 3);
  assert.equal([...db.transactionDocs.values()].map((entry) => entry.razorpayPaymentId).sort().join(","), "payment_auth_2,payment_captured_3,payment_failed_1");
  assert.equal(db.paymentDocs.get(ids.attempt).razorpayPaymentId, "payment_failed_1", "legacy summary ID is retained and never overwritten");
  assert.equal(db.paymentDocs.get(ids.attempt).status, "captured");
});

test("same checkout idempotency key reuses one local order and payment attempt", async () => {
  const db = stores();
  let providerCreates = 0;
  const razorpay = {
    orders: {
      async all() { return { items: [] }; },
      async create(data) { providerCreates += 1; return { id: "order_provider_1", ...data, status: "created" }; },
    },
  };
  const input = {
    userId: ids.customer, idempotencyKey: "checkout-key-0001", requestHash: "hash-1", razorpay,
    PaymentModel: db.PaymentModel, OrderModel: db.OrderModel,
    orderFields: { paymentMethod: "Online", paymentStatus: "Pending", paymentAmountPaise: 12500, totalAmount: 125 },
  };
  // This fixture provides ODM upsert behavior and returns the newly inserted document.
  const orderMap = new Map();
  const originalOrderUpsert = db.OrderModel.findOneAndUpdate.bind(db.OrderModel);
  db.OrderModel.findOneAndUpdate = async (filter, update, options) => {
    const key = `${filter.user}:${filter.checkoutIdempotencyKey}`;
    if (orderMap.has(key)) return orderMap.get(key);
    const doc = { _id: ids.order, ...update.$setOnInsert };
    orderMap.set(key, doc);
    return doc;
  };
  const originalOrderFind = db.OrderModel.findOne.bind(db.OrderModel);
  db.OrderModel.findOne = async (filter) => orderMap.get(`${filter.user}:${filter.checkoutIdempotencyKey}`) || originalOrderFind(filter);
  const first = await createOnlineCheckout(input);
  const second = await createOnlineCheckout(input);
  assert.equal(first.response.orderId, second.response.orderId);
  assert.equal(first.response.paymentAttemptId, second.response.paymentAttemptId);
  assert.equal(providerCreates, 1);
  assert.equal(orderMap.size, 1);
  assert.equal(db.paymentDocs.size, 1);
  assert.equal(typeof originalOrderUpsert, "function");
});

test("online checkout rejects missing or out of range idempotency keys before creating records", async () => {
  const db = stores();
  const razorpay = { orders: { create: async () => { throw new Error("must not call provider"); } } };
  const input = {
    userId: ids.customer, requestHash: "hash-1", razorpay,
    orderFields: { paymentMethod: "Online", paymentStatus: "Pending", paymentAmountPaise: 12500, totalAmount: 125 },
    PaymentModel: db.PaymentModel, OrderModel: db.OrderModel,
  };
  for (const idempotencyKey of [undefined, "short", "x".repeat(129)]) {
    await assert.rejects(
      createOnlineCheckout({ ...input, idempotencyKey }),
      (error) => error.code === "INVALID_IDEMPOTENCY_KEY" && error.statusCode === 400,
    );
  }
  assert.equal(db.paymentDocs.size, 0);
});

test("reusing an idempotency key for changed checkout contents conflicts", async () => {
  const db = stores();
  const orderMap = new Map();
  db.OrderModel.findOne = async (filter) => orderMap.get(`${filter.user}:${filter.checkoutIdempotencyKey}`) || null;
  db.OrderModel.findOneAndUpdate = async (filter, update) => {
    const key = `${filter.user}:${filter.checkoutIdempotencyKey}`;
    if (!orderMap.has(key)) orderMap.set(key, { _id: ids.order, ...update.$setOnInsert });
    return orderMap.get(key);
  };
  const razorpay = { orders: { all: async () => ({ items: [] }), create: async (data) => ({ id: "order_provider_1", ...data }) } };
  const base = { userId: ids.customer, idempotencyKey: "checkout-key-0001", orderFields: { paymentMethod: "Online", paymentStatus: "Pending", paymentAmountPaise: 12500, totalAmount: 125 }, razorpay, PaymentModel: db.PaymentModel, OrderModel: db.OrderModel };
  await createOnlineCheckout({ ...base, requestHash: "hash-1" });
  await assert.rejects(createOnlineCheckout({ ...base, requestHash: "hash-2" }), (error) => error.code === "IDEMPOTENCY_CONFLICT");
});

test("payment retry creates a new attempt under its own idempotency key", async () => {
  const first = paymentAttempt();
  const db = stores({ order: { paymentMethod: "Online", paymentAmountPaise: 12500, totalAmount: 125 }, payments: [first] });
  db.OrderModel.findOne = async (filter) => String(filter._id) === String(ids.order) && String(filter.user) === String(ids.customer)
    ? { _id: ids.order, user: ids.customer, paymentMethod: "Online", paymentStatus: "Pending", paymentAmountPaise: 12500, totalAmount: 125 }
    : null;
  let creates = 0;
  const result = await createPaymentRetry({
    orderId: ids.order, userId: ids.customer, idempotencyKey: "retry-key-0002",
    PaymentModel: db.PaymentModel, OrderModel: db.OrderModel,
    razorpay: { orders: { all: async () => ({ items: [] }), create: async (data) => { creates += 1; return { id: "order_provider_2", ...data }; } } },
  });
  assert.equal(result.payment.attemptNumber, 2);
  assert.equal(result.payment.status, "created");
  assert.equal(creates, 1);
});

test("COD order is created unpaid and online orders cannot use the COD placement schema", async () => {
  const db = stores();
  const orderMap = new Map();
  db.OrderModel.findOneAndUpdate = async (filter, update) => {
    const key = `${filter.user}:${filter.checkoutIdempotencyKey}`;
    if (!orderMap.has(key)) orderMap.set(key, { _id: ids.order, ...update.$setOnInsert });
    return orderMap.get(key);
  };
  db.OrderModel.findOne = async (filter) => orderMap.get(`${filter.user}:${filter.checkoutIdempotencyKey}`) || null;
  const input = { userId: ids.customer, idempotencyKey: "cod-key-0000001", requestHash: "cod-hash", orderFields: { paymentMethod: "COD", paymentStatus: "CollectionPending", paymentProvider: "cash_on_delivery", paymentAmountPaise: 12500, totalAmount: 125 } };
  const result = await createCODOrder({ ...input, OrderModel: db.OrderModel, PaymentModel: db.PaymentModel });
  assert.equal(result.order.paymentStatus, "CollectionPending");
  assert.equal(result.order.paymentMethod, "COD");
  assert.equal(result.order.paymentProvider, "cash_on_delivery");
  assert.equal(result.payment.status, "collection_pending");
  assert.equal(result.payment.provider, "cash_on_delivery");
  assert.equal(result.payment.razorpayOrderId, undefined);
  assert.equal(result.payment.razorpayPaymentId, undefined);
  const onlineRequest = { body: { items: [], selectedCity: "Delhi", paymentMethod: "Online", deliveryAddress: { text: "123 Example Road", city: "Delhi" } } };
  assert.equal(placeOrderSchema.safeParse(onlineRequest).success, false);
  const invalidMethodRequest = { body: { items: [], selectedCity: "Delhi", paymentMethod: "Cash", deliveryAddress: { text: "123 Example Road", city: "Delhi" } } };
  assert.equal(placeOrderSchema.safeParse(invalidMethodRequest).success, false);
  await assert.rejects(createCODOrder({ ...input, idempotencyKey: undefined, OrderModel: db.OrderModel, PaymentModel: db.PaymentModel }), (error) => error.code === "INVALID_IDEMPOTENCY_KEY");
});

test("multi-shop COD creates one pending collection record for the whole order", async () => {
  const db = stores();
  const orderMap = new Map();
  db.OrderModel.findOneAndUpdate = async (filter, update) => {
    const key = `${filter.user}:${filter.checkoutIdempotencyKey}`;
    if (!orderMap.has(key)) orderMap.set(key, { _id: ids.order, ...update.$setOnInsert });
    return orderMap.get(key);
  };
  const shopOrders = [
    { shop: "64d000000000000000000001", owner: "64a000000000000000000002", subTotal: 125, shopOrderItems: [] },
    { shop: "64d000000000000000000002", owner: "64a000000000000000000003", subTotal: 175, shopOrderItems: [] },
  ];
  const result = await createCODOrder({
    userId: ids.customer, idempotencyKey: "cod-multishop-001", requestHash: "multi-hash",
    orderFields: { paymentMethod: "COD", paymentStatus: "CollectionPending", paymentProvider: "cash_on_delivery", paymentAmountPaise: 34000, totalAmount: 340, shopOrders },
    OrderModel: db.OrderModel, PaymentModel: db.PaymentModel,
  });
  assert.equal(result.order.shopOrders.length, 2);
  assert.equal(result.order.paymentStatus, "CollectionPending");
  assert.equal(result.payment.order, ids.order);
  assert.equal(result.payment.amountPaise, 34000);
  assert.equal(db.paymentDocs.size, 1);
});

test("multi-shop COD allocates checkout fees per suborder across separate riders", async () => {
  const rider = "64a000000000000000000002";
  const secondRider = "64a000000000000000000003";
  const firstSubOrder = "64d000000000000000000001";
  const secondSubOrder = "64d000000000000000000002";
  const thirdSubOrder = "64d000000000000000000003";
  const order = {
    _id: ids.order, paymentMethod: "COD", paymentStatus: "CollectionPending", successfulPayment: null,
    shopOrders: [
      { _id: firstSubOrder, subTotal: 33.33, deliveryBoy: rider, status: "Delivered" },
      { _id: secondSubOrder, subTotal: 33.33, deliveryBoy: secondRider, status: "Delivered" },
      { _id: thirdSubOrder, subTotal: 33.33, deliveryBoy: secondRider, status: "Delivered" },
    ],
  };
  const payment = { _id: ids.attempt, order: ids.order, provider: "cash_on_delivery", status: "collection_pending", amountPaise: 21999, collections: [] };
  const pricing = calculateOrderPricing([
    { product: "item-1", shop: "shop-1", quantity: 1 },
    { product: "item-2", shop: "shop-2", quantity: 1 },
    { product: "item-3", shop: "shop-3", quantity: 1 },
  ], new Map([["item-1", { price: 33.33 }], ["item-2", { price: 33.33 }], ["item-3", { price: 33.33 }]]));
  assert.deepEqual(pricing, { subtotal: 99.99, deliveryFee: 120, total: 219.99, shopCount: 3 });
  const matchesSubOrder = (filter) => order.shopOrders.some((entry) => String(entry._id) === String(filter.shopOrders.$elemMatch._id)
    && String(entry.deliveryBoy) === String(filter.shopOrders.$elemMatch.deliveryBoy)
    && filter.shopOrders.$elemMatch.status.$in.includes(entry.status));
  const OrderModel = {
    findOne: (filter) => ({ lean: async () => String(filter._id) === String(order._id) && matchesSubOrder(filter) ? order : null }),
    findOneAndUpdate: async (filter, update) => {
      if (order.paymentStatus !== filter.paymentStatus || String(order.successfulPayment) !== String(filter.successfulPayment)) return null;
      Object.assign(order, update.$set);
      return order;
    },
    findById: () => ({ select() { return this; }, lean: async () => order }),
  };
  const PaymentModel = {
    findOne: async () => payment,
    updateOne: async (filter, update) => {
      if (payment.status !== filter.status) return { modifiedCount: 0 };
      if (filter["collections.subOrderId"]) {
        const subOrderId = filter["collections.subOrderId"].$ne;
        if (payment.collections.some((entry) => String(entry.subOrderId) === String(subOrderId))) return { modifiedCount: 0 };
        payment.collections.push(update.$push.collections);
      } else Object.assign(payment, update.$set);
      return { modifiedCount: 1 };
    },
    findById: () => ({ lean: async () => payment }),
  };
  await assert.rejects(confirmCODCollection({ orderId: ids.order, subOrderId: firstSubOrder, riderId: ids.customer, OrderModel, PaymentModel }), (error) => error.code === "COD_ORDER_NOT_FOUND");
  const first = await confirmCODCollection({ orderId: ids.order, subOrderId: firstSubOrder, riderId: rider, OrderModel, PaymentModel });
  await confirmCODCollection({ orderId: ids.order, subOrderId: firstSubOrder, riderId: rider, OrderModel, PaymentModel });
  assert.equal(payment.collections.length, 1);
  assert.equal(first.collectedAmountPaise, 7333);
  const second = await confirmCODCollection({ orderId: ids.order, subOrderId: secondSubOrder, riderId: secondRider, OrderModel, PaymentModel });
  assert.equal(second.collectedAmountPaise, 14666);
  const third = await confirmCODCollection({ orderId: ids.order, subOrderId: thirdSubOrder, riderId: secondRider, OrderModel, PaymentModel });
  assert.equal(third.paymentStatus, "Collected");
  assert.equal(order.paymentStatus, "Collected");
  assert.equal(payment.collections.reduce((sum, entry) => sum + entry.amountPaise, 0), 21999);
  assert.deepEqual(payment.collections.map((entry) => entry.rider), [rider, secondRider, secondRider]);
});

test("webhook verifies raw bytes and processes each provider event only once", async () => {
  const attempt = paymentAttempt();
  const db = stores({ payments: [attempt] });
  const events = new Map();
  const EventModel = {
    async findOne(filter) { return events.get(filter.eventId) || null; },
    async create(data) {
      if (events.has(data.eventId)) { const error = new Error("duplicate"); error.code = 11000; throw error; }
      const doc = { _id: data.eventId, ...data };
      events.set(data.eventId, doc);
      return doc;
    },
    async findOneAndUpdate(filter, update) {
      const doc = events.get(filter._id);
      if (!doc || doc.status !== "failed") return null;
      Object.assign(doc, update.$set);
      return doc;
    },
    async updateOne(filter, update) {
      const doc = events.get(filter._id);
      if (!doc || doc.processingLeaseId !== filter.processingLeaseId) return { modifiedCount: 0 };
      Object.assign(doc, update.$set);
      return { modifiedCount: 1 };
    },
  };
  let providerFetches = 0;
  const body = Buffer.from(JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "payment_provider_1", order_id: "order_provider_1" } } } }));
  const signature = crypto.createHmac("sha256", secret).update(body).digest("hex");
  const input = {
    rawBody: body, signature, eventId: "evt_0001", webhookSecret: secret,
    EventModel, PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel,
    razorpay: { payments: { async fetch() { providerFetches += 1; return providerPayment(); } } },
  };
  const first = await processRazorpayWebhook(input);
  const duplicate = await processRazorpayWebhook(input);
  assert.equal(first.processed, true);
  assert.equal(duplicate.duplicate, true);
  assert.equal(providerFetches, 1);
  assert.equal(db.orderDoc.paymentStatus, "Paid");
});

test("webhook signature failures are rejected before event storage or provider calls", async () => {
  const db = stores({ payments: [paymentAttempt()] });
  let eventsCreated = 0;
  const EventModel = { findOne: async () => null, create: async () => { eventsCreated += 1; } };
  await assert.rejects(processRazorpayWebhook({
    rawBody: Buffer.from("{}"), signature: "0".repeat(64), eventId: "evt_invalid", webhookSecret: secret,
    PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel, EventModel, razorpay: {},
  }), (error) => error.code === "INVALID_WEBHOOK_SIGNATURE");
  assert.equal(eventsCreated, 0);
});

test("refund webhook locates and reconciles a captured transaction that lost settlement", async () => {
  const first = paymentAttempt();
  const second = paymentAttempt({ _id: ids.attempt2, razorpayOrderId: "order_provider_2", idempotencyKey: "retry-key-0002", attemptNumber: 2 });
  const db = stores({ payments: [first, second] });
  await applyCapturedPayment({ paymentId: ids.attempt, providerPayment: providerPayment(), PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel });
  const losing = await applyCapturedPayment({
    paymentId: ids.attempt2,
    providerPayment: providerPayment({ id: "payment_provider_2", order_id: "order_provider_2" }),
    PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel,
  });
  assert.equal(losing.settled, false);
  assert.equal(losing.transaction.reconciliationStatus, "capture_unapplied");
  assert.equal(db.paymentDocs.get(ids.attempt2).razorpayPaymentId, "payment_provider_2");

  const events = new Map();
  const EventModel = {
    async findOne(filter) { return events.get(filter.eventId) || null; },
    async create(data) { const doc = { _id: data.eventId, ...data }; events.set(data.eventId, doc); return doc; },
    async findOneAndUpdate() { return null; },
    async updateOne(filter, update) { const doc = events.get(filter._id); Object.assign(doc, update.$set); return { modifiedCount: 1 }; },
  };
  const body = Buffer.from(JSON.stringify({
    event: "refund.processed",
    payload: { refund: { entity: { id: "rfnd_losing", payment_id: "payment_provider_2", amount: 12500, status: "processed" } } },
  }));
  const signature = crypto.createHmac("sha256", secret).update(body).digest("hex");
  const result = await processRazorpayWebhook({
    rawBody: body, signature, eventId: "evt_refund_losing", webhookSecret: secret,
    PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel, EventModel,
    razorpay: {
      payments: { fetch: async () => providerPayment({ id: "payment_provider_2", order_id: "order_provider_2" }) },
      refunds: { fetch: async () => ({ id: "rfnd_losing", payment_id: "payment_provider_2", amount: 12500, status: "processed" }) },
    },
  });
  const reconciled = await db.PaymentTransactionModel.findOne({ provider: "razorpay", razorpayPaymentId: "payment_provider_2" });
  assert.equal(result.processed, true);
  assert.equal(reconciled.reconciliationStatus, "refunded");
  assert.equal(reconciled.refunds[0].providerRefundId, "rfnd_losing");
  assert.equal(db.paymentDocs.get(ids.attempt2).captureReviewRequired, false);
  assert.equal(db.orderDoc.successfulPayment, ids.attempt);
  assert.equal(db.orderDoc.paymentStatus, "Paid");

  const duplicateRefundBody = Buffer.from(JSON.stringify({
    event: "refund.processed",
    payload: { refund: { entity: { id: "rfnd_losing", payment_id: "payment_provider_2", amount: 12500, status: "processed" } } },
  }));
  await processRazorpayWebhook({
    rawBody: duplicateRefundBody,
    signature: crypto.createHmac("sha256", secret).update(duplicateRefundBody).digest("hex"),
    eventId: "evt_refund_losing_duplicate",
    webhookSecret: secret,
    PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel, EventModel,
    razorpay: {
      payments: { fetch: async () => providerPayment({ id: "payment_provider_2", order_id: "order_provider_2" }) },
      refunds: { fetch: async () => ({ id: "rfnd_losing", payment_id: "payment_provider_2", amount: 12500, status: "processed" }) },
    },
  });
  assert.equal(reconciled.refunds.length, 1);
  assert.equal(reconciled.refundedAmountPaise, 12500);
});

test("OpenAPI documents checkout, verification, retry, webhook signatures, and COD collection", () => {
  const paths = openApiSpec.paths;
  assert.ok(paths["/api/payment/checkout"].post);
  assert.ok(paths["/api/payment/verify"].post.security);
  assert.ok(paths["/api/payment/retry"].post.security);
  assert.ok(paths["/api/payment/cod/collect"].post.security);
  assert.deepEqual(paths["/api/payment/webhook"].post.parameters.map((entry) => entry.name), ["X-Razorpay-Signature", "X-Razorpay-Event-Id"]);
  assert.equal(openApiSpec.components.schemas.PaymentStatus.enum.includes("capture_unapplied"), true);
  assert.equal(openApiSpec.components.schemas.OrderPaymentStatus.enum.includes("PartiallyRefunded"), true);
  assert.equal(paths["/api/payment/verify"].post.responses[200].content["application/json"].schema.$ref, "#/components/schemas/PaymentVerificationResponse");
});

test("payment transaction schema preserves provider IDs and enforces provider transaction uniqueness", () => {
  const uniqueIndex = PaymentTransaction.schema.indexes().find(([keys, options]) => keys.provider === 1 && keys.razorpayPaymentId === 1 && options.unique);
  assert.ok(uniqueIndex);
  assert.equal(PaymentTransaction.schema.path("razorpayPaymentId").isRequired, true);
  assert.equal(PaymentTransaction.schema.path("refunds").instance, "Array");
  assert.equal(PaymentTransaction.schema.path("reconciliationStatus").enumValues.includes("capture_unapplied"), true);
  assert.ok(PaymentTransaction.schema.indexes().some(([keys, options]) => keys["refunds.providerRefundId"] === 1 && options.unique));
});

test("concurrent duplicate refund callbacks and partial then full refunds reconcile from history", async () => {
  const attempt = paymentAttempt({ status: "captured" });
  const txn = { _id: "64e000000000000000000001", payment: ids.attempt, order: ids.order, customer: ids.customer, provider: "razorpay", razorpayOrderId: attempt.razorpayOrderId, razorpayPaymentId: "payment_provider_1", amountPaise: 12500, currency: "INR", providerStatus: "captured", reconciliationStatus: "settled", refunds: [], refundedAmountPaise: 0 };
  attempt.settledTransaction = txn._id;
  const db = stores({ payments: [attempt], transactions: [txn], order: { successfulPayment: ids.attempt, successfulPaymentTransaction: txn._id } });
  const refundPartial = { id: "rfnd_partial", payment_id: txn.razorpayPaymentId, amount: 5000, status: "processed" };
  await Promise.all([refundPartial, refundPartial].map((refund) => recordRefund({ payment: attempt, transaction: txn, refund, PaymentModel: db.PaymentModel, PaymentTransactionModel: db.PaymentTransactionModel, OrderModel: db.OrderModel })));
  const storedTxn = db.transactionDocs.get(txn._id);
  assert.equal(storedTxn.refunds.length, 1);
  assert.equal(storedTxn.refundedAmountPaise, 5000);
  assert.equal(db.orderDoc.paymentStatus, "PartiallyRefunded");
  await recordRefund({ payment: attempt, transaction: txn, refund: { id: "rfnd_final", payment_id: txn.razorpayPaymentId, amount: 7500, status: "processed" }, PaymentModel: db.PaymentModel, PaymentTransactionModel: db.PaymentTransactionModel, OrderModel: db.OrderModel });
  assert.equal(storedTxn.refundedAmountPaise, 12500);
  assert.equal(storedTxn.reconciliationStatus, "refunded");
  assert.equal(db.paymentDocs.get(ids.attempt).refundedAmountPaise, 12500);
  assert.equal(db.paymentDocs.get(ids.attempt).status, "refunded");
  assert.equal(db.orderDoc.paymentStatus, "Refunded");
});

test("refund history repairs Order summary after a persistence-before-order failure", async () => {
  const attempt = paymentAttempt({ status: "captured" });
  const txn = { _id: "64e000000000000000000002", payment: ids.attempt, order: ids.order, customer: ids.customer, provider: "razorpay", razorpayOrderId: attempt.razorpayOrderId, razorpayPaymentId: "payment_provider_1", amountPaise: 12500, currency: "INR", providerStatus: "captured", reconciliationStatus: "settled", refunds: [], refundedAmountPaise: 0 };
  attempt.settledTransaction = txn._id;
  const db = stores({ payments: [attempt], transactions: [txn], order: { successfulPayment: ids.attempt, successfulPaymentTransaction: txn._id } });
  const updateOrder = db.OrderModel.updateOne;
  let failOnce = true;
  db.OrderModel.updateOne = async (...args) => {
    if (failOnce) { failOnce = false; throw new Error("simulated order write failure"); }
    return updateOrder(...args);
  };
  const input = { payment: attempt, transaction: txn, refund: { id: "rfnd_recover", payment_id: txn.razorpayPaymentId, amount: 4000, status: "processed" }, PaymentModel: db.PaymentModel, PaymentTransactionModel: db.PaymentTransactionModel, OrderModel: db.OrderModel };
  await assert.rejects(recordRefund(input), /simulated order write failure/);
  assert.equal(db.transactionDocs.get(txn._id).refunds.length, 1);
  assert.equal(db.paymentDocs.get(ids.attempt).status, "partially_refunded");
  await recordRefund(input);
  assert.equal(db.transactionDocs.get(txn._id).refunds.length, 1);
  assert.equal(db.orderDoc.paymentStatus, "PartiallyRefunded");
});

test("an unapplied capture can be fully refunded without changing the settled Order", async () => {
  const attempt = paymentAttempt({ status: "capture_unapplied", captureReviewRequired: true });
  const txn = { _id: "64e000000000000000000003", payment: ids.attempt, order: ids.order, customer: ids.customer, provider: "razorpay", razorpayOrderId: attempt.razorpayOrderId, razorpayPaymentId: "payment_provider_1", amountPaise: 12500, currency: "INR", providerStatus: "captured", reconciliationStatus: "capture_unapplied", refunds: [], refundedAmountPaise: 0 };
  const db = stores({ payments: [attempt], transactions: [txn], order: { successfulPayment: ids.attempt2, successfulPaymentTransaction: "64e000000000000000000004", paymentStatus: "Paid" } });
  await recordRefund({ payment: attempt, transaction: txn, refund: { id: "rfnd_unapplied", payment_id: txn.razorpayPaymentId, amount: 12500, status: "processed" }, PaymentModel: db.PaymentModel, PaymentTransactionModel: db.PaymentTransactionModel, OrderModel: db.OrderModel });
  assert.equal(db.transactionDocs.get(txn._id).reconciliationStatus, "refunded");
  assert.equal(db.paymentDocs.get(ids.attempt).captureReviewRequired, false);
  assert.equal(db.orderDoc.paymentStatus, "Paid");
});

test("customer verification emits one paid shop notification and duplicate settlement does not re-emit", async () => {
  const attempt = paymentAttempt();
  const db = stores({ payments: [attempt], order: { paymentMethod: "Online", user: ids.customer, shopOrders: [{ _id: "64b000000000000000000011", owner: "64a000000000000000000011", subTotal: 125, shopOrderItems: [] }] } });
  const notices = shopNotificationStore();
  const socket = socketRecorder();
  const args = {
    userId: ids.customer,
    paymentAttemptId: ids.attempt,
    razorpayOrderId: attempt.razorpayOrderId,
    razorpayPaymentId: "payment_provider_1",
    signature: signatureFor(attempt.razorpayOrderId, "payment_provider_1"),
    razorpaySecret: secret,
    razorpay: { payments: { fetch: async () => providerPayment() } },
    PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel,
    NotificationModel: notices.NotificationModel, io: socket.io,
  };
  const result = await verifyAndSettlePayment(args);
  assert.equal(result.settled, true);
  assert.equal(db.orderDoc.paymentStatus, "Paid");
  assert.equal(db.orderDoc.shopNotificationsStatus, "sent");
  assert.equal(socket.emitted.length, 1);
  assert.equal(socket.emitted[0].event, "newOrderReceived");
  assert.equal(socket.emitted[0].payload.paymentStatus, "Paid");
  assert.equal(socket.emitted[0].payload.paymentMethod, "Online Payment");

  await applyCapturedPayment({ paymentId: ids.attempt, providerPayment: providerPayment(), PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel, NotificationModel: notices.NotificationModel, io: socket.io });
  assert.equal(socket.emitted.length, 1);
});

test("Razorpay webhook settlement emits the same paid shop notification", async () => {
  const attempt = paymentAttempt();
  const db = stores({ payments: [attempt], order: { paymentMethod: "Online", user: ids.customer, shopOrders: [{ _id: "64b000000000000000000012", owner: "64a000000000000000000012", subTotal: 125, shopOrderItems: [] }] } });
  const notices = shopNotificationStore();
  const socket = socketRecorder();
  const events = new Map();
  const EventModel = {
    async findOne(filter) { return events.get(filter.eventId) || null; },
    async create(data) { const row = { _id: data.eventId, ...data }; events.set(data.eventId, row); return row; },
    async findOneAndUpdate() { return null; },
    async updateOne(filter, update) { const row = events.get(filter._id); Object.assign(row, update.$set); return { matchedCount: 1, modifiedCount: 1 }; },
  };
  const rawBody = Buffer.from(JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "payment_provider_1", order_id: attempt.razorpayOrderId } } } }));
  const result = await processRazorpayWebhook({
    rawBody, signature: crypto.createHmac("sha256", secret).update(rawBody).digest("hex"), eventId: "evt_notify_paid", webhookSecret: secret,
    razorpay: { payments: { fetch: async () => providerPayment() } },
    PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel,
    NotificationModel: notices.NotificationModel, EventModel, io: socket.io,
  });
  assert.equal(result.processed, true);
  assert.equal(db.orderDoc.paymentStatus, "Paid");
  assert.equal(socket.emitted.length, 1);
  assert.equal(socket.emitted[0].event, "newOrderReceived");
  await processRazorpayWebhook({
    rawBody, signature: crypto.createHmac("sha256", secret).update(rawBody).digest("hex"), eventId: "evt_notify_paid", webhookSecret: secret,
    razorpay: { payments: { fetch: async () => providerPayment() } },
    PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel,
    NotificationModel: notices.NotificationModel, EventModel, io: socket.io,
  });
  assert.equal(socket.emitted.length, 1);
});

test("Socket.IO notification failure does not roll back captured payment settlement", async () => {
  const attempt = paymentAttempt();
  const db = stores({ payments: [attempt], order: { paymentMethod: "Online", user: ids.customer, shopOrders: [{ _id: "64b000000000000000000013", owner: "64a000000000000000000013", subTotal: 125, shopOrderItems: [] }] } });
  const notices = shopNotificationStore();
  const socket = socketRecorder({ fail: true });
  const result = await applyCapturedPayment({ paymentId: ids.attempt, providerPayment: providerPayment(), PaymentModel: db.PaymentModel, OrderModel: db.OrderModel, PaymentTransactionModel: db.PaymentTransactionModel, NotificationModel: notices.NotificationModel, io: socket.io });
  assert.equal(result.settled, true);
  assert.equal(db.orderDoc.paymentStatus, "Paid");
  assert.equal(db.orderDoc.shopNotificationsStatus, "pending");
  assert.equal(notices.rows[0].status, "failed");
});

test("checkout remains serialized beyond the former lease and recovers an ambiguous Razorpay create by receipt", async () => {
  const db = stores();
  let providerOrder;
  let createCount = 0;
  let signalCreate;
  const createStarted = new Promise((resolve) => { signalCreate = resolve; });
  let completeCreate;
  const razorpay = { orders: {
    async all() { return { items: providerOrder ? [providerOrder] : [] }; },
    async create(input) { createCount += 1; signalCreate(); return new Promise((resolve) => { completeCreate = () => { providerOrder = { id: "order_provider_serialized", ...input, status: "created" }; resolve(providerOrder); }; }); },
  } };
  const args = { userId: ids.customer, idempotencyKey: "checkout-serial-key", requestHash: "request-hash", orderFields: { paymentMethod: "Online", paymentStatus: "Pending", paymentAmountPaise: 12500, paymentCurrency: "INR", totalAmount: 125 }, razorpay, PaymentModel: db.PaymentModel, OrderModel: db.OrderModel };
  const firstPromise = createOnlineCheckout(args);
  await createStarted;
  const payment = db.paymentDocs.get(ids.attempt2);
  payment.creationLeaseExpiresAt = new Date(0);
  const concurrent = await createOnlineCheckout(args);
  assert.equal(concurrent.pending, true);
  assert.equal(createCount, 1);
  completeCreate();
  const first = await firstPromise;
  assert.equal(first.pending, true);
  assert.equal(createCount, 1);
  payment.creationLeaseExpiresAt = new Date(0);
  payment.orderCreateStartedAt = new Date(Date.now() - 120_001);
  const recovered = await createOnlineCheckout(args);
  assert.equal(recovered.pending, false);
  assert.equal(recovered.payment.razorpayOrderId, "order_provider_serialized");
  assert.equal(createCount, 1);
});
