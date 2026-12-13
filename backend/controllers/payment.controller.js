import crypto from "node:crypto";
import logger from "../config/logger.js";
import { getRazorpayClient } from "../config/razorpay.js";
import { loadValidatedOrderCart, buildOrderAmounts, validateDeliveryAddress, toStoredDeliveryAddress } from "../services/checkout.service.js";
import {
  confirmCODCollection,
  createOnlineCheckout,
  createPaymentRetry,
  PaymentServiceError,
  processRazorpayWebhook,
  verifyAndSettlePayment,
} from "../services/payment.service.js";

const getIdempotencyKey = (req) => req.get("Idempotency-Key") || req.body.idempotencyKey;

export const createCheckout = async (req, res, next) => {
  try {
    const { items, selectedCity, deliveryAddress } = req.body;
    const addressError = validateDeliveryAddress(deliveryAddress, selectedCity);
    if (addressError) return res.status(400).json({ success: false, message: addressError });
    const cart = await loadValidatedOrderCart(items, selectedCity);
    if (cart.error) return res.status(400).json({ success: false, message: cart.error });
    const { pricing, items: normalizedItems, shopOrders } = buildOrderAmounts(cart);
    const amountPaise = Math.round(pricing.total * 100);
    if (!Number.isSafeInteger(amountPaise) || amountPaise < 1) return res.status(400).json({ success: false, message: "Invalid checkout amount." });

    const storedAddress = toStoredDeliveryAddress(deliveryAddress);
    const requestHash = crypto.createHash("sha256").update(JSON.stringify({
      items: normalizedItems,
      selectedCity: String(selectedCity).trim().toLowerCase(),
      deliveryAddress: storedAddress,
    })).digest("hex");
    const result = await createOnlineCheckout({
      userId: req.user._id,
      idempotencyKey: getIdempotencyKey(req),
      requestHash,
      orderFields: {
        paymentMethod: "Online",
        paymentStatus: "Pending",
        paymentProvider: "razorpay",
        paymentCurrency: "INR",
        paymentAmountPaise: amountPaise,
        fulfillmentStatus: "PendingPayment",
        deliveryAddress: storedAddress,
        shopOrders,
        items: normalizedItems,
        totalAmount: pricing.total,
      },
      razorpay: getRazorpayClient(),
    });
    const persistedSubtotal = result.order.shopOrders.reduce((sum, shopOrder) => sum + Number(shopOrder.subTotal || 0), 0);
    const persistedPricing = {
      subtotal: persistedSubtotal,
      deliveryFee: Number(result.order.totalAmount) - persistedSubtotal,
      total: Number(result.order.totalAmount),
      shopCount: result.order.shopOrders.length,
    };
    return res.status(result.pending ? 202 : 200).json({ ...result.response, keyId: process.env.RAZORPAY_KEY_ID, pricing: persistedPricing, pending: result.pending });
  } catch (error) {
    if (error instanceof PaymentServiceError) return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    logger.error("Payment checkout creation failed", { event: "payment.checkout.failed", error });
    return next(error);
  }
};

export const verifyPayment = async (req, res, next) => {
  try {
    const result = await verifyAndSettlePayment({
      userId: req.user._id,
      paymentAttemptId: req.body.paymentAttemptId,
      razorpayOrderId: req.body.razorpay_order_id,
      razorpayPaymentId: req.body.razorpay_payment_id,
      signature: req.body.razorpay_signature,
      requestId: req.requestId,
      razorpaySecret: process.env.RAZORPAY_KEY_SECRET,
      razorpay: getRazorpayClient(),
      io: req.app.get("io"),
    });
    if (!result.settled) {
      logger.warn("Captured payment did not settle this order", {
        event: "payment.verify.capture_unapplied",
        requestId: req.requestId,
        paymentAttemptId: String(result.payment?._id || req.body.paymentAttemptId),
      });
      return res.status(409).json({ success: false, code: "PAYMENT_CAPTURE_UNAPPLIED", message: "Payment was captured but another payment already settled the order. Refund review is required." });
    }
    logger.info("Payment verified and order settled", { event: "payment.settled", requestId: req.requestId, paymentAttemptId: String(result.payment._id), orderId: String(result.order._id) });
    return res.status(200).json({
      success: true,
      paymentStatus: result.order.paymentStatus,
      orderId: result.order._id,
      paymentAttemptId: result.payment._id,
      alreadyProcessed: result.alreadyProcessed,
      order: result.order,
    });
  } catch (error) {
    if (error instanceof PaymentServiceError) {
      logger.warn("Payment verification was not completed", {
        event: "payment.verify.rejected",
        requestId: req.requestId,
        paymentAttemptId: String(req.body.paymentAttemptId || "unknown"),
        errorCode: error.code,
        statusCode: error.statusCode,
      });
      return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    }
    logger.error("Payment verification failed", { event: "payment.verify.failed", requestId: req.requestId, paymentAttemptId: String(req.body.paymentAttemptId || "unknown"), error });
    return next(error);
  }
};

export const retryPayment = async (req, res, next) => {
  try {
    const result = await createPaymentRetry({
      orderId: req.body.orderId,
      userId: req.user._id,
      idempotencyKey: getIdempotencyKey(req),
      razorpay: getRazorpayClient(),
    });
    return res.status(result.pending ? 202 : 200).json({ ...result.response, keyId: process.env.RAZORPAY_KEY_ID, pending: result.pending });
  } catch (error) {
    if (error instanceof PaymentServiceError) return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    logger.error("Payment retry creation failed", { event: "payment.retry.failed", error });
    return next(error);
  }
};

export const confirmCashCollection = async (req, res, next) => {
  try {
    const result = await confirmCODCollection({ orderId: req.body.orderId, subOrderId: req.body.subOrderId, riderId: req.user._id });
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    if (error instanceof PaymentServiceError) return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    logger.error("COD collection confirmation failed", { event: "payment.cod_collection.failed", error });
    return next(error);
  }
};

export const razorpayWebhook = async (req, res, next) => {
  try {
    const result = await processRazorpayWebhook({
      rawBody: req.body,
      signature: req.get("x-razorpay-signature"),
      eventId: req.get("x-razorpay-event-id"),
      webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET,
      razorpay: getRazorpayClient(),
      io: req.app.get("io"),
    });
    if (result.permanentFailure) return res.status(200).json({ success: true, accepted: true, permanentFailure: true, message: "Event is retained for manual reconciliation." });
    if (result.processing) return res.status(202).json({ success: true, accepted: true, queued: true, duplicate: true });
    return res.status(200).json({ success: true, duplicate: Boolean(result.duplicate), processed: Boolean(result.processed) });
  } catch (error) {
    if (error instanceof PaymentServiceError) {
      const status = error.statusCode >= 500 ? 503 : error.statusCode;
      return res.status(status).json({ success: false, code: error.code, message: error.message });
    }
    logger.error("Razorpay webhook processing failed", { event: "payment.webhook.failed", error });
    return next(error);
  }
};
