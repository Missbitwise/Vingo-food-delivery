import { z } from "zod";
import { nonEmpty, objectId, pageQuery } from "./common.validation.js";

export const shopListQuerySchema = z.object({ query: pageQuery.extend({ city: z.string().trim().max(120).optional() }) });
export const cityQuerySchema = z.object({ query: z.object({ city: z.string().trim().max(120).optional() }).passthrough() });
export const shopMenuSchema = z.object({ params: z.object({ shopId: objectId }), query: z.object({ city: z.string().trim().max(120).optional() }) });
export const createShopSchema = z.object({ body: z.object({ name: nonEmpty(160), city: nonEmpty(120), state: nonEmpty(120), address: nonEmpty(500) }) });
