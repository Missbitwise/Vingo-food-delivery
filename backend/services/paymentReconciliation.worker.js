import crypto from "node:crypto";
import logger from "../config/logger.js";
import Payment from "../models/payment.model.js";
import PaymentTransaction from "../models/paymentTransaction.model.js";
import PaymentWebhookEvent from "../models/paymentWebhookEvent.model.js";
import Order from "../models/order.model.js";
import { processStoredRazorpayWebhookEvent } from "./payment.service.js";
import { getRazorpayClient } from "../config/razorpay.js";
import { dispatchPendingOnlineOrderNotifications } from "./orderNotification.service.js";
import { recoverPendingDeliveryDispatches, recoverStaleAcceptedDeliveryAssignments } from "./deliveryDispatch.service.js";
import { processCustomerNotificationBatch } from "./customerNotification.service.js";
import { processCancellationRefundBatch, reconcilePendingCancellationRefunds, recoverExpiredCancellationRefundLeases } from "./cancellationRefund.worker.js";

const LEASE_MS = 120_000;
const BATCH_SIZE = 5;
let timer;
let active = false;
let workerIo;

export const reconcileWebhookBatch = async ({ EventModel = PaymentWebhookEvent, PaymentModel = Payment, OrderModel = Order, PaymentTransactionModel = PaymentTransaction, razorpay, now = new Date(), io = workerIo } = {}) => {
  let recovered = 0;
  for (let index = 0; index < BATCH_SIZE; index += 1) {
    const leaseId = crypto.randomUUID();
    const ledger = await EventModel.findOneAndUpdate(
      { $or: [
        { status: "failed", $or: [{ nextAttemptAt: { $lte: now } }, { nextAttemptAt: { $exists: false } }] },
        { status: "processing", processingLeaseExpiresAt: { $lte: now } },
      ] },
      { $set: { status: "processing", processingLeaseId: leaseId, processingLeaseExpiresAt: new Date(now.getTime() + LEASE_MS) }, $inc: { attempts: 1 } },
      { returnDocument: "after", sort: { nextAttemptAt: 1, updatedAt: 1 } },
    );
    if (!ledger) break;
    try {
      await processStoredRazorpayWebhookEvent({ ledger, leaseId, razorpay: razorpay || getRazorpayClient(), PaymentModel, OrderModel, PaymentTransactionModel, EventModel, io });
      recovered += 1;
      logger.info("Razorpay webhook event recovered", { event: "payment.webhook.recovered", eventId: ledger.eventId, eventType: ledger.eventType, attempt: ledger.attempts });
    } catch (error) {
      // State and retry timing are persisted by the shared processor.
      logger.warn("Webhook reconciliation attempt failed", { event: "payment.webhook.reconciliation_failed", eventId: ledger.eventId, errorCode: String(error.code || error.name) });
    }
  }
  return recovered;
};

export const startPaymentReconciliationWorker = ({ intervalMs = 15_000, io } = {}) => {
  if (timer) return;
  workerIo = io;
  timer = setInterval(async () => {
    if (active) return;
    active = true;
    try { await reconcileWebhookBatch(); }
    catch (error) { logger.error("Payment webhook reconciliation worker failed", { event: "payment.webhook.worker_failed", errorCode: String(error.code || error.name) }); }
    try { await dispatchPendingOnlineOrderNotifications({ io: workerIo }); }
    catch (error) { logger.error("Online Order notification worker failed", { event: "order.notification.worker_failed", errorCode: String(error.code || error.name) }); }
    try { await processCustomerNotificationBatch({ io: workerIo }); }
    catch (error) { logger.error("Customer notification worker failed", { event: "customer.notification.worker_failed", errorCode: String(error.code || error.name) }); }
    try {
      await recoverExpiredCancellationRefundLeases();
      await processCancellationRefundBatch();
      await reconcilePendingCancellationRefunds({ razorpay: getRazorpayClient() });
    } catch (error) { logger.warn("Cancellation refund queue is deferred for retry", { event: "payment.refund.worker_deferred", errorCode: String(error.code || error.name) }); }
    try { await recoverPendingDeliveryDispatches({ io: workerIo }); }
    catch (error) { logger.error("Delivery dispatch recovery failed", { event: "delivery.dispatch.recovery_failed", errorCode: String(error.code || error.name) }); }
    try { await recoverStaleAcceptedDeliveryAssignments({ io: workerIo }); }
    catch (error) { logger.error("Stale delivery rider recovery failed", { event: "delivery.assignment.stale_rider_recovery_failed", errorCode: String(error.code || error.name) }); }
    finally { active = false; }
  }, intervalMs);
  timer.unref?.();
  logger.info("Payment webhook reconciliation worker started", { intervalMs });
};

export const stopPaymentReconciliationWorker = () => {
  if (timer) clearInterval(timer);
  timer = undefined;
  active = false;
  workerIo = undefined;
};
