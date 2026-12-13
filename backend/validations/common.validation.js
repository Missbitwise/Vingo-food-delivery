import { z } from "zod";

export const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Must be a valid MongoDB ObjectId.");
export const email = z.string().trim().email().max(254);
export const nonEmpty = (max = 200) => z.string().trim().min(1).max(max);
export const coordinate = (min, max) => z.union([
  z.literal("").transform(() => undefined),
  z.coerce.number().finite().min(min).max(max),
]).optional().nullable();
export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const addressSchema = z.object({
  text: z.string().trim().min(5).max(1000),
  city: nonEmpty(120),
  lat: coordinate(-90, 90),
  lon: coordinate(-180, 180),
}).superRefine((address, ctx) => {
  const hasLat = address.lat !== undefined && address.lat !== null && address.lat !== "";
  const hasLon = address.lon !== undefined && address.lon !== null && address.lon !== "";
  if (hasLat !== hasLon) ctx.addIssue({ code: "custom", path: [hasLat ? "lon" : "lat"], message: "Provide both latitude and longitude, or leave both blank." });
});

export const cartLineSchema = z.object({
  product: objectId,
  shop: z.union([objectId, z.object({ _id: objectId })]).optional(),
  shopId: z.union([objectId, z.object({ _id: objectId })]).optional(),
  quantity: z.coerce.number().int().min(1).max(1000),
}).superRefine((line, ctx) => {
  if (!line.shop && !line.shopId) ctx.addIssue({ code: "custom", path: ["shop"], message: "A shop ID is required." });
});

export const cartSchema = z.array(cartLineSchema).min(1).max(100);
