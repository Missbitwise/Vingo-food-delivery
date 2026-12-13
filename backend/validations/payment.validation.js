import { z } from "zod";
import { addressSchema, cartSchema, objectId } from "./common.validation.js";

const idempotencyKey = z.string().trim().min(8).max(128).optional();
export const createRazorOrderSchema = z.object({ body: z.object({
  items: cartSchema,
  selectedCity: z.string().trim().min(1).max(120),
  deliveryAddress: addressSchema,
  idempotencyKey,
}) });
export const verifyPaymentSchema = z.object({ body: z.object({
  paymentAttemptId: objectId,
  razorpay_order_id: z.string().trim().min(1).max(128),
  razorpay_payment_id: z.string().trim().min(1).max(128),
  razorpay_signature: z.string().regex(/^[a-f\d]{64}$/i),
}) });
export const retryPaymentSchema = z.object({ body: z.object({ orderId: objectId, idempotencyKey }) });
export const confirmCashCollectionSchema = z.object({ body: z.object({ orderId: objectId, subOrderId: objectId }) });
