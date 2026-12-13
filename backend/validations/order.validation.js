import { z } from "zod";
import { addressSchema, cartSchema, objectId } from "./common.validation.js";

const city = z.string().trim().min(1).max(120);
export const cartValidationSchema = z.object({ body: z.object({ items: cartSchema, selectedCity: city, deliveryAddress: addressSchema }) });
export const placeOrderSchema = z.object({ body: z.object({
  items: cartSchema,
  paymentMethod: z.enum(["COD", "Cash on Delivery"]),
  deliveryAddress: addressSchema,
  totalAmount: z.coerce.number().finite().nonnegative().optional(),
  selectedCity: city,
}) });
export const updateOrderStatusSchema = z.object({ body: z.object({
  masterOrderId: objectId, subOrderId: objectId,
  status: z.enum(["Accepted", "Preparing", "Ready for pickup", "Out for Delivery"]),
}) });
export const subOrderActionSchema = z.object({ body: z.object({ masterOrderId: objectId, subOrderId: objectId }) });
export const cancelSubOrderSchema = subOrderActionSchema;
export const deliveryTrackingParamsSchema = z.object({ params: z.object({ masterOrderId: objectId, subOrderId: objectId }) });
export const rateItemSchema = z.object({ body: z.object({
  itemId: objectId, subOrderId: objectId, rating: z.coerce.number().int().min(1).max(5),
}) });
