import crypto from "node:crypto";
import mongoose from "mongoose";
import Order from "../models/order.model.js";
import DeliveryAssignment from "../models/deliveryAssignment.model.js";
import Payment from "../models/payment.model.js";
import PaymentTransaction from "../models/paymentTransaction.model.js";
import Shop from "../models/shop.model.js";
import { deliveryFeePerShop, toAmountPaise } from "../utils/orderCart.js";
import { enqueueCustomerNotification } from "./customerNotification.service.js";

const CUSTOMER_RATE = new Set(["Pending", "Accepted", "Preparing", "Ready for pickup"]);
const TERMINAL = new Set(["Cancelled", "Rejected"]);
const id = (value) => String(value?._id || value || "");

export class OrderCancellationError extends Error {
  constructor(message, statusCode = 409, code = "ORDER_CANCELLATION_CONFLICT") {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const canCustomerCancelSubOrder = (status, assignment) =>
  CUSTOMER_RATE.has(status)
  || (status === "Out for Delivery" && assignment?.status === "broadcasted" && assignment?.broadcastStatus === "sent"
    && Array.isArray(assignment.broadcasted) && assignment.broadcasted.length > 0 && !assignment.assignedTo);
export const canOwnerRejectSubOrder = (status) => status === "Pending";

export const cancellationAmountsPaise = ({ order, subOrder, action, paidAmountPaise }) => {
  const foodSubtotalPaise = toAmountPaise(subOrder.subTotal);
  const orderSubtotal = (order.shopOrders || []).reduce((sum, entry) => sum + Number(entry.subTotal || 0), 0);
  const allocatedDeliveryFeePaise = toAmountPaise(deliveryFeePerShop(orderSubtotal));
  const originalAmountPaise = Math.max(0, Math.min(
    Number.isSafeInteger(paidAmountPaise) ? paidAmountPaise : foodSubtotalPaise + allocatedDeliveryFeePaise,
    foodSubtotalPaise + allocatedDeliveryFeePaise,
  ));
  const cancellationChargePaise = action === "customer" && ["Accepted", "Preparing", "Ready for pickup"].includes(subOrder.status)
    ? Math.round(foodSubtotalPaise / 2)
    : 0;
  const refundAmountPaise = Math.max(0, originalAmountPaise - cancellationChargePaise);
  return { originalAmountPaise, foodSubtotalPaise, allocatedDeliveryFeePaise, cancellationChargePaise, refundAmountPaise };
};

const transactionRead = (query, session) => query.session(session);

/** Atomically changes only the requested suborder and queues any refund intent. */
export const cancelShopSubOrder = async ({ masterOrderId, subOrderId, customerId, ownerId, action, io, models = {} }) => {
  const OrderModel = models.OrderModel || Order;
  const AssignmentModel = models.AssignmentModel || DeliveryAssignment;
  const PaymentModel = models.PaymentModel || Payment;
  const PaymentTransactionModel = models.PaymentTransactionModel || PaymentTransaction;
  const ShopModel = models.ShopModel || Shop;
  const session = await mongoose.startSession();
  let result;
  let removedRiders = [];
  try {
    await session.withTransaction(async () => {
      const orderFilter = action === "customer"
        ? { _id: masterOrderId, user: customerId }
        : { _id: masterOrderId, "shopOrders._id": subOrderId, "shopOrders.owner": ownerId };
      const order = await transactionRead(OrderModel.findOne(orderFilter), session);
      if (!order) throw new OrderCancellationError("Order not found for this account.", 404, "ORDER_NOT_FOUND");
      const subOrder = order.shopOrders.id(subOrderId);
      if (!subOrder || (action === "owner" && id(subOrder.owner) !== id(ownerId))) {
        throw new OrderCancellationError("Shop order not found for this shop.", 404, "SUBORDER_NOT_FOUND");
      }
      if (action === "owner" && !canOwnerRejectSubOrder(subOrder.status)) {
        throw new OrderCancellationError("Only a pending order can be rejected. Accepted orders must be fulfilled.", 409, "REJECTION_NOT_ALLOWED");
      }
      if (subOrder.deliveryBoy) throw new OrderCancellationError("A rider has already accepted this delivery.", 409, "RIDER_ALREADY_ASSIGNED");

      const assignment = await transactionRead(AssignmentModel.findOne({ order: order._id, shopOrderId: subOrder._id }), session);
      if (assignment?.status === "assigned" || assignment?.assignedTo) {
        throw new OrderCancellationError("A rider has already accepted this delivery.", 409, "RIDER_ALREADY_ASSIGNED");
      }
      const broadcastOnlyOffer = canCustomerCancelSubOrder(subOrder.status, assignment) && subOrder.status === "Out for Delivery";
      if (action === "customer" && !canCustomerCancelSubOrder(subOrder.status, assignment)) {
        throw new OrderCancellationError("This order can no longer be cancelled.", 409, "CANCELLATION_NOT_ALLOWED");
      }
      if (assignment && assignment.status !== "broadcasted") {
        throw new OrderCancellationError("This delivery is no longer eligible for cancellation.", 409, "ASSIGNMENT_NOT_CANCELLABLE");
      }

      const status = action === "owner" ? "Rejected" : "Cancelled";
      const now = new Date();
      const paymentMethod = String(order.paymentMethod || "").toLowerCase();
      const isCod = paymentMethod.includes("cod") || paymentMethod.includes("cash");
      let payment = null;
      let paymentTransaction = null;
      if (!isCod) {
        const paymentFilter = order.successfulPayment
          ? { _id: order.successfulPayment, order: order._id, provider: "razorpay", status: { $in: ["captured", "partially_refunded"] }, ...(order.successfulPaymentTransaction ? { settledTransaction: order.successfulPaymentTransaction } : {}) }
          : { order: order._id, provider: "razorpay", status: { $in: ["captured", "partially_refunded"] } };
        payment = await transactionRead(PaymentModel.findOne(paymentFilter), session);
        const txFilter = order.successfulPaymentTransaction
          ? { _id: order.successfulPaymentTransaction, payment: payment?._id, order: order._id, providerStatus: "captured", reconciliationStatus: { $in: ["settled", "partially_refunded"] } }
          : { payment: payment?._id, order: order._id, providerStatus: "captured", reconciliationStatus: { $in: ["settled", "partially_refunded"] } };
        if (!payment) throw new OrderCancellationError("Captured payment details are not available for a safe refund.", 409, "PAYMENT_NOT_SETTLED");
        paymentTransaction = await transactionRead(PaymentTransactionModel.findOne(txFilter), session);
        if (!paymentTransaction) throw new OrderCancellationError("Captured payment details are not available for a safe refund.", 409, "PAYMENT_NOT_SETTLED");
        if (!Number.isSafeInteger(order.paymentAmountPaise) || Number(payment.amountPaise) !== order.paymentAmountPaise
            || Number(paymentTransaction.amountPaise) !== order.paymentAmountPaise
            || String(payment.currency || "INR").toUpperCase() !== String(order.paymentCurrency || "INR").toUpperCase()
            || String(paymentTransaction.currency || "INR").toUpperCase() !== String(order.paymentCurrency || "INR").toUpperCase()) {
          throw new OrderCancellationError("Persisted captured payment does not match the order total.", 409, "PAYMENT_NOT_SETTLED");
        }
      }
      const amounts = cancellationAmountsPaise({ order, subOrder: broadcastOnlyOffer ? { ...(subOrder.toObject?.() || subOrder), status: "Ready for pickup" } : subOrder, action });
      let refundStatus = isCod ? "not_applicable" : "not_applicable";
      let idempotencyKey;
      if (isCod && amounts.cancellationChargePaise > 0) refundStatus = "cancellation_amount_outstanding";
      if (!isCod && amounts.refundAmountPaise > 0) {
        const totalReserved = (paymentTransaction.refunds || []).filter((entry) => ["queued", "initiating", "pending", "checking", "processed"].includes(entry.status)).reduce((sum, entry) => sum + Number(entry.amountPaise || 0), 0);
        const availablePaise = Math.max(0, Number(paymentTransaction.amountPaise) - totalReserved);
        if (amounts.refundAmountPaise > availablePaise) throw new OrderCancellationError("An existing refund leaves insufficient captured balance for this cancellation.", 409, "REFUND_CAPACITY_CONFLICT");
        if (amounts.refundAmountPaise > 0) {
          idempotencyKey = `cancel_${crypto.createHash("sha256").update(`${order._id}:${subOrder._id}`).digest("hex").slice(0, 32)}`;
          const alreadyQueued = (paymentTransaction.refunds || []).some((entry) => entry.idempotencyKey === idempotencyKey);
          if (alreadyQueued) throw new OrderCancellationError("A refund is already reserved for this suborder.", 409, "REFUND_ALREADY_RESERVED");
          const reservation = await PaymentTransactionModel.updateOne(
            { _id: paymentTransaction._id, refundedAmountPaise: { $lte: Number(paymentTransaction.amountPaise) - amounts.refundAmountPaise } },
            { $push: { refunds: { idempotencyKey, subOrderId: subOrder._id, amountPaise: amounts.refundAmountPaise, status: "queued", attempts: 0, nextAttemptAt: now } } },
            { session },
          );
          if (!reservation.matchedCount && !reservation.modifiedCount) throw new OrderCancellationError("The remaining captured payment cannot cover this refund request.", 409, "REFUND_CAPACITY_CONFLICT");
          refundStatus = "pending";
        }
      }
      const cancellation = {
        status: refundStatus,
        cancelledAt: now,
        cancelledBy: action,
        originalAmountPaise: amounts.originalAmountPaise,
        foodSubtotalPaise: amounts.foodSubtotalPaise,
        allocatedDeliveryFeePaise: amounts.allocatedDeliveryFeePaise,
        cancellationChargePaise: amounts.cancellationChargePaise,
        refundAmountPaise: amounts.refundAmountPaise,
        ...(idempotencyKey ? { idempotencyKey } : {}),
        ...(isCod && amounts.cancellationChargePaise ? { outstandingAmountPaise: amounts.cancellationChargePaise } : {}),
      };
      const updated = await OrderModel.findOneAndUpdate(
        { _id: order._id, ...(action === "customer" ? { user: customerId } : {}), shopOrders: { $elemMatch: { _id: subOrder._id, status: subOrder.status, deliveryBoy: null, ...(action === "owner" ? { owner: ownerId } : {}) } } },
        { $set: { "shopOrders.$.status": status, "shopOrders.$.cancellation": cancellation, ...(assignment ? {} : {}) }, $unset: { "shopOrders.$.deliveryOTP": 1, "shopOrders.$.deliveryOTPExpires": 1, "shopOrders.$.deliveryOTPAttempts": 1 } },
        { returnDocument: "after", session },
      );
      if (!updated) throw new OrderCancellationError("Order changed while this action was being processed.", 409, "ORDER_STATE_CHANGED");
      if (assignment) {
        const invalidated = await AssignmentModel.findOneAndUpdate(
          { _id: assignment._id, status: "broadcasted", assignedTo: null },
          { $set: { status: "cancelled", broadcastStatus: "pending", broadcasted: [] }, $unset: { acceptanceExpiresAt: 1, nextDispatchAt: 1, broadcastLeaseId: 1, broadcastLeaseExpiresAt: 1, location: 1 } },
          { returnDocument: "after", session },
        );
        if (!invalidated) throw new OrderCancellationError("Delivery offer changed while this action was being processed.", 409, "ASSIGNMENT_STATE_CHANGED");
        removedRiders = assignment.broadcasted || [];
      }
      const allClosed = updated.shopOrders.every((entry) => TERMINAL.has(entry.status));
      if (allClosed) await OrderModel.updateOne({ _id: order._id }, { $set: { fulfillmentStatus: "Cancelled" } }, { session });
      const changedSubOrder = updated.shopOrders.id(subOrder._id);
      const shopQuery = ShopModel.findById(subOrder.shop);
      const shopRecord = await (shopQuery.session ? shopQuery.session(session).select("name") : shopQuery);
      const shopName = shopRecord?.name || "your shop";
      const customerMessage = action === "owner"
        ? `${shopName} could not accept your order. Any eligible refund is being processed.`
        : `Your order from ${shopName} was cancelled. Refund and cancellation details are available in your order.`;
      await enqueueCustomerNotification({
        order: updated,
        subOrder: changedSubOrder,
        eventKey: `order:${order._id}:sub:${subOrder._id}:${status.toLowerCase()}`,
        type: action === "owner" ? "shop_order_rejected" : "customer_order_cancelled",
        title: action === "owner" ? "Shop rejected your order" : "Order cancelled",
        message: customerMessage,
        metadata: { masterOrderId: id(order._id), subOrderId: id(subOrder._id), shopName, refundStatus, refundAmountPaise: amounts.refundAmountPaise, cancellationChargePaise: amounts.cancellationChargePaise },
        emailImportant: true,
        session,
      });
      if (refundStatus === "pending") await enqueueCustomerNotification({ order: updated, subOrder: changedSubOrder, eventKey: `order:${order._id}:sub:${subOrder._id}:refund:initiated`, type: "refund_initiated", title: "Refund initiated", message: `A refund of ₹${(amounts.refundAmountPaise / 100).toFixed(2)} is being processed for ${shopName}.`, metadata: { masterOrderId: id(order._id), subOrderId: id(subOrder._id), shopName }, session });
      if (refundStatus === "cancellation_amount_outstanding") await enqueueCustomerNotification({ order: updated, subOrder: changedSubOrder, eventKey: `order:${order._id}:sub:${subOrder._id}:cod:cancellation_outstanding`, type: "cod_cancellation_outstanding", title: "Cancellation charge recorded", message: `₹${(amounts.cancellationChargePaise / 100).toFixed(2)} is recorded as an outstanding cancellation amount for ${shopName}. It will not be collected automatically.`, metadata: { masterOrderId: id(order._id), subOrderId: id(subOrder._id), shopName }, session });
      result = { order: updated, subOrder: changedSubOrder, status, refundStatus, ...amounts, idempotencyKey };
    });
  } finally { await session.endSession(); }
  const assignment = await AssignmentModel.findOne({ order: masterOrderId, shopOrderId: subOrderId }).lean();
  if (io) {
    for (const riderId of removedRiders) io.to(id(riderId)).emit("removeDeliveryJobCard", { assignmentId: id(assignment?._id), reason: "cancelled" });
    const customer = result.order.user;
    if (customer) io.to(id(customer)).emit("orderStatusUpdated", { masterOrderId: id(masterOrderId), subOrderId: id(subOrderId), newStatus: result.status, cancellation: result.subOrder.cancellation });
    const owner = result.subOrder.owner;
    if (owner) io.to(id(owner)).emit("orderStatusUpdated", { masterOrderId: id(masterOrderId), subOrderId: id(subOrderId), newStatus: result.status });
  }
  return result;
};
