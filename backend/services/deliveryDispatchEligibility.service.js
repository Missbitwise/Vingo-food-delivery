import Payment from "../models/payment.model.js";
import PaymentTransaction from "../models/paymentTransaction.model.js";

const COD_METHODS = new Set(["COD", "Cash on Delivery"]);

const rejection = (message) => ({ eligible: false, message });

/** Check the persisted order and settlement records before a shop suborder is dispatched. */
export const checkDeliveryDispatchEligibility = async (
  order,
  { PaymentModel = Payment, PaymentTransactionModel = PaymentTransaction } = {},
) => {
  if (COD_METHODS.has(order.paymentMethod)) {
    return order.paymentStatus === "CollectionPending"
      ? { eligible: true }
      : rejection("COD orders must be awaiting cash collection before dispatch.");
  }

  if (order.paymentMethod !== "Online") {
    return rejection("Unsupported payment method for delivery dispatch.");
  }
  const hasSettledPartialCancellation = order.paymentStatus === "PartiallyRefunded"
    && order.shopOrders?.some((entry) => ["pending", "refunded", "failed"].includes(entry.cancellation?.status));
  if (order.paymentStatus !== "Paid" && !hasSettledPartialCancellation) {
    return rejection("Online orders must be successfully paid before dispatch.");
  }

  const paymentId = order.successfulPayment;
  const transactionId = order.successfulPaymentTransaction;
  if (!paymentId || !transactionId || !Number.isSafeInteger(order.paymentAmountPaise) || order.paymentAmountPaise < 1) {
    return rejection("Online payment settlement evidence is missing or inconsistent.");
  }

  const expectedCurrency = order.paymentCurrency || "INR";
  const [payment, transaction] = await Promise.all([
    PaymentModel.exists({
      _id: paymentId,
      order: order._id,
      provider: "razorpay",
      status: hasSettledPartialCancellation ? { $in: ["captured", "partially_refunded"] } : "captured",
      amountPaise: order.paymentAmountPaise,
      currency: expectedCurrency,
      settledTransaction: transactionId,
    }),
    PaymentTransactionModel.exists({
      _id: transactionId,
      payment: paymentId,
      order: order._id,
      provider: "razorpay",
      providerStatus: "captured",
      reconciliationStatus: hasSettledPartialCancellation ? { $in: ["settled", "partially_refunded"] } : "settled",
      amountPaise: order.paymentAmountPaise,
      currency: expectedCurrency,
    }),
  ]);

  return payment && transaction
    ? { eligible: true }
    : rejection("Online payment settlement evidence is missing or inconsistent.");
};
