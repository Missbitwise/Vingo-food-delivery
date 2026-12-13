import { z } from "zod";
import { nonEmpty, objectId } from "./common.validation.js";

const category = z.enum(["Snacks", "Main Course", "Desserts", "Pizza", "Burgers", "Sandwiches", "South Indian", "North Indian", "Chinese", "Fast Food", "Others"]);
const foodType = z.enum(["veg", "non veg"]);
const itemFields = { name: nonEmpty(160), category, foodType, price: z.coerce.number().finite().min(0).max(1_000_000) };
export const itemBodySchema = z.object({ body: z.object(itemFields) });
export const itemParamsSchema = z.object({ params: z.object({ itemId: objectId }) });
export const cityItemsQuerySchema = z.object({ query: z.object({ city: z.string().trim().max(120).optional(), shopId: objectId.optional() }).passthrough() });
