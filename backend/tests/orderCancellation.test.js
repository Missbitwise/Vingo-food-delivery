import test from "node:test";
import assert from "node:assert/strict";
import Order from "../models/order.model.js";
import DeliveryAssignment from "../models/deliveryAssignment.model.js";
import PaymentTransaction from "../models/paymentTransaction.model.js";
import mongoose from "mongoose";
import { canCustomerCancelSubOrder, canOwnerRejectSubOrder, cancellationAmountsPaise, cancelShopSubOrder, OrderCancellationError } from "../services/orderCancellation.service.js";
import { canAdvanceShopOrder } from "../utils/accessControl.js";
import { createRazorpayRefund } from "../config/razorpay.js";
import { processCancellationRefundBatch, recoverExpiredCancellationRefundLeases } from "../services/cancellationRefund.worker.js";
import { openApiSpec } from "../config/swagger.js";

const order = (subTotal, otherSubtotal = 0) => ({ shopOrders: [{ subTotal }, ...(otherSubtotal ? [{ subTotal: otherSubtotal }] : [])] });
const subOrder = (status, subTotal) => ({ status, subTotal });

test("pending cancellation refunds the affected suborder eligible paid amount only", () => {
  const result = cancellationAmountsPaise({ order: order(100, 100), subOrder: subOrder("Pending", 100), action: "customer" });
  assert.deepEqual(result, {
    originalAmountPaise: 14000,
    foodSubtotalPaise: 10000,
    allocatedDeliveryFeePaise: 4000,
    cancellationChargePaise: 0,
    refundAmountPaise: 14000,
  });
});

for (const status of ["Accepted", "Preparing", "Ready for pickup"]) {
  test(`${status} cancellation charges 50% of this shop's food subtotal`, () => {
    const result = cancellationAmountsPaise({ order: order(100, 100), subOrder: subOrder(status, 100), action: "customer" });
    assert.equal(result.cancellationChargePaise, 5000);
    assert.equal(result.refundAmountPaise, 9000);
    assert.equal(result.originalAmountPaise, 14000);
  });
}

test("shop rejection does not apply customer cancellation charge", () => {
  const result = cancellationAmountsPaise({ order: order(100), subOrder: subOrder("Pending", 100), action: "owner" });
  assert.equal(result.cancellationChargePaise, 0);
  assert.equal(result.refundAmountPaise, 14000);
});

test("existing delivery fee threshold is applied to the full multi-shop food subtotal", () => {
  const result = cancellationAmountsPaise({ order: order(300, 250), subOrder: subOrder("Preparing", 300), action: "customer" });
  assert.equal(result.allocatedDeliveryFeePaise, 0);
  assert.equal(result.refundAmountPaise, 15000);
});

test("shop workflow only advances through explicit accept, prepare, ready, dispatch stages", () => {
  assert.equal(canAdvanceShopOrder("Pending", "Accepted"), true);
  assert.equal(canAdvanceShopOrder("Accepted", "Preparing"), true);
  assert.equal(canAdvanceShopOrder("Preparing", "Ready for pickup"), true);
  assert.equal(canAdvanceShopOrder("Ready for pickup", "Out for Delivery"), true);
  assert.equal(canAdvanceShopOrder("Accepted", "Cancelled"), false);
  assert.equal(canAdvanceShopOrder("Preparing", "Rejected"), false);
  assert.equal(canAdvanceShopOrder("Pending", "Preparing"), true, "legacy pending-to-preparing behavior remains supported");
});

test("customer cancellation follows status rules and permits only unaccepted broadcast offers", () => {
  for (const status of ["Pending", "Accepted", "Preparing", "Ready for pickup"]) assert.equal(canCustomerCancelSubOrder(status), true);
  for (const status of ["Driver Assigned", "Delivered", "Cancelled", "Rejected"]) assert.equal(canCustomerCancelSubOrder(status), false);
  assert.equal(canCustomerCancelSubOrder("Out for Delivery", { status: "broadcasted", broadcastStatus: "sent", broadcasted: ["rider"], assignedTo: null }), true);
  assert.equal(canCustomerCancelSubOrder("Out for Delivery", { status: "broadcasted", broadcastStatus: "pending", broadcasted: [], assignedTo: null }), false);
  assert.equal(canCustomerCancelSubOrder("Out for Delivery", { status: "assigned", assignedTo: "rider" }), false);
  assert.equal(canCustomerCancelSubOrder("Out for Delivery", null), false);
});

test("shop rejection is one decision available only while Pending", () => {
  assert.equal(canOwnerRejectSubOrder("Pending"), true);
  for (const status of ["Accepted", "Preparing", "Ready for pickup", "Driver Assigned", "Out for Delivery", "Delivered", "Cancelled"]) {
    assert.equal(canOwnerRejectSubOrder(status), false);
  }
});

test("Mongoose schemas persist cancellation, invalidated offers, and durable idempotent refund intents", () => {
  const orderSubSchema = Order.schema.path("shopOrders").schema;
  assert.ok(orderSubSchema.path("cancellation"));
  assert.ok(orderSubSchema.path("status").enumValues.includes("Rejected"));
  assert.ok(orderSubSchema.path("status").enumValues.includes("Cancelled"));
  assert.ok(DeliveryAssignment.schema.path("status").enumValues.includes("cancelled"));
  assert.ok(PaymentTransaction.schema.path("refunds").schema.path("idempotencyKey"));
  assert.ok(PaymentTransaction.schema.indexes().some(([fields, options]) => fields["refunds.idempotencyKey"] && options.unique));
});

test("OpenAPI documents customer cancellation, owner rejection, roles, and refund behavior", () => {
  const cancel = openApiSpec.paths["/api/orders/cancel-suborder"].post;
  const reject = openApiSpec.paths["/api/orders/reject-suborder"].post;
  assert.ok(cancel.security);
  assert.ok(reject.security);
  assert.match(cancel.description, /50%/);
  assert.match(cancel.description, /COD/);
  assert.match(reject.description, /Pending/);
  assert.match(reject.description, /fulfill/);
});

const ids = { order: "64b000000000000000000001", customer: "64a000000000000000000001", owner: "64a000000000000000000002", sub: "64b000000000000000000002", other: "64b000000000000000000003", assignment: "64d000000000000000000001", shop: "64c000000000000000000001" };
const attachSubOrderLookup = (entries) => { entries.id = (wanted) => entries.find((entry) => String(entry._id) === String(wanted)); return entries; };
const cancellationHarness = (t, { status = "Pending", assignment = null, owner = ids.owner, extra = false, paymentMethod = "COD" } = {}) => {
  const entries = attachSubOrderLookup([
    { _id: ids.sub, owner, shop: ids.shop, status, subTotal: 100, deliveryBoy: null },
    ...(extra ? [{ _id: ids.other, owner: "64a000000000000000000009", shop: "64c000000000000000000009", status: "Preparing", subTotal: 50, deliveryBoy: null }] : []),
  ]);
  const totalSubtotal = entries.reduce((sum, entry) => sum + entry.subTotal, 0);
  const amountPaise = totalSubtotal * 100 + (totalSubtotal >= 500 ? 0 : entries.length * 4000);
  const order = { _id: ids.order, user: ids.customer, paymentMethod, paymentStatus: paymentMethod === "COD" ? "CollectionPending" : "Paid", paymentAmountPaise: amountPaise, paymentCurrency: "INR", successfulPayment: "64e000000000000000000001", successfulPaymentTransaction: "64e000000000000000000002", fulfillmentStatus: "Processing", shopOrders: entries };
  const payment = { _id: order.successfulPayment, order: order._id, razorpayPaymentId: "pay_test_1", amountPaise, currency: "INR", status: "captured" };
  const paymentTransaction = { _id: order.successfulPaymentTransaction, payment: payment._id, order: order._id, amountPaise, currency: "INR", refundedAmountPaise: 0, reconciliationStatus: "settled", refunds: [] };
  const fakeSession = { async withTransaction(work) {
    const orderSnapshot = entries.map((entry) => ({ ...entry }));
    const orderStatus = order.fulfillmentStatus;
    const assignmentSnapshot = assignment ? { ...assignment, broadcasted: [...(assignment.broadcasted || [])] } : null;
    const refundSnapshot = [...paymentTransaction.refunds];
    try { return await work(); }
    catch (error) {
      entries.forEach((entry, index) => {
        for (const key of Object.keys(entry)) if (!Object.hasOwn(orderSnapshot[index], key)) delete entry[key];
        Object.assign(entry, orderSnapshot[index]);
      });
      order.fulfillmentStatus = orderStatus;
      if (assignment && assignmentSnapshot) Object.assign(assignment, assignmentSnapshot);
      paymentTransaction.refunds = refundSnapshot;
      throw error;
    }
  }, async endSession() {} };
  t.mock.method(mongoose, "startSession", async () => fakeSession);
  const assignmentQuery = { session: async () => assignment, lean: async () => assignment };
  const models = {
    OrderModel: {
      findOne: () => ({ session: async () => order }),
      findOneAndUpdate: async (_filter, update) => {
        const selected = entries.id(ids.sub);
        selected.status = update.$set["shopOrders.$.status"];
        selected.cancellation = update.$set["shopOrders.$.cancellation"];
        return order;
      },
      updateOne: async () => { order.fulfillmentStatus = "Cancelled"; return { modifiedCount: 1 }; },
    },
    AssignmentModel: {
      findOne: () => assignmentQuery,
      findOneAndUpdate: async (_filter, update) => {
        if (!assignment) return null;
        assignment.status = update.$set.status;
        assignment.broadcasted = update.$set.broadcasted;
        return assignment;
      },
    },
    PaymentModel: { findOne: () => ({ session: async () => payment }) },
    PaymentTransactionModel: {
      findOne: () => ({ session: async () => paymentTransaction }),
      updateOne: async (_filter, update) => {
        if (update.$push?.refunds) paymentTransaction.refunds.push(update.$push.refunds);
        return { modifiedCount: 1 };
      },
    },
    ShopModel: { findById: () => ({ session() { return this; }, select: async () => ({ name: "Test Shop" }) }) },
  };
  return { order, entries, models, paymentTransaction };
};

test("customer can cancel one shop suborder without changing the rest of the basket", async (t) => {
  const { order, entries, models } = cancellationHarness(t, { extra: true });
  const result = await cancelShopSubOrder({ masterOrderId: ids.order, subOrderId: ids.sub, customerId: ids.customer, action: "customer", models });
  assert.equal(result.status, "Cancelled");
  assert.equal(result.refundStatus, "not_applicable", "COD has no fake refund before collection");
  assert.equal(entries.id(ids.sub).status, "Cancelled");
  assert.equal(entries.id(ids.other).status, "Preparing");
  assert.equal(order.fulfillmentStatus, "Processing", "master order remains open while another shop is active");
  await assert.rejects(() => cancelShopSubOrder({ masterOrderId: ids.order, subOrderId: ids.sub, customerId: ids.customer, action: "customer", models }), (error) => error instanceof OrderCancellationError && error.code === "CANCELLATION_NOT_ALLOWED");
});

test("master order is marked cancelled after every shop suborder is cancelled or rejected", async (t) => {
  const { order, models } = cancellationHarness(t);
  const result = await cancelShopSubOrder({ masterOrderId: ids.order, subOrderId: ids.sub, customerId: ids.customer, action: "customer", models });
  assert.equal(result.order.shopOrders[0].status, "Cancelled");
  assert.equal(order.fulfillmentStatus, "Cancelled");
});

test("customer cannot cancel a different customer's order", async (t) => {
  const { order, entries, models } = cancellationHarness(t);
  models.OrderModel.findOne = () => ({ session: async () => null });
  await assert.rejects(() => cancelShopSubOrder({ masterOrderId: ids.order, subOrderId: ids.sub, customerId: "64a000000000000000000099", action: "customer", models }), (error) => error instanceof OrderCancellationError && error.statusCode === 404);
  assert.equal(entries.id(ids.sub).status, "Pending");
  assert.equal(order.fulfillmentStatus, "Processing");
});

test("online cancellation queues exactly the affected shop's refund in integer paise", async (t) => {
  const { models, paymentTransaction } = cancellationHarness(t, { status: "Preparing", paymentMethod: "Online" });
  const result = await cancelShopSubOrder({ masterOrderId: ids.order, subOrderId: ids.sub, customerId: ids.customer, action: "customer", models });
  assert.equal(result.refundStatus, "pending");
  assert.equal(result.refundAmountPaise, 9000);
  assert.equal(paymentTransaction.refunds.length, 1);
  assert.equal(paymentTransaction.refunds[0].amountPaise, 9000);
  assert.equal(paymentTransaction.refunds[0].status, "queued");
  assert.equal(paymentTransaction.refunds[0].subOrderId, ids.sub);
  assert.match(paymentTransaction.refunds[0].idempotencyKey, /^cancel_/);
  await assert.rejects(() => cancelShopSubOrder({ masterOrderId: ids.order, subOrderId: ids.sub, customerId: ids.customer, action: "customer", models }), (error) => error instanceof OrderCancellationError);
  assert.equal(paymentTransaction.refunds.length, 1, "repeated request cannot reserve a duplicate refund");
});

test("Razorpay refund sender carries the stable idempotency key and validates the provider response", async (t) => {
  const previousId = process.env.RAZORPAY_KEY_ID;
  const previousSecret = process.env.RAZORPAY_KEY_SECRET;
  process.env.RAZORPAY_KEY_ID = "rzp_test_key";
  process.env.RAZORPAY_KEY_SECRET = "test_secret";
  t.after(() => {
    if (previousId === undefined) delete process.env.RAZORPAY_KEY_ID; else process.env.RAZORPAY_KEY_ID = previousId;
    if (previousSecret === undefined) delete process.env.RAZORPAY_KEY_SECRET; else process.env.RAZORPAY_KEY_SECRET = previousSecret;
  });
  let request;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    request = { url, options };
    return { ok: true, json: async () => ({ id: "rfnd_test_1", payment_id: "pay_test_1", amount: 9000, status: "created" }) };
  });
  const refund = await createRazorpayRefund({ paymentId: "pay_test_1", amountPaise: 9000, idempotencyKey: "cancel_1234567890", receipt: "cancel_1234567890" });
  assert.equal(refund.id, "rfnd_test_1");
  assert.equal(request.options.headers["X-Refund-Idempotency"], "cancel_1234567890");
  assert.equal(request.url, "https://api.razorpay.com/v1/payments/pay_test_1/refund");
});

test("refund worker persists bounded retry timing when the provider is temporarily unavailable", async () => {
  const intent = { idempotencyKey: "cancel_1234567890", amountPaise: 9000, subOrderId: ids.sub, status: "queued", attempts: 0 };
  const transaction = { _id: "64e000000000000000000002", payment: "64e000000000000000000001", order: ids.order, refunds: [intent] };
  const payment = { _id: transaction.payment, razorpayPaymentId: "pay_test_1" };
  const models = {
    PaymentTransactionModel: {
      findOneAndUpdate: async (_filter, update) => { intent.status = "initiating"; intent.leaseId = update.$set["refunds.$.leaseId"]; intent.attempts += update.$inc["refunds.$.attempts"]; return transaction; },
      updateOne: async (_filter, update) => { Object.assign(intent, { status: update.$set["refunds.$.status"], nextAttemptAt: update.$set["refunds.$.nextAttemptAt"] }); return { modifiedCount: 1 }; },
    },
    PaymentModel: { findById: async () => payment },
    OrderModel: { findById: async () => null },
  };
  const now = new Date();
  await processCancellationRefundBatch({ ...models, now, limit: 1, refundSender: async () => { throw Object.assign(new Error("temporary outage"), { code: "ECONNRESET" }); } });
  assert.equal(intent.status, "queued");
  assert.equal(intent.attempts, 1);
  assert.ok(intent.nextAttemptAt > now);
});

test("expired refund worker leases return to the durable queue after restart", async () => {
  const updates = [];
  const PaymentTransactionModel = { updateMany: async (filter, update, options) => { updates.push({ filter, update, options }); return { modifiedCount: 1 }; } };
  await recoverExpiredCancellationRefundLeases({ PaymentTransactionModel, now: new Date() });
  assert.equal(updates.length, 2);
  assert.equal(updates[0].options.arrayFilters[0]["refund.status"], "initiating");
  assert.equal(updates[1].options.arrayFilters[0]["refund.status"], "checking");
});

test("customer cancellation invalidates a broadcast offer but conflicts with an accepted rider", async (t) => {
  const offered = { _id: ids.assignment, status: "broadcasted", broadcastStatus: "sent", assignedTo: null, broadcasted: ["64a000000000000000000003"] };
  const { models } = cancellationHarness(t, { status: "Out for Delivery", assignment: offered });
  const result = await cancelShopSubOrder({ masterOrderId: ids.order, subOrderId: ids.sub, customerId: ids.customer, action: "customer", models });
  assert.equal(result.cancellationChargePaise, 5000);
  assert.equal(offered.status, "cancelled");
  assert.deepEqual(offered.broadcasted, []);

  const assigned = { _id: ids.assignment, status: "assigned", assignedTo: "64a000000000000000000003" };
  const assignedHarness = cancellationHarness(t, { status: "Driver Assigned", assignment: assigned });
  await assert.rejects(() => cancelShopSubOrder({ masterOrderId: ids.order, subOrderId: ids.sub, customerId: ids.customer, action: "customer", models: assignedHarness.models }), (error) => error instanceof OrderCancellationError && error.code === "RIDER_ALREADY_ASSIGNED");
});

test("assignment invalidation failure rolls back the suborder transition", async (t) => {
  const assignment = { _id: ids.assignment, status: "broadcasted", broadcastStatus: "sent", assignedTo: null, broadcasted: ["64a000000000000000000003"] };
  const { entries, models } = cancellationHarness(t, { status: "Preparing", assignment });
  models.AssignmentModel.findOneAndUpdate = async () => null;
  await assert.rejects(() => cancelShopSubOrder({ masterOrderId: ids.order, subOrderId: ids.sub, customerId: ids.customer, action: "customer", models }), (error) => error instanceof OrderCancellationError && error.code === "ASSIGNMENT_STATE_CHANGED");
  assert.equal(entries.id(ids.sub).status, "Preparing");
  assert.equal(entries.id(ids.sub).cancellation, undefined);
  assert.equal(assignment.status, "broadcasted");
});

test("only the owning shop account may reject its pending suborder", async (t) => {
  const { entries, models } = cancellationHarness(t, { owner: "64a000000000000000000099" });
  await assert.rejects(() => cancelShopSubOrder({ masterOrderId: ids.order, subOrderId: ids.sub, ownerId: ids.owner, action: "owner", models }), (error) => error instanceof OrderCancellationError && error.statusCode === 404);
  assert.equal(entries.id(ids.sub).status, "Pending");
});

test("a pending online customer cancellation queues a full refund, while accepted COD records only an outstanding charge", async (t) => {
  const online = cancellationHarness(t, { status: "Pending", paymentMethod: "Online" });
  const fullRefund = await cancelShopSubOrder({ masterOrderId: ids.order, subOrderId: ids.sub, customerId: ids.customer, action: "customer", models: online.models });
  assert.equal(fullRefund.cancellationChargePaise, 0);
  assert.equal(fullRefund.refundAmountPaise, 14000);
  assert.equal(online.paymentTransaction.refunds[0].amountPaise, 14000);

  const cod = cancellationHarness(t, { status: "Accepted", paymentMethod: "COD" });
  const outstanding = await cancelShopSubOrder({ masterOrderId: ids.order, subOrderId: ids.sub, customerId: ids.customer, action: "customer", models: cod.models });
  assert.equal(outstanding.refundStatus, "cancellation_amount_outstanding");
  assert.equal(outstanding.cancellationChargePaise, 5000);
  assert.equal(cod.paymentTransaction.refunds.length, 0, "COD never creates a provider refund");
});

test("a shop owner may reject a pending order and the master closes when that was its only shop order", async (t) => {
  const { order, entries, models } = cancellationHarness(t);
  const result = await cancelShopSubOrder({ masterOrderId: ids.order, subOrderId: ids.sub, ownerId: ids.owner, action: "owner", models });
  assert.equal(result.status, "Rejected");
  assert.equal(entries.id(ids.sub).status, "Rejected");
  assert.equal(result.refundStatus, "not_applicable", "COD rejection does not fake a refund");
  assert.equal(order.fulfillmentStatus, "Cancelled");
});
