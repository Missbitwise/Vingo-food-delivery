import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { checkoutRateLimit } from "../middleware/paymentRateLimit.js";
import { reconcileWebhookBatch } from "../services/paymentReconciliation.worker.js";
import PaymentWebhookEvent from "../models/paymentWebhookEvent.model.js";

const ledgerStore = (rows) => {
  let completed = 0;
  const EventModel = {
    async findOneAndUpdate(_filter, update) {
      const now = Date.now();
      const doc = rows.find((entry) => (entry.status === "failed" && (!entry.nextAttemptAt || entry.nextAttemptAt.getTime() <= now))
        || (entry.status === "processing" && entry.processingLeaseExpiresAt?.getTime() <= now));
      if (!doc) return null;
      Object.assign(doc, update.$set);
      doc.attempts += update.$inc?.attempts || 0;
      return doc;
    },
    async updateOne(filter, update) {
      const doc = rows.find((entry) => entry._id === filter._id && entry.status === filter.status && entry.processingLeaseId === filter.processingLeaseId);
      if (!doc) return { matchedCount: 0, modifiedCount: 0 };
      Object.assign(doc, update.$set);
      if (doc.status === "processed") completed += 1;
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
  return { EventModel, rows, get completed() { return completed; } };
};

test("expired webhook processing lease is claimed and recovered", async () => {
  const store = ledgerStore([{ _id: "expired", provider: "razorpay", eventId: "evt-expired", eventType: "future.event", eventData: { event: "future.event", payload: {} }, status: "processing", attempts: 1, processingLeaseId: "dead-worker", processingLeaseExpiresAt: new Date(0) }]);
  const recovered = await reconcileWebhookBatch({ EventModel: store.EventModel, razorpay: {} });
  assert.equal(recovered, 1);
  assert.equal(store.rows[0].status, "processed");
  assert.equal(store.rows[0].attempts, 2);
});

test("failed webhook events retry and become permanent failures after the bounded attempt count", async () => {
  const now = new Date();
  const event = { _id: "failed", provider: "razorpay", eventId: "evt-failed", eventType: "payment.captured", eventData: { event: "payment.captured", payload: { payment: { entity: { id: "pay_missing", order_id: "order_missing" } } } }, status: "failed", attempts: 7, nextAttemptAt: new Date(now.getTime() - 1) };
  const store = ledgerStore([event]);
  await reconcileWebhookBatch({ EventModel: store.EventModel, razorpay: { payments: { fetch: async () => ({}) } }, PaymentModel: { findOne: async () => null }, now });
  assert.equal(event.status, "permanent_failure");
  assert.equal(event.attempts, 8);
  assert.equal(event.failureCode, "PAYMENT_ATTEMPT_PENDING");
  assert.equal(event.nextAttemptAt, undefined);
});

test("concurrent webhook workers cannot claim one event twice", async () => {
  const store = ledgerStore([{ _id: "one", provider: "razorpay", eventId: "evt-one", eventType: "future.event", eventData: { event: "future.event", payload: {} }, status: "processing", attempts: 1, processingLeaseId: "expired", processingLeaseExpiresAt: new Date(0) }]);
  const results = await Promise.all([
    reconcileWebhookBatch({ EventModel: store.EventModel, razorpay: {} }),
    reconcileWebhookBatch({ EventModel: store.EventModel, razorpay: {} }),
  ]);
  assert.equal(results.reduce((sum, count) => sum + count, 0), 1);
  assert.equal(store.completed, 1);
  assert.equal(store.rows[0].attempts, 2);
});

test("payment endpoint rate limit is scoped to verified customer plus IP", async (t) => {
  const app = express();
  app.use((req, _res, next) => { req.user = { _id: req.get("x-test-customer") }; next(); });
  app.post("/checkout", checkoutRateLimit, (_req, res) => res.status(201).json({ success: true }));
  const server = app.listen(0);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${server.address().port}/checkout`;
  for (let i = 0; i < 8; i += 1) {
    const response = await fetch(url, { method: "POST", headers: { "x-test-customer": "customer-a" } });
    assert.equal(response.status, 201);
  }
  const limited = await fetch(url, { method: "POST", headers: { "x-test-customer": "customer-a" } });
  assert.equal(limited.status, 429);
  const otherCustomer = await fetch(url, { method: "POST", headers: { "x-test-customer": "customer-b" } });
  assert.equal(otherCustomer.status, 201);
});

test("webhook ledger indexes support unique provider event IDs and retry leasing", () => {
  const indexes = PaymentWebhookEvent.schema.indexes();
  assert.ok(indexes.some(([keys, options]) => keys.provider === 1 && keys.eventId === 1 && options.unique));
  assert.ok(indexes.some(([keys]) => keys.status === 1 && keys.nextAttemptAt === 1 && keys.processingLeaseExpiresAt === 1));
  assert.equal(PaymentWebhookEvent.schema.path("eventData").isRequired, true);
  assert.ok(PaymentWebhookEvent.schema.path("status").enumValues.includes("permanent_failure"));
});
