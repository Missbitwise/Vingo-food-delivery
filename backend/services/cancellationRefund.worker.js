import crypto from "node:crypto";
import PaymentTransaction from "../models/paymentTransaction.model.js";
import Payment from "../models/payment.model.js";
import Order from "../models/order.model.js";
import { recordRefund } from "./payment.service.js";
import { enqueueCustomerNotification } from "./customerNotification.service.js";
import logger from "../config/logger.js";
import { createRazorpayRefund } from "../config/razorpay.js";

const MAX_ATTEMPTS = 8;
const LEASE_MS = 90_000;
const retryAt = (attempt) => new Date(Date.now() + Math.min(5_000 * (2 ** Math.max(0, attempt - 1)), 60 * 60_000));

/** Recoverable queue stored with the canonical PaymentTransaction refund ledger. */
export const processCancellationRefundBatch = async ({
  PaymentTransactionModel = PaymentTransaction, PaymentModel = Payment, OrderModel = Order,
  refundSender = createRazorpayRefund, now = new Date(), limit = 5,
} = {}) => {
  let processed = 0;
  for (let index = 0; index < limit; index += 1) {
    const leaseId = crypto.randomUUID();
    const transaction = await PaymentTransactionModel.findOneAndUpdate(
      { refunds: { $elemMatch: { status: "queued", $or: [{ nextAttemptAt: { $lte: now } }, { nextAttemptAt: { $exists: false } }] } } },
      { $set: { "refunds.$.status": "initiating", "refunds.$.leaseId": leaseId, "refunds.$.leaseExpiresAt": new Date(now.getTime() + LEASE_MS) }, $inc: { "refunds.$.attempts": 1 } },
      { returnDocument: "after", sort: { updatedAt: 1 } },
    );
    if (!transaction) break;
    const intent = transaction.refunds.find((entry) => entry.leaseId === leaseId);
    if (!intent) continue;
    const attempt = Number(intent.attempts || 1);
    try {
      const payment = await PaymentModel.findById(transaction.payment);
      if (!payment || !payment.razorpayPaymentId) throw Object.assign(new Error("Captured Razorpay payment is unavailable."), { code: "PAYMENT_NOT_AVAILABLE" });
      const providerRefund = await refundSender({
        paymentId: payment.razorpayPaymentId,
        amountPaise: Number(intent.amountPaise),
        idempotencyKey: intent.idempotencyKey,
        receipt: intent.idempotencyKey,
        notes: { orderId: String(transaction.order), subOrderId: String(intent.subOrderId || "") },
      });
      await PaymentTransactionModel.updateOne(
        { _id: transaction._id, refunds: { $elemMatch: { idempotencyKey: intent.idempotencyKey, leaseId, status: "initiating" } } },
        { $set: { "refunds.$.providerRefundId": providerRefund.id, "refunds.$.status": providerRefund.status === "processed" ? "pending" : "pending", "refunds.$.leaseId": undefined, "refunds.$.leaseExpiresAt": undefined, "refunds.$.nextAttemptAt": undefined } },
      );
      const freshTransaction = await PaymentTransactionModel.findById(transaction._id);
      await recordRefund({ payment, transaction: freshTransaction, refund: providerRefund, PaymentModel, PaymentTransactionModel, OrderModel });
      processed += 1;
    } catch (error) {
      const terminal = attempt >= MAX_ATTEMPTS && String(error.code || "") !== "RAZORPAY_NOT_CONFIGURED";
      const status = terminal ? "failed" : "queued";
      await PaymentTransactionModel.updateOne(
        { _id: transaction._id, refunds: { $elemMatch: { idempotencyKey: intent.idempotencyKey, leaseId, status: "initiating" } } },
        { $set: { "refunds.$.status": status, "refunds.$.nextAttemptAt": terminal ? undefined : retryAt(attempt), "refunds.$.failureCode": String(error.code || error.name || "REFUND_REQUEST_FAILED").slice(0, 120), "refunds.$.leaseId": undefined, "refunds.$.leaseExpiresAt": undefined } },
      );
      if (terminal) {
        const order = await OrderModel.findById(transaction.order);
        const subOrder = order?.shopOrders?.id(intent.subOrderId);
        if (subOrder) {
          await OrderModel.updateOne({ _id: order._id, "shopOrders._id": subOrder._id }, { $set: { "shopOrders.$.cancellation.status": "failed" } });
          await enqueueCustomerNotification({ order, subOrder, eventKey: `order:${order._id}:sub:${subOrder._id}:refund:failed`, type: "refund_failed", title: "Refund needs attention", message: "Your refund could not be completed automatically. Our team will review it.", metadata: { masterOrderId: String(order._id), subOrderId: String(subOrder._id) } });
        }
        logger.error("Cancellation refund exhausted automated retries", { event: "payment.refund.permanent_failure", orderId: String(transaction.order), subOrderId: String(intent.subOrderId), attempts: attempt });
      } else logger.warn("Cancellation refund will be retried", { event: "payment.refund.retry_scheduled", orderId: String(transaction.order), attempt, nextAttemptAt: retryAt(attempt).toISOString(), errorCode: String(error.code || error.name) });
    }
  }
  return processed;
};

export const recoverExpiredCancellationRefundLeases = async ({ PaymentTransactionModel = PaymentTransaction, now = new Date() } = {}) => {
  await PaymentTransactionModel.updateMany(
    { refunds: { $elemMatch: { status: "initiating", leaseExpiresAt: { $lte: now } } } },
    { $set: { "refunds.$[refund].status": "queued", "refunds.$[refund].nextAttemptAt": now }, $unset: { "refunds.$[refund].leaseId": 1, "refunds.$[refund].leaseExpiresAt": 1 } },
    { arrayFilters: [{ "refund.status": "initiating", "refund.leaseExpiresAt": { $lte: now } }] },
  );
  return PaymentTransactionModel.updateMany(
    { refunds: { $elemMatch: { status: "checking", leaseExpiresAt: { $lte: now } } } },
    { $set: { "refunds.$[refund].status": "pending", "refunds.$[refund].nextAttemptAt": now }, $unset: { "refunds.$[refund].leaseId": 1, "refunds.$[refund].leaseExpiresAt": 1 } },
    { arrayFilters: [{ "refund.status": "checking", "refund.leaseExpiresAt": { $lte: now } }] },
  );
};

/** Poll provider refunds when webhooks are delayed or lost; provider state is authoritative. */
export const reconcilePendingCancellationRefunds = async ({
  PaymentTransactionModel = PaymentTransaction, PaymentModel = Payment, OrderModel = Order,
  razorpay, now = new Date(), limit = 5,
} = {}) => {
  if (!razorpay?.refunds?.fetch) return 0;
  let reconciled = 0;
  for (let index = 0; index < limit; index += 1) {
    const leaseId = crypto.randomUUID();
    const transaction = await PaymentTransactionModel.findOneAndUpdate(
      { refunds: { $elemMatch: { status: "pending", idempotencyKey: { $exists: true }, providerRefundId: { $exists: true }, $or: [{ nextAttemptAt: { $lte: now } }, { nextAttemptAt: { $exists: false } }] } } },
      { $set: { "refunds.$.status": "checking", "refunds.$.leaseId": leaseId, "refunds.$.leaseExpiresAt": new Date(now.getTime() + LEASE_MS) }, $inc: { "refunds.$.reconciliationAttempts": 1 } },
      { returnDocument: "after", sort: { updatedAt: 1 } },
    );
    if (!transaction) break;
    const intent = transaction.refunds.find((entry) => entry.leaseId === leaseId);
    if (!intent) continue;
    try {
      const payment = await PaymentModel.findById(transaction.payment);
      if (!payment) throw new Error("Local payment for pending refund was not found.");
      const providerRefund = await razorpay.refunds.fetch(intent.providerRefundId, { payment_id: payment.razorpayPaymentId });
      await recordRefund({ payment, transaction: await PaymentTransactionModel.findById(transaction._id), refund: providerRefund, PaymentModel, PaymentTransactionModel, OrderModel });
      const stillPending = providerRefund.status !== "processed" && providerRefund.status !== "failed";
      await PaymentTransactionModel.updateOne(
        { _id: transaction._id, refunds: { $elemMatch: { idempotencyKey: intent.idempotencyKey, leaseId, status: stillPending ? "pending" : providerRefund.status } } },
        { $set: { ...(stillPending ? { "refunds.$.nextAttemptAt": new Date(now.getTime() + 60_000) } : {}), "refunds.$.leaseId": undefined, "refunds.$.leaseExpiresAt": undefined } },
      );
      reconciled += 1;
    } catch (error) {
      const attempts = Number(intent.reconciliationAttempts || 0) + 1;
      await PaymentTransactionModel.updateOne(
        { _id: transaction._id, refunds: { $elemMatch: { idempotencyKey: intent.idempotencyKey, leaseId, status: "checking" } } },
        { $set: { "refunds.$.status": "pending", "refunds.$.nextAttemptAt": retryAt(attempts), "refunds.$.failureCode": String(error.code || error.name || "REFUND_RECONCILIATION_FAILED").slice(0, 120), "refunds.$.leaseId": undefined, "refunds.$.leaseExpiresAt": undefined } },
      );
      logger.warn("Pending cancellation refund will be reconciled again", { event: "payment.refund.reconciliation_retry", orderId: String(transaction.order), attempt: attempts, errorCode: String(error.code || error.name) });
    }
  }
  return reconciled;
};
