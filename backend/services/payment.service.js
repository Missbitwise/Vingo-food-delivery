import crypto from "node:crypto";
import mongoose from "mongoose";
import Order from "../models/order.model.js";
import Payment from "../models/payment.model.js";
import PaymentWebhookEvent from "../models/paymentWebhookEvent.model.js";
import PaymentTransaction from "../models/paymentTransaction.model.js";
import ShopOrderNotification from "../models/shopOrderNotification.model.js";
import logger from "../config/logger.js";
import { deliveryFeePerShop, toAmountPaise } from "../utils/orderCart.js";
import { notifyPaidOnlineOrderShops } from "./orderNotification.service.js";
import { enqueueCustomerNotification } from "./customerNotification.service.js";

// This is a serialization lease, not evidence that a provider request failed.
// A timed out create is only reconciled by receipt; it is never blindly repeated.
const LEASE_MS = 120_000;
const WEBHOOK_LEASE_MS = 120_000;
const WEBHOOK_MAX_ATTEMPTS = 8;
const ORDER_IDEMPOTENCY_CONFLICT = "IDEMPOTENCY_CONFLICT";
const settledOrderStatuses = ["Paid", "PartiallyRefunded", "Collected", "Refunded"];
// Bound the commit command without imposing a client-side timeout on every
// operation (which can expire a healthy transaction during server retries).
export const PAYMENT_SETTLEMENT_COMMIT_TIMEOUT_MS = 5_000;

export class PaymentServiceError extends Error {
  constructor(message, statusCode = 400, code = "PAYMENT_ERROR") {
    super(message);
    this.name = "PaymentServiceError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const verifyRazorpaySignature = (orderId, paymentId, signature, secret) => {
  if (!secret || !orderId || !paymentId || !/^[a-f\d]{64}$/i.test(String(signature || ""))) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest();
  const provided = Buffer.from(signature, "hex");
  return provided.length === expected.length && crypto.timingSafeEqual(expected, provided);
};

export const verifyWebhookSignature = (rawBody, signature, secret) => {
  if (!secret || !Buffer.isBuffer(rawBody) || !/^[a-f\d]{64}$/i.test(String(signature || ""))) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest();
  const provided = Buffer.from(signature, "hex");
  return provided.length === expected.length && crypto.timingSafeEqual(expected, provided);
};

export const validateProviderPayment = (attempt, providerPayment, submittedPaymentId) => {
  if (!providerPayment || providerPayment.id !== submittedPaymentId
      || providerPayment.order_id !== attempt.razorpayOrderId
      || Number(providerPayment.amount) !== attempt.amountPaise
      || String(providerPayment.currency).toUpperCase() !== attempt.currency) {
    throw new PaymentServiceError("Razorpay payment details do not match this payment attempt.", 400, "PAYMENT_MISMATCH");
  }
  return providerPayment.status;
};

const sessionQuery = (query, session) => session ? query.session(session) : query;

const supportsTransactions = () => {
  try {
    const topology = mongoose.connection.getClient?.()?.topology?.description?.type;
    return ["ReplicaSetWithPrimary", "Sharded", "LoadBalanced"].includes(topology);
  } catch {
    return false;
  }
};

export const withOptionalTransaction = async (work, transactionOptions = undefined) => {
  if (!supportsTransactions()) return work(null);
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => { result = await work(session); }, transactionOptions);
    return result;
  } finally {
    await session.endSession();
  }
};

const readProviderPayment = async (razorpay, paymentId, paymentAttemptId) => {
  const startedAt = Date.now();
  try {
    const payment = razorpay.fetchPayment
      ? await razorpay.fetchPayment(paymentId)
      : await razorpay.payments.fetch(paymentId);
    logger.info("Razorpay payment lookup completed", {
      event: "payment.provider_lookup.completed",
      paymentAttemptId: String(paymentAttemptId || "unknown"),
      durationMs: Date.now() - startedAt,
    });
    return payment;
  } catch (error) {
    const errorCode = String(error.code || error.name || "RAZORPAY_API_UNAVAILABLE");
    logger.warn("Razorpay payment lookup failed", {
      event: "payment.provider_lookup.failed",
      paymentAttemptId: String(paymentAttemptId || "unknown"),
      durationMs: Date.now() - startedAt,
      errorCode,
    });
    throw new PaymentServiceError(
      "Razorpay payment status is not available yet. Retry verification; the order remains unpaid until confirmed.",
      503,
      errorCode === "RAZORPAY_API_TIMEOUT" ? "RAZORPAY_STATUS_TIMEOUT" : "RAZORPAY_STATUS_UNAVAILABLE",
    );
  }
};

const timedFindOneAndUpdate = async ({ model, modelName, operation, filter, update, options, requestId, paymentAttemptId }) => {
  const startedAt = Date.now();
  const context = {
    requestId: requestId || "background",
    paymentAttemptId: String(paymentAttemptId || "unknown"),
    model: modelName,
    collection: model.collection?.name || modelName.toLowerCase(),
    operation,
  };
  try {
    const result = await model.findOneAndUpdate(filter, update, options);
    logger.info("Payment settlement database operation completed", {
      event: "payment.settlement_db_operation.completed",
      ...context,
      durationMs: Date.now() - startedAt,
      matched: Boolean(result),
    });
    return result;
  } catch (error) {
    logger.error("Payment settlement database operation failed", {
      event: "payment.settlement_db_operation.failed",
      ...context,
      durationMs: Date.now() - startedAt,
      errorName: error.name,
      errorCode: String(error.code || "UNKNOWN"),
    });
    throw error;
  }
};

const orderHasSuccessfulPayment = async (order, PaymentModel) => {
  if (!order) return false;
  if (order.successfulPayment || order.successfulPaymentTransaction || settledOrderStatuses.includes(order.paymentStatus)) return true;
  return Boolean(await PaymentModel.findOne({ order: order._id, status: { $in: ["captured", "capture_unapplied", "refund_pending", "partially_refunded", "refunded", "refund_failed"] } }));
};

const setFirstPaymentId = async (payment, paymentId, PaymentModel) => {
  if (!payment.razorpayPaymentId) {
    await PaymentModel.updateOne(
      { _id: payment._id, $or: [{ razorpayPaymentId: { $exists: false } }, { razorpayPaymentId: null }] },
      { $set: { razorpayPaymentId: paymentId } },
    );
  }
};

const persistProviderTransaction = async ({ payment, providerPayment, PaymentTransactionModel = PaymentTransaction }) => {
  const providerStatus = ["created", "authorized", "captured", "failed", "refunded"].includes(providerPayment.status)
    ? providerPayment.status
    : "unknown";
  const fields = {
    payment: payment._id,
    order: payment.order,
    customer: payment.customer,
    provider: "razorpay",
    razorpayOrderId: providerPayment.order_id,
    razorpayPaymentId: providerPayment.id,
    amountPaise: Number(providerPayment.amount),
    currency: String(providerPayment.currency).toUpperCase(),
    providerStatus,
    lastVerifiedAt: new Date(),
    ...(providerStatus === "captured" ? { capturedAt: providerPayment.captured_at ? new Date(providerPayment.captured_at * 1000) : new Date() } : {}),
    ...(providerStatus === "failed" ? { failure: {
      code: String(providerPayment.error?.code || "PAYMENT_FAILED").slice(0, 120),
      description: String(providerPayment.error?.description || "Payment was not captured.").slice(0, 500),
      source: "razorpay",
    } } : { failure: undefined }),
  };

  let transaction = await PaymentTransactionModel.findOne({ provider: "razorpay", razorpayPaymentId: providerPayment.id });
  if (!transaction) {
    try {
      transaction = await PaymentTransactionModel.create(fields);
    } catch (error) {
      if (error.code !== 11000) throw error;
      transaction = await PaymentTransactionModel.findOne({ provider: "razorpay", razorpayPaymentId: providerPayment.id });
    }
  }
  if (!transaction || String(transaction.payment) !== String(payment._id) || String(transaction.razorpayOrderId) !== String(payment.razorpayOrderId)) {
    throw new PaymentServiceError("Razorpay payment ID is already associated with another local payment.", 409, "PAYMENT_TRANSACTION_CONFLICT");
  }

  // Conditional status update prevents a delayed failure/authorization response
  // from downgrading a transaction that another request has confirmed captured.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (transaction.providerStatus === "captured" && providerStatus !== "captured") return transaction;
    const update = { $set: fields };
    if (providerStatus !== "failed") update.$unset = { failure: 1 };
    const result = await PaymentTransactionModel.updateOne(
      { _id: transaction._id, providerStatus: transaction.providerStatus },
      update,
    );
    if (result.modifiedCount || result.matchedCount) {
      return PaymentTransactionModel.findById(transaction._id);
    }
    transaction = await PaymentTransactionModel.findById(transaction._id);
    if (!transaction) break;
  }
  throw new PaymentServiceError("Could not persist Razorpay payment transaction state.", 503, "PAYMENT_TRANSACTION_UPDATE_FAILED");
};

const findOrCreateLocalCheckout = async ({ userId, idempotencyKey, requestHash, orderFields, PaymentModel, OrderModel }) => {
  const createOrLoad = async (session) => {
    let order = await sessionQuery(OrderModel.findOne({ user: userId, checkoutIdempotencyKey: idempotencyKey }), session);
    if (!order) {
      order = await OrderModel.findOneAndUpdate(
        { user: userId, checkoutIdempotencyKey: idempotencyKey },
        { $setOnInsert: { ...orderFields, user: userId, checkoutIdempotencyKey: idempotencyKey, checkoutRequestHash: requestHash } },
        { returnDocument: "after", upsert: true, setDefaultsOnInsert: true, ...(session ? { session } : {}) },
      );
    }
    if (order.checkoutRequestHash && order.checkoutRequestHash !== requestHash) {
      throw new PaymentServiceError("This idempotency key was already used for different checkout details.", 409, ORDER_IDEMPOTENCY_CONFLICT);
    }

    const leaseId = crypto.randomUUID();
    const receipt = `wgp_${crypto.randomUUID().replaceAll("-", "")}`;
    let payment = await sessionQuery(PaymentModel.findOne({ customer: userId, idempotencyKey }), session);
    if (!payment) {
      payment = await PaymentModel.findOneAndUpdate(
        { customer: userId, idempotencyKey },
        { $setOnInsert: {
          order: order._id,
          customer: userId,
          provider: "razorpay",
          amountPaise: order.paymentAmountPaise,
          currency: order.paymentCurrency || "INR",
          status: "creating_order",
          idempotencyKey,
          attemptNumber: 1,
          receipt,
          creationLeaseId: leaseId,
          creationLeaseExpiresAt: new Date(Date.now() + LEASE_MS),
        } },
        { returnDocument: "after", upsert: true, setDefaultsOnInsert: true, ...(session ? { session } : {}) },
      );
    }
    if (String(payment.order) !== String(order._id)) {
      throw new PaymentServiceError("This idempotency key belongs to another order.", 409, ORDER_IDEMPOTENCY_CONFLICT);
    }
    return { order, payment, initialLeaseId: payment.creationLeaseId === leaseId ? leaseId : undefined };
  };

  try {
    return await withOptionalTransaction(createOrLoad);
  } catch (error) {
    if (error.code !== 11000) throw error;
    const order = await OrderModel.findOne({ user: userId, checkoutIdempotencyKey: idempotencyKey });
    if (!order) throw error;
    if (order.checkoutRequestHash && order.checkoutRequestHash !== requestHash) {
      throw new PaymentServiceError("This idempotency key was already used for different checkout details.", 409, ORDER_IDEMPOTENCY_CONFLICT);
    }
    let payment = await PaymentModel.findOne({ customer: userId, idempotencyKey });
    if (!payment) {
      const leaseId = crypto.randomUUID();
      payment = await PaymentModel.findOneAndUpdate(
        { customer: userId, idempotencyKey },
        { $setOnInsert: {
          order: order._id, customer: userId, provider: "razorpay", amountPaise: order.paymentAmountPaise,
          currency: order.paymentCurrency || "INR", status: "creating_order", idempotencyKey, attemptNumber: 1,
          receipt: `wgp_${crypto.randomUUID().replaceAll("-", "")}`, creationLeaseId: leaseId,
          creationLeaseExpiresAt: new Date(Date.now() + LEASE_MS),
        } }, { returnDocument: "after", upsert: true, setDefaultsOnInsert: true },
      );
    }
    if (String(payment.order) !== String(order._id)) throw new PaymentServiceError("This idempotency key belongs to another order.", 409, ORDER_IDEMPOTENCY_CONFLICT);
    return { order, payment, initialLeaseId: undefined };
  }
};

const summarizeAttempt = (order, payment, razorpayOrder) => ({
  success: true,
  orderId: order._id,
  paymentAttemptId: payment._id,
  idempotencyKey: payment.idempotencyKey,
  amount: payment.amountPaise,
  currency: payment.currency,
  status: payment.status,
  ...(payment.razorpayOrderId ? { razorpayOrderId: payment.razorpayOrderId } : {}),
  ...(razorpayOrder ? { razorpayOrder: { id: razorpayOrder.id, amount: razorpayOrder.amount, currency: razorpayOrder.currency, receipt: razorpayOrder.receipt, status: razorpayOrder.status } } : {}),
});

const createOrRecoverProviderOrder = async ({ payment, initialLeaseId, razorpay, PaymentModel }) => {
  if (payment.razorpayOrderId) return { payment, razorpayOrder: undefined, pending: false };
  const now = new Date();
  const leaseId = initialLeaseId || crypto.randomUUID();
  let leasedPayment = payment;
  if (!initialLeaseId) {
    leasedPayment = await PaymentModel.findOneAndUpdate(
      { _id: payment._id, $or: [
        { status: "reconciliation_required" },
        { status: "creating_order", creationLeaseExpiresAt: { $lte: now } },
      ] },
      { $set: { status: "creating_order", creationLeaseId: leaseId, creationLeaseExpiresAt: new Date(now.getTime() + LEASE_MS), failure: undefined } },
      { returnDocument: "after" },
    );
    if (!leasedPayment) return { payment: await PaymentModel.findById(payment._id), pending: true };
  }

  try {
    const listed = await razorpay.orders.all({ receipt: leasedPayment.receipt, count: 100 });
    const existing = (listed?.items || []).find((entry) => entry.receipt === leasedPayment.receipt);
    let providerOrder = existing;
    if (!providerOrder) {
      // Razorpay treats receipt as an idempotency key and rejects a second
      // Order with the same receipt. Persist intent before create; after an
      // ambiguous result, wait one lease interval, look up, then retry only
      // with that same provider idempotency receipt.
      const previousCreateAt = leasedPayment.orderCreateStartedAt && new Date(leasedPayment.orderCreateStartedAt).getTime();
      if (previousCreateAt && Date.now() - previousCreateAt < LEASE_MS) {
        return { payment: await PaymentModel.findById(payment._id), pending: true };
      }
      const createIntent = await PaymentModel.updateOne(
        { _id: leasedPayment._id, creationLeaseId: leaseId, ...(previousCreateAt ? {} : { orderCreateStartedAt: { $exists: false } }) },
        { $set: { orderCreateStartedAt: new Date() } },
      );
      if (!createIntent.modifiedCount) return { payment: await PaymentModel.findById(payment._id), pending: true };
      const orderPayload = {
        amount: leasedPayment.amountPaise,
        currency: leasedPayment.currency,
        receipt: leasedPayment.receipt,
        notes: { wingoOrderId: String(leasedPayment.order), wingoPaymentAttemptId: String(leasedPayment._id) },
      };
      try {
        providerOrder = await razorpay.orders.create(orderPayload);
      } catch (createError) {
        // The provider may have committed while its response was lost. The
        // same receipt cannot create a second order; reconcile by receipt.
        const afterCreateFailure = await razorpay.orders.all({ receipt: leasedPayment.receipt, count: 100 });
        providerOrder = (afterCreateFailure?.items || []).find((entry) => entry.receipt === leasedPayment.receipt);
        if (!providerOrder) throw createError;
      }
    }
    if (providerOrder.amount !== leasedPayment.amountPaise
        || String(providerOrder.currency).toUpperCase() !== leasedPayment.currency
        || providerOrder.receipt !== leasedPayment.receipt) {
      throw new Error("Razorpay order details did not match the stored payment attempt.");
    }
    const saved = await PaymentModel.findOneAndUpdate(
      { _id: leasedPayment._id, creationLeaseId: leaseId },
      { $set: { razorpayOrderId: providerOrder.id, status: "created", creationLeaseExpiresAt: undefined, failure: undefined } },
      { returnDocument: "after" },
    );
    if (!saved) return { payment: await PaymentModel.findById(payment._id), pending: true };
    return { payment: saved, razorpayOrder: providerOrder, pending: false };
  } catch (error) {
    await PaymentModel.updateOne(
      { _id: leasedPayment._id, creationLeaseId: leaseId },
      { $set: { status: "reconciliation_required", creationLeaseExpiresAt: new Date(0), failure: { code: String(error.code || "PROVIDER_UNAVAILABLE").slice(0, 120), description: "Razorpay order creation requires safe reconciliation.", source: "razorpay" } } },
    );
    logger.warn("Razorpay order creation requires reconciliation", { event: "payment.checkout.reconciliation_required", paymentAttemptId: String(payment._id), errorCode: String(error.code || "PROVIDER_UNAVAILABLE") });
    throw new PaymentServiceError("Payment setup is still being reconciled. Retry with the same idempotency key.", 503, "PROVIDER_RECONCILIATION_REQUIRED");
  }
};

export const createOnlineCheckout = async ({
  userId, idempotencyKey, requestHash, orderFields, razorpay,
  PaymentModel = Payment, OrderModel = Order,
}) => {
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    throw new PaymentServiceError("A valid Idempotency-Key is required (8 to 128 characters).", 400, "INVALID_IDEMPOTENCY_KEY");
  }
  const { order, payment, initialLeaseId } = await findOrCreateLocalCheckout({ userId, idempotencyKey, requestHash, orderFields, PaymentModel, OrderModel });
  if (await orderHasSuccessfulPayment(order, PaymentModel)) {
    return { order, payment, response: summarizeAttempt(order, payment), pending: false };
  }
  const created = await createOrRecoverProviderOrder({ payment, initialLeaseId, razorpay, PaymentModel });
  const result = { order, payment: created.payment, response: summarizeAttempt(order, created.payment, created.razorpayOrder), pending: created.pending };
  return result;
};

export const createPaymentRetry = async ({ orderId, userId, idempotencyKey, razorpay, PaymentModel = Payment, OrderModel = Order }) => {
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    throw new PaymentServiceError("A valid Idempotency-Key is required (8 to 128 characters).", 400, "INVALID_IDEMPOTENCY_KEY");
  }
  const order = await OrderModel.findOne({ _id: orderId, user: userId });
  if (!order) throw new PaymentServiceError("Order not found.", 404, "ORDER_NOT_FOUND");
  if (order.paymentMethod !== "Online" || await orderHasSuccessfulPayment(order, PaymentModel)) {
    throw new PaymentServiceError("This order cannot accept another payment attempt.", 409, "ORDER_NOT_PAYABLE");
  }
  let payment = await PaymentModel.findOne({ customer: userId, idempotencyKey });
  let initialLeaseId;
  if (payment && String(payment.order) !== String(order._id)) throw new PaymentServiceError("This idempotency key belongs to another order.", 409, ORDER_IDEMPOTENCY_CONFLICT);
  if (!payment) {
    const attemptNumber = await PaymentModel.countDocuments({ order: order._id }) + 1;
    initialLeaseId = crypto.randomUUID();
    try {
      payment = await PaymentModel.create({
        order: order._id, customer: userId, provider: "razorpay", amountPaise: order.paymentAmountPaise,
        currency: order.paymentCurrency || "INR", status: "creating_order", idempotencyKey, attemptNumber,
        receipt: `wgp_${crypto.randomUUID().replaceAll("-", "")}`, creationLeaseId: initialLeaseId,
        creationLeaseExpiresAt: new Date(Date.now() + LEASE_MS),
      });
    } catch (error) {
      if (error.code !== 11000) throw error;
      payment = await PaymentModel.findOne({ customer: userId, idempotencyKey });
      initialLeaseId = undefined;
    }
  }
  const latestOrder = await OrderModel.findById(order._id);
  if (await orderHasSuccessfulPayment(latestOrder, PaymentModel)) throw new PaymentServiceError("This order has already been settled.", 409, "ORDER_NOT_PAYABLE");
  const created = await createOrRecoverProviderOrder({ payment, initialLeaseId, razorpay, PaymentModel });
  return { order, payment: created.payment, response: summarizeAttempt(order, created.payment, created.razorpayOrder), pending: created.pending };
};

const recordFailedPayment = async (payment, PaymentModel, failure, OrderModel = Order) => withOptionalTransaction(async (session) => {
  const options = session ? { session } : {};
  const result = await PaymentModel.updateOne(
    { _id: payment._id, status: { $nin: ["captured", "capture_unapplied", "partially_refunded", "refunded"] } },
    { $set: { status: "failed", failure: { code: String(failure.code || "PAYMENT_FAILED").slice(0, 120), description: String(failure.description || "Payment was not captured.").slice(0, 500), source: "razorpay" } } },
    options,
  );
  if (result.modifiedCount && (session || mongoose.connection.readyState === 1)) {
    const order = await sessionQuery(OrderModel.findById(payment.order), session);
    const subOrder = order?.shopOrders?.[0];
    if (subOrder) await enqueueCustomerNotification({ order, subOrder, eventKey: `payment:${payment._id}:failed`, type: "payment_failed", title: "Payment failed", message: "Your payment could not be completed. Please retry payment for your order.", session });
  }
  return result;
});

export const applyCapturedPayment = async ({ paymentId, providerPayment, persistedTransaction, requestId, PaymentModel = Payment, OrderModel = Order, PaymentTransactionModel = PaymentTransaction, NotificationModel = ShopOrderNotification, io }) => {
  const apply = async (session) => {
    let payment = await sessionQuery(PaymentModel.findById(paymentId), session);
    if (!payment) throw new PaymentServiceError("Payment attempt not found.", 404, "PAYMENT_NOT_FOUND");
    validateProviderPayment(payment, providerPayment, providerPayment.id);
    if (providerPayment.status !== "captured") throw new PaymentServiceError("Only captured provider transactions can settle an order.", 409, "PAYMENT_NOT_CAPTURED");
    let transaction = persistedTransaction;
    if (!transaction) {
      transaction = await persistProviderTransaction({ payment, providerPayment, PaymentTransactionModel });
      await setFirstPaymentId(payment, providerPayment.id, PaymentModel);
    }
    const order = await sessionQuery(OrderModel.findById(payment.order), session);
    if (!order) throw new PaymentServiceError("Order for payment attempt was not found.", 404, "ORDER_NOT_FOUND");

    const legacySamePaymentSettlement = String(order.successfulPayment || "") === String(payment._id)
      && !order.successfulPaymentTransaction
      && !payment.settledTransaction
      && payment.razorpayPaymentId === providerPayment.id;
    if (legacySamePaymentSettlement) {
      const legacyReconciliationStatus = order.paymentStatus === "Refunded" ? "refunded" : order.paymentStatus === "PartiallyRefunded" ? "partially_refunded" : "settled";
      await OrderModel.updateOne(
        { _id: order._id, successfulPayment: payment._id, successfulPaymentTransaction: null },
        { $set: { successfulPaymentTransaction: transaction._id, ...(order.paymentMethod === "Online" && order.paymentStatus === "Paid" ? { shopNotificationsStatus: "pending" } : {}) } },
        session ? { session } : {},
      );
      await PaymentTransactionModel.updateOne({ _id: transaction._id }, { $set: { reconciliationStatus: legacyReconciliationStatus } }, session ? { session } : {});
      await PaymentModel.updateOne({ _id: payment._id }, { $set: { settledTransaction: transaction._id } }, session ? { session } : {});
      const subOrder = order.shopOrders?.[0];
      if (subOrder && (!linkedRefund?.idempotencyKey || refundStatus !== "pending")) {
        await enqueueCustomerNotification({ order, subOrder, eventKey: `order:${order._id}:placed`, type: "order_placed", title: "Order placed", message: "Your order has been placed and payment is successful.", emailImportant: true, session });
      }
      return { payment: await sessionQuery(PaymentModel.findById(payment._id), session), transaction, order, alreadyProcessed: true, settled: true };
    }

    const orderTransactionId = order.successfulPaymentTransaction || payment.settledTransaction;
    if (String(orderTransactionId || "") === String(transaction._id)) {
      if (!["partially_refunded", "refunded"].includes(transaction.reconciliationStatus)) {
        await PaymentTransactionModel.updateOne({ _id: transaction._id }, { $set: { reconciliationStatus: "settled" } }, session ? { session } : {});
        await PaymentModel.updateOne({ _id: payment._id, status: { $ne: "refunded" } }, { $set: { status: "captured", settledTransaction: transaction._id, capturedAt: payment.capturedAt || new Date() }, $unset: { failure: 1 } }, session ? { session } : {});
      }
      return { payment: await sessionQuery(PaymentModel.findById(payment._id), session), transaction, order, alreadyProcessed: true, settled: true };
    }

    const hasSettlement = Boolean(order.successfulPayment || order.successfulPaymentTransaction || settledOrderStatuses.includes(order.paymentStatus));
    if (hasSettlement) return markCapturedUnapplied({ payment, transaction, order, PaymentModel, PaymentTransactionModel, session, requestId });

    const settledOrder = await timedFindOneAndUpdate({
      model: OrderModel,
      modelName: "Order",
      operation: "settle_captured_payment",
      filter: { _id: order._id, paymentStatus: { $nin: settledOrderStatuses }, successfulPayment: null, successfulPaymentTransaction: null },
      update: { $set: { paymentStatus: "Paid", paymentProvider: "razorpay", successfulPayment: payment._id, successfulPaymentTransaction: transaction._id, fulfillmentStatus: "Pending", ...(order.paymentMethod === "Online" ? { shopNotificationsStatus: "pending" } : {}) } },
      options: { returnDocument: "after", ...(session ? { session } : {}) },
      requestId,
      paymentAttemptId: paymentId,
    });
    if (!settledOrder) {
      const latestOrder = await sessionQuery(OrderModel.findById(order._id), session);
      const latestTransactionId = latestOrder?.successfulPaymentTransaction;
      if (String(latestTransactionId || "") === String(transaction._id)) {
        await PaymentTransactionModel.updateOne({ _id: transaction._id }, { $set: { reconciliationStatus: "settled" } }, session ? { session } : {});
        await PaymentModel.updateOne({ _id: payment._id }, { $set: { status: "captured", settledTransaction: transaction._id, capturedAt: payment.capturedAt || new Date() }, $unset: { failure: 1 } }, session ? { session } : {});
        return { payment: await sessionQuery(PaymentModel.findById(payment._id), session), transaction, order: latestOrder, alreadyProcessed: true, settled: true };
      }
      return markCapturedUnapplied({ payment, transaction, order: latestOrder, PaymentModel, PaymentTransactionModel, session, requestId });
    }
    transaction = await timedFindOneAndUpdate({
      model: PaymentTransactionModel,
      modelName: "PaymentTransaction",
      operation: "mark_settled",
      filter: { _id: transaction._id },
      update: { $set: { reconciliationStatus: "settled" } },
      options: { returnDocument: "after", ...(session ? { session } : {}) },
      requestId,
      paymentAttemptId: paymentId,
    });
    await PaymentModel.updateOne({ _id: payment._id }, { $set: { status: "captured", settledTransaction: transaction._id, capturedAt: payment.capturedAt || new Date(), verifiedAt: new Date() }, $unset: { failure: 1 } }, session ? { session } : {});
    const subOrder = settledOrder.shopOrders?.[0];
    if (subOrder) {
      await enqueueCustomerNotification({ order: settledOrder, subOrder, eventKey: `order:${settledOrder._id}:placed`, type: "order_placed", title: "Order placed", message: "Your order has been placed and payment is successful.", emailImportant: true, session });
    }
    return { payment: await sessionQuery(PaymentModel.findById(payment._id), session), transaction, order: settledOrder, alreadyProcessed: false, settled: true };
  };

  let result;
  const settlementStartedAt = Date.now();
  try { result = await withOptionalTransaction(apply, { maxCommitTimeMS: PAYMENT_SETTLEMENT_COMMIT_TIMEOUT_MS }); }
  catch (error) {
    logger.warn("Payment settlement transaction failed", {
      event: "payment.settlement_transaction.failed",
      requestId: requestId || "background",
      paymentAttemptId: String(paymentId),
      durationMs: Date.now() - settlementStartedAt,
      errorCode: String(error.code || error.name || "TRANSACTION_FAILED"),
    });
    if (error.code === 11000) {
    const payment = await PaymentModel.findById(paymentId);
    const order = payment ? await OrderModel.findById(payment.order) : null;
    if (payment?.settledTransaction && String(order?.successfulPaymentTransaction) === String(payment.settledTransaction)) {
      result = { payment, order, alreadyProcessed: true, settled: true };
    } else {
      throw error;
    }
    } else if (error.name === "MongoOperationTimeoutError") {
      const payment = await PaymentModel.findById(paymentId);
      const order = payment && await OrderModel.findById(payment.order);
      const transaction = await PaymentTransactionModel.findOne({ provider: "razorpay", razorpayPaymentId: providerPayment.id });
      const alreadySettled = transaction?.providerStatus === "captured"
        && String(order?.successfulPaymentTransaction || "") === String(transaction._id)
        && String(payment?.settledTransaction || "") === String(transaction._id)
        && order.paymentStatus === "Paid";
      if (alreadySettled) {
        result = { payment, order, transaction, alreadyProcessed: true, settled: true };
      } else {
        throw new PaymentServiceError(
          "Razorpay confirmed capture, but local order settlement is still pending. Retry verification; no new payment is needed.",
          503,
          "PAYMENT_SETTLEMENT_PENDING",
        );
      }
    } else {
      throw error;
    }
  }
  logger.info("Payment settlement transaction completed", {
    event: "payment.settlement_transaction.completed",
    requestId: requestId || "background",
    paymentAttemptId: String(paymentId),
    durationMs: Date.now() - settlementStartedAt,
    settled: Boolean(result?.settled),
  });
  if (result?.settled) {
    try {
      const orderId = result.order?._id || (await PaymentModel.findById(paymentId))?.order;
      await notifyPaidOnlineOrderShops({ orderId, io, OrderModel, NotificationModel });
    } catch (error) {
      logger.error("Settled online Order notification enqueue failed", { event: "order.notification.enqueue_failed", orderId: String(result.order?._id || "unknown"), errorCode: String(error.code || error.name) });
    }
  }
  return result;
};

const markCapturedUnapplied = async ({ payment, transaction, order, PaymentModel, PaymentTransactionModel, session, requestId }) => {
  const preservePaymentStatus = ["captured", "partially_refunded", "refunded"].includes(payment.status);
  const updatedTransaction = await timedFindOneAndUpdate({
    model: PaymentTransactionModel,
    modelName: "PaymentTransaction",
    operation: "mark_capture_unapplied",
    filter: { _id: transaction._id },
    update: { $set: { providerStatus: "captured", reconciliationStatus: "capture_unapplied", capturedAt: transaction.capturedAt || new Date() } },
    options: { returnDocument: "after", ...(session ? { session } : {}) },
    requestId,
    paymentAttemptId: payment._id,
  });
  await PaymentModel.updateOne(
    { _id: payment._id },
    { $set: { captureReviewRequired: true, ...(!preservePaymentStatus ? { status: "capture_unapplied", failure: { code: "ORDER_ALREADY_SETTLED", description: "A captured provider transaction did not settle this order and requires refund review.", source: "razorpay" } } : {}) } },
    session ? { session } : {},
  );
  return { payment: await sessionQuery(PaymentModel.findById(payment._id), session), transaction: updatedTransaction, order, alreadyProcessed: false, settled: false };
};

export const verifyAndSettlePayment = async ({
  userId, paymentAttemptId, razorpayOrderId, razorpayPaymentId, signature, razorpaySecret, razorpay, requestId,
  PaymentModel = Payment, OrderModel = Order, PaymentTransactionModel = PaymentTransaction, NotificationModel = ShopOrderNotification, io,
}) => {
  const payment = await PaymentModel.findOne({ _id: paymentAttemptId, customer: userId, provider: "razorpay" });
  if (!payment) throw new PaymentServiceError("Payment attempt not found for this customer.", 404, "PAYMENT_NOT_FOUND");
  if (payment.razorpayOrderId !== razorpayOrderId) throw new PaymentServiceError("Razorpay order ID does not match this payment attempt.", 400, "RAZORPAY_ORDER_MISMATCH");
  if (!verifyRazorpaySignature(razorpayOrderId, razorpayPaymentId, signature, razorpaySecret)) {
    throw new PaymentServiceError("Razorpay payment signature is invalid.", 400, "INVALID_SIGNATURE");
  }
  const priorTransaction = await PaymentTransactionModel.findOne({ provider: "razorpay", razorpayPaymentId });
  if (priorTransaction && String(priorTransaction.payment) !== String(payment._id)) {
    throw new PaymentServiceError("Razorpay payment ID is associated with another payment attempt.", 409, "PAYMENT_TRANSACTION_CONFLICT");
  }
  if (["settled", "partially_refunded", "refunded"].includes(priorTransaction?.reconciliationStatus)) {
    const order = await OrderModel.findById(payment.order);
    return { payment, transaction: priorTransaction, order, alreadyProcessed: true, settled: String(order?.successfulPaymentTransaction) === String(priorTransaction._id) };
  }

  const providerPayment = await readProviderPayment(razorpay, razorpayPaymentId, payment._id);
  validateProviderPayment(payment, providerPayment, razorpayPaymentId);
  const transaction = await persistProviderTransaction({ payment, providerPayment, PaymentTransactionModel });
  await setFirstPaymentId(payment, providerPayment.id, PaymentModel);
  const effectiveStatus = transaction.providerStatus;
  if (effectiveStatus === "captured") {
    return applyCapturedPayment({ paymentId: payment._id, providerPayment: { ...providerPayment, status: "captured" }, persistedTransaction: transaction, requestId, PaymentModel, OrderModel, PaymentTransactionModel, NotificationModel, io });
  }
  if (effectiveStatus === "failed") {
    await recordFailedPayment(payment, PaymentModel, providerPayment.error || {}, OrderModel);
    throw new PaymentServiceError("Razorpay reports that this payment failed.", 402, "PAYMENT_FAILED");
  }
  if (effectiveStatus === "authorized") {
    await PaymentModel.updateOne({ _id: payment._id, status: { $nin: ["captured", "capture_unapplied", "partially_refunded", "refunded"] } }, { $set: { status: "authorized", verifiedAt: new Date() } });
    throw new PaymentServiceError("Payment is authorized but has not been captured yet.", 409, "PAYMENT_NOT_CAPTURED");
  }
  throw new PaymentServiceError("Razorpay payment is not in a settleable state.", 409, "PAYMENT_NOT_SETTLEABLE");
};

export const recordRefund = async ({ payment, transaction, refund, PaymentModel, PaymentTransactionModel, OrderModel }) => {
  if (refund.payment_id !== transaction.razorpayPaymentId || !Number.isSafeInteger(Number(refund.amount)) || Number(refund.amount) < 1) {
    throw new PaymentServiceError("Razorpay refund does not match the payment attempt.", 400, "REFUND_MISMATCH");
  }
  if (!refund.id || Number(refund.amount) > transaction.amountPaise) {
    throw new PaymentServiceError("Razorpay refund does not match the payment attempt.", 400, "REFUND_MISMATCH");
  }
  const refundStatus = refund.status === "processed" ? "processed" : refund.status === "failed" ? "failed" : "pending";
  const result = await withOptionalTransaction(async (session) => {
    const opts = session ? { session } : {};
    const prior = transaction.refunds?.find((entry) => entry.providerRefundId === refund.id || (refund.receipt && entry.idempotencyKey === refund.receipt));
    if (prior && Number(prior.amountPaise) !== Number(refund.amount)) {
      throw new PaymentServiceError("Razorpay refund amount changed for an existing refund ID.", 409, "REFUND_MISMATCH");
    }
    if (prior && !prior.providerRefundId) {
      await PaymentTransactionModel.updateOne(
        { _id: transaction._id, refunds: { $elemMatch: { idempotencyKey: prior.idempotencyKey, providerRefundId: { $exists: false } } } },
        { $set: { "refunds.$.providerRefundId": refund.id, "refunds.$.status": refundStatus, "refunds.$.leaseId": undefined, "refunds.$.leaseExpiresAt": undefined } }, opts,
      );
    } else if (!prior) {
      await PaymentTransactionModel.updateOne(
        { _id: transaction._id, "refunds.providerRefundId": { $ne: refund.id }, ...(refundStatus === "processed" ? { refundedAmountPaise: { $lte: transaction.amountPaise - Number(refund.amount) } } : {}) },
        { $push: { refunds: { providerRefundId: refund.id, amountPaise: Number(refund.amount), status: refundStatus } }, ...(refundStatus === "processed" ? { $inc: { refundedAmountPaise: Number(refund.amount) } } : {}) }, opts,
      );
    } else if (prior.status !== "processed") {
      await PaymentTransactionModel.updateOne(
        { _id: transaction._id, refunds: { $elemMatch: { providerRefundId: refund.id, status: { $ne: "processed" } } }, ...(refundStatus === "processed" ? { refundedAmountPaise: { $lte: transaction.amountPaise - Number(refund.amount) } } : {}) },
        { $set: { "refunds.$.status": refundStatus }, ...(refundStatus === "processed" ? { $inc: { refundedAmountPaise: Number(refund.amount) } } : {}) }, opts,
      );
    }

    // Always rebuild summaries, including duplicate callbacks. The refund array
    // is the transaction history; the amount fields are recoverable projections.
    const latest = await PaymentTransactionModel.findById(transaction._id, null, opts);
    if (!latest) throw new PaymentServiceError("Payment transaction disappeared during refund reconciliation.", 503, "REFUND_RECONCILIATION_FAILED");
    const processedRefunds = (latest.refunds || []).filter((entry) => entry.status === "processed");
    const totalRefunded = processedRefunds.reduce((sum, entry) => sum + Number(entry.amountPaise || 0), 0);
    if (totalRefunded > Number(latest.amountPaise)) throw new PaymentServiceError("Persisted refunds exceed the captured amount.", 409, "REFUND_RECONCILIATION_FAILED");
    const fullyRefunded = totalRefunded >= Number(latest.amountPaise);
    const isSettledTransaction = String(payment.settledTransaction || "") === String(latest._id);
    const transactionStatus = fullyRefunded ? "refunded" : totalRefunded > 0 && isSettledTransaction ? "partially_refunded" : latest.reconciliationStatus;
    await PaymentTransactionModel.updateOne(
      { _id: latest._id, ...(transactionStatus === "partially_refunded" ? { reconciliationStatus: { $nin: ["refunded", "capture_unapplied"] } } : {}) },
      { ...(session ? { $set: { refundedAmountPaise: totalRefunded, reconciliationStatus: transactionStatus } } : { $max: { refundedAmountPaise: totalRefunded }, $set: { reconciliationStatus: transactionStatus } }) }, opts,
    );

    const allQuery = PaymentTransactionModel.find({ payment: payment._id });
    const allTransactions = await (session && allQuery.session ? allQuery.session(session).lean() : allQuery.lean());
    const aggregateRefunded = (allTransactions || []).reduce((sum, entry) => sum + (entry.refunds || []).filter((item) => item.status === "processed").reduce((total, item) => total + Number(item.amountPaise || 0), 0), 0);
    await PaymentModel.updateOne({ _id: payment._id }, { $max: { refundedAmountPaise: aggregateRefunded } }, opts);

    if (isSettledTransaction && totalRefunded > 0) {
      if (fullyRefunded) {
        await PaymentModel.updateOne({ _id: payment._id }, { $set: { status: "refunded" }, $max: { refundedAmountPaise: aggregateRefunded } }, opts);
        await OrderModel.updateOne({ _id: payment.order, successfulPaymentTransaction: latest._id }, { $set: { paymentStatus: "Refunded" } }, opts);
      } else {
        await PaymentModel.updateOne({ _id: payment._id, status: { $ne: "refunded" } }, { $set: { status: "partially_refunded" }, $max: { refundedAmountPaise: aggregateRefunded } }, opts);
        await OrderModel.updateOne({ _id: payment.order, successfulPaymentTransaction: latest._id, paymentStatus: { $ne: "Refunded" } }, { $set: { paymentStatus: "PartiallyRefunded" } }, opts);
      }
    }
    const openCaptureQuery = PaymentTransactionModel.find({ payment: payment._id, reconciliationStatus: "capture_unapplied" });
    const openCaptures = await (session && openCaptureQuery.session ? openCaptureQuery.session(session).lean() : openCaptureQuery.lean());
    const unresolvedCapture = (openCaptures || []).some((entry) => (entry.refunds || []).filter((item) => item.status === "processed").reduce((sum, item) => sum + Number(item.amountPaise || 0), 0) < Number(entry.amountPaise));
    if (!unresolvedCapture) {
      await PaymentModel.updateOne({ _id: payment._id, captureReviewRequired: true }, { $set: { captureReviewRequired: false } }, opts);
      if (!isSettledTransaction && fullyRefunded) {
        await PaymentTransactionModel.updateOne({ _id: latest._id }, { $set: { reconciliationStatus: "refunded" } }, opts);
        await PaymentModel.updateOne({ _id: payment._id, status: "capture_unapplied" }, { $set: { status: "refunded" } }, opts);
      }
    }
    if (["pending", "processed", "failed"].includes(refundStatus) && mongoose.connection.readyState === 1) {
      const order = await OrderModel.findById(payment.order, null, opts);
      const linkedRefund = latest.refunds?.find((entry) => entry.providerRefundId === refund.id);
      const subOrder = linkedRefund?.subOrderId ? order?.shopOrders?.id(linkedRefund.subOrderId) : order?.shopOrders?.[0];
      if (subOrder && linkedRefund?.idempotencyKey) {
        const cancellationStatus = refundStatus === "processed" ? "refunded" : refundStatus;
        await OrderModel.updateOne({ _id: order._id, "shopOrders._id": subOrder._id, "shopOrders.cancellation.idempotencyKey": linkedRefund.idempotencyKey }, { $set: { "shopOrders.$.cancellation.status": cancellationStatus } }, opts);
      }
      if (subOrder) {
        const successful = refundStatus === "processed";
        const failed = refundStatus === "failed";
        await enqueueCustomerNotification({ order, subOrder,
          eventKey: `payment:${payment._id}:refund:${refund.id}:${refundStatus}`,
          type: successful ? "refund_processed" : failed ? "refund_failed" : "refund_initiated",
          title: successful ? "Refund processed" : failed ? "Refund needs attention" : "Refund initiated",
          message: successful ? "Your refund has been processed by the payment provider." : failed ? "The payment provider could not process this refund. Our team will review it." : "A refund has been initiated for your payment.",
          emailImportant: successful, session,
        });
      }
    }
    return { duplicate: Boolean(prior?.status === "processed") };
  });
  return result;
};

const processPaymentWebhookEvent = async ({ event, razorpay, PaymentModel, OrderModel, PaymentTransactionModel, NotificationModel = ShopOrderNotification, io }) => {
  const entity = event.payload?.payment?.entity;
  if (["payment.captured", "payment.authorized", "payment.failed"].includes(event.event)) {
    const paymentId = entity?.id;
    if (!paymentId) throw new PaymentServiceError("Webhook payment entity is missing an ID.", 400, "WEBHOOK_INVALID");
    const attempt = await PaymentModel.findOne({ razorpayOrderId: entity.order_id, provider: "razorpay" });
    if (!attempt) throw new PaymentServiceError("Local payment attempt is not available yet.", 503, "PAYMENT_ATTEMPT_PENDING");
    const verified = await readProviderPayment(razorpay, paymentId, attempt._id);
    validateProviderPayment(attempt, verified, paymentId);
    const transaction = await persistProviderTransaction({ payment: attempt, providerPayment: verified, PaymentTransactionModel });
    await setFirstPaymentId(attempt, paymentId, PaymentModel);
    if (transaction.providerStatus === "captured") {
      await applyCapturedPayment({ paymentId: attempt._id, providerPayment: { ...verified, status: "captured" }, persistedTransaction: transaction, PaymentModel, OrderModel, PaymentTransactionModel, NotificationModel, io });
    } else if (transaction.providerStatus === "failed") {
      await recordFailedPayment(attempt, PaymentModel, verified.error || {}, OrderModel);
    } else if (transaction.providerStatus === "authorized") {
      await PaymentModel.updateOne({ _id: attempt._id, status: { $nin: ["captured", "capture_unapplied", "partially_refunded", "refunded"] } }, { $set: { status: "authorized" } });
    } else {
      throw new PaymentServiceError("Razorpay payment state is not reconcilable yet.", 503, "PAYMENT_STATE_PENDING");
    }
    return;
  }
  if (["refund.created", "refund.processed", "refund.failed"].includes(event.event)) {
    const refund = event.payload?.refund?.entity;
    let transaction = refund?.payment_id && await PaymentTransactionModel.findOne({ provider: "razorpay", razorpayPaymentId: refund.payment_id });
    let attempt = transaction && await PaymentModel.findById(transaction.payment);
    if (!attempt && refund?.payment_id) {
      attempt = await PaymentModel.findOne({ razorpayPaymentId: refund.payment_id, provider: "razorpay" });
      if (attempt) {
        const verifiedPayment = await readProviderPayment(razorpay, refund.payment_id, attempt._id);
        validateProviderPayment(attempt, verifiedPayment, refund.payment_id);
        transaction = await persistProviderTransaction({ payment: attempt, providerPayment: verifiedPayment, PaymentTransactionModel });
      }
    }
    if (!attempt || !transaction) throw new PaymentServiceError("Local payment transaction for refund is not available yet.", 503, "PAYMENT_ATTEMPT_PENDING");
    // Fetch refund details directly; webhook-supplied state alone never settles a refund.
    const verifiedRefund = await razorpay.refunds.fetch(refund.id, { payment_id: refund.payment_id });
    await recordRefund({ payment: attempt, transaction, refund: verifiedRefund, PaymentModel, PaymentTransactionModel, OrderModel });
  }
};

const webhookRetryAt = (attempts, now = Date.now()) => new Date(now + Math.min(60_000 * (2 ** Math.max(0, attempts - 1)), 60 * 60_000));

export const processStoredRazorpayWebhookEvent = async ({ ledger, leaseId, razorpay, PaymentModel = Payment, OrderModel = Order, PaymentTransactionModel = PaymentTransaction, NotificationModel = ShopOrderNotification, EventModel = PaymentWebhookEvent, io }) => {
  const heartbeat = setInterval(() => {
    void EventModel.updateOne(
      { _id: ledger._id, status: "processing", processingLeaseId: leaseId },
      { $set: { processingLeaseExpiresAt: new Date(Date.now() + WEBHOOK_LEASE_MS) } },
    ).catch((error) => logger.warn("Webhook processing lease heartbeat failed", { event: "payment.webhook.heartbeat_failed", eventId: ledger.eventId, errorCode: String(error.code || error.name) }));
  }, Math.floor(WEBHOOK_LEASE_MS / 3));
  heartbeat.unref?.();
  try {
    if (!ledger.eventData?.event) throw new PaymentServiceError("Webhook ledger does not contain recoverable event identifiers.", 409, "WEBHOOK_EVENT_DATA_MISSING");
    await processPaymentWebhookEvent({ event: ledger.eventData, razorpay, PaymentModel, OrderModel, PaymentTransactionModel, NotificationModel, io });
    const saved = await EventModel.updateOne(
      { _id: ledger._id, status: "processing", processingLeaseId: leaseId },
      { $set: { status: "processed", processedAt: new Date(), processingLeaseId: undefined, processingLeaseExpiresAt: undefined, nextAttemptAt: undefined, failureCode: undefined } },
    );
    if (saved.matchedCount === 0 || (!saved.matchedCount && !saved.modifiedCount)) throw new PaymentServiceError("Webhook processing lease was lost before completion.", 503, "WEBHOOK_LEASE_LOST");
    return { processed: true };
  } catch (error) {
    const attempts = Number(ledger.attempts || 1);
    const permanent = attempts >= WEBHOOK_MAX_ATTEMPTS || error.code === "WEBHOOK_EVENT_DATA_MISSING";
    await EventModel.updateOne(
      { _id: ledger._id, status: "processing", processingLeaseId: leaseId },
      { $set: {
        status: permanent ? "permanent_failure" : "failed",
        failureCode: String(error.code || "PROCESSING_FAILED").slice(0, 120),
        lastFailureAt: new Date(),
        nextAttemptAt: permanent ? undefined : webhookRetryAt(attempts),
        processingLeaseId: undefined,
        processingLeaseExpiresAt: undefined,
      } },
    );
    const fields = { event: permanent ? "payment.webhook.permanent_failure" : "payment.webhook.failed", eventId: ledger.eventId, eventType: ledger.eventType, attempt: attempts, errorCode: String(error.code || error.name || "PROCESSING_FAILED") };
    if (permanent) logger.error("Razorpay webhook event exhausted retries", fields);
    else logger.warn("Razorpay webhook event will be retried", { ...fields, nextAttemptAt: webhookRetryAt(attempts).toISOString() });
    throw error;
  } finally {
    clearInterval(heartbeat);
  }
};

const extractWebhookEventData = (event) => {
  const eventType = String(event.event || "").slice(0, 120);
  if (["payment.captured", "payment.authorized", "payment.failed"].includes(eventType)) {
    const entity = event.payload?.payment?.entity;
    return { event: eventType, payload: { payment: { entity: { id: entity?.id, order_id: entity?.order_id } } } };
  }
  if (["refund.created", "refund.processed", "refund.failed"].includes(eventType)) {
    const entity = event.payload?.refund?.entity;
    return { event: eventType, payload: { refund: { entity: { id: entity?.id, payment_id: entity?.payment_id } } } };
  }
  return { event: eventType, payload: {} };
};

export const processRazorpayWebhook = async ({ rawBody, signature, eventId, webhookSecret, razorpay, PaymentModel = Payment, OrderModel = Order, PaymentTransactionModel = PaymentTransaction, NotificationModel = ShopOrderNotification, EventModel = PaymentWebhookEvent, io }) => {
  if (!verifyWebhookSignature(rawBody, signature, webhookSecret)) throw new PaymentServiceError("Webhook signature is invalid.", 401, "INVALID_WEBHOOK_SIGNATURE");
  if (typeof eventId !== "string" || !eventId.trim() || eventId.length > 200) throw new PaymentServiceError("Webhook event ID is missing or invalid.", 400, "INVALID_WEBHOOK_EVENT_ID");
  let event;
  try { event = JSON.parse(rawBody.toString("utf8")); }
  catch { throw new PaymentServiceError("Webhook body is not valid JSON.", 400, "INVALID_WEBHOOK_BODY"); }
  const eventType = String(event.event || "").slice(0, 120);
  if (!eventType) throw new PaymentServiceError("Webhook event type is missing.", 400, "INVALID_WEBHOOK_BODY");

  let ledger = await EventModel.findOne({ provider: "razorpay", eventId });
  if (ledger?.status === "processed") return { duplicate: true, processed: true };
  if (ledger?.status === "permanent_failure") return { duplicate: true, permanentFailure: true, processed: false };
  const leaseId = crypto.randomUUID();
  if (!ledger) {
    try {
      ledger = await EventModel.create({ provider: "razorpay", eventId, eventType, eventData: extractWebhookEventData(event), status: "processing", attempts: 1, processingLeaseId: leaseId, processingLeaseExpiresAt: new Date(Date.now() + WEBHOOK_LEASE_MS) });
    } catch (error) {
      if (error.code !== 11000) throw error;
      ledger = await EventModel.findOne({ provider: "razorpay", eventId });
      if (ledger?.status === "processed") return { duplicate: true, processed: true };
    }
  }
  if (ledger.status !== "processing" || ledger.processingLeaseId !== leaseId) {
    ledger = await EventModel.findOneAndUpdate(
      { _id: ledger._id, $or: [
        { status: "failed", $or: [{ nextAttemptAt: { $lte: new Date() } }, { nextAttemptAt: { $exists: false } }] },
        { status: "processing", processingLeaseExpiresAt: { $lte: new Date() } },
      ] },
      { $set: { status: "processing", eventType, eventData: extractWebhookEventData(event), processingLeaseId: leaseId, processingLeaseExpiresAt: new Date(Date.now() + WEBHOOK_LEASE_MS) }, $inc: { attempts: 1 } },
      { returnDocument: "after" },
    );
    if (!ledger) return { duplicate: true, processing: true };
  }
  await processStoredRazorpayWebhookEvent({ ledger, leaseId, razorpay, PaymentModel, OrderModel, PaymentTransactionModel, NotificationModel, EventModel, io });
  return { duplicate: false, processed: true };
};

export const createCODPayment = async ({ order, customerId, PaymentModel = Payment, session }) => {
  const idempotencyKey = `cod:${order._id}`;
  return PaymentModel.findOneAndUpdate(
    { customer: customerId, idempotencyKey },
    { $setOnInsert: {
      order: order._id, customer: customerId, provider: "cash_on_delivery", amountPaise: toAmountPaise(order.totalAmount),
      currency: "INR", status: "collection_pending", idempotencyKey, attemptNumber: 1, receipt: idempotencyKey,
    } },
    { returnDocument: "after", upsert: true, setDefaultsOnInsert: true, ...(session ? { session } : {}) },
  );
};

export const createCODOrder = async ({ userId, idempotencyKey, requestHash, orderFields, OrderModel = Order, PaymentModel = Payment }) => {
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    throw new PaymentServiceError("A valid Idempotency-Key is required (8 to 128 characters).", 400, "INVALID_IDEMPOTENCY_KEY");
  }
  const persist = async (session) => {
    const order = await OrderModel.findOneAndUpdate(
      { user: userId, checkoutIdempotencyKey: idempotencyKey },
      { $setOnInsert: { ...orderFields, user: userId, checkoutIdempotencyKey: idempotencyKey, checkoutRequestHash: requestHash } },
      { returnDocument: "after", upsert: true, setDefaultsOnInsert: true, ...(session ? { session } : {}) },
    );
    if (order.checkoutRequestHash && order.checkoutRequestHash !== requestHash) {
      throw new PaymentServiceError("This idempotency key was already used for different order details.", 409, ORDER_IDEMPOTENCY_CONFLICT);
    }
    const payment = await createCODPayment({ order, customerId: userId, PaymentModel, session });
    const firstSubOrder = order.shopOrders?.[0];
    if (firstSubOrder) await enqueueCustomerNotification({
      order, subOrder: firstSubOrder, eventKey: `order:${order._id}:placed`, type: "order_placed",
      title: "Order placed", message: "Your order has been placed and is waiting for the shop to confirm it.", emailImportant: true, session,
    });
    return { order, payment };
  };
  try { return await withOptionalTransaction(persist); }
  catch (error) {
    if (error.code !== 11000) throw error;
    const order = await OrderModel.findOne({ user: userId, checkoutIdempotencyKey: idempotencyKey });
    if (!order) throw error;
    if (order.checkoutRequestHash && order.checkoutRequestHash !== requestHash) {
      throw new PaymentServiceError("This idempotency key was already used for different order details.", 409, ORDER_IDEMPOTENCY_CONFLICT);
    }
    const payment = await createCODPayment({ order, customerId: userId, PaymentModel });
    return { order, payment };
  }
};

export const confirmCODCollection = async ({ orderId, subOrderId, riderId, OrderModel = Order, PaymentModel = Payment }) => {
  const order = await OrderModel.findOne({
    _id: orderId,
    paymentMethod: { $in: ["COD", "Cash on Delivery"] },
    paymentStatus: { $in: ["CollectionPending", "Collected"] },
    shopOrders: { $elemMatch: { _id: subOrderId, deliveryBoy: riderId, status: { $in: ["Delivered", "Completed"] } } },
  }).lean();
  if (!order) throw new PaymentServiceError("Delivered COD order not found for this rider.", 404, "COD_ORDER_NOT_FOUND");
  const subOrder = order.shopOrders.find((entry) => String(entry._id) === String(subOrderId));
  const orderSubtotal = order.shopOrders.reduce((sum, entry) => sum + Number(entry.subTotal || 0), 0);
  // Checkout charges each shop a fee under the same whole-cart threshold.
  const deliveryFee = deliveryFeePerShop(orderSubtotal);
  const amountPaise = toAmountPaise(subOrder.subTotal) + toAmountPaise(deliveryFee);
  const payment = await PaymentModel.findOne({ order: order._id, provider: "cash_on_delivery", status: { $in: ["collection_pending", "collected"] } });
  if (!payment) throw new PaymentServiceError("COD payment record not found.", 404, "COD_PAYMENT_NOT_FOUND");
  await PaymentModel.updateOne(
    { _id: payment._id, status: "collection_pending", "collections.subOrderId": { $ne: subOrderId } },
    { $push: { collections: { subOrderId, rider: riderId, amountPaise, collectedAt: new Date() } } },
  );
  const latest = await PaymentModel.findById(payment._id).lean();
  const collected = (latest.collections || []).reduce((sum, entry) => sum + entry.amountPaise, 0);
  const complete = collected >= latest.amountPaise;
  if (complete) {
    const settled = await OrderModel.findOneAndUpdate(
      { _id: order._id, paymentStatus: "CollectionPending", successfulPayment: null },
      { $set: { paymentStatus: "Collected", successfulPayment: payment._id } },
      { returnDocument: "after" },
    );
    if (settled || String((await OrderModel.findById(order._id).select("successfulPayment").lean())?.successfulPayment) === String(payment._id)) {
      await PaymentModel.updateOne({ _id: payment._id, status: "collection_pending" }, { $set: { status: "collected" } });
      if (mongoose.connection.readyState === 1) {
        try {
          const entry = order.shopOrders?.[0];
          if (entry) await enqueueCustomerNotification({ order, subOrder: entry, eventKey: `payment:${payment._id}:cod-collected`, type: "cod_collected", title: "Cash payment collected", message: "Cash payment for your order has been collected by the delivery partner." });
        } catch (error) { logger.error("COD collection notification enqueue failed", { event: "customer.notification.enqueue_failed", errorCode: String(error.code || error.name) }); }
      }
    }
  }
  return { orderId: order._id, paymentStatus: complete ? "Collected" : "CollectionPending", collectedAmountPaise: collected, expectedAmountPaise: latest.amountPaise };
};

export const paymentModels = { Payment, Order, PaymentWebhookEvent, PaymentTransaction };
