import { z } from "zod";

export const updateLocationSchema = z.object({ body: z.object({
  lat: z.coerce.number().finite().min(-90).max(90),
  lon: z.coerce.number().finite().min(-180).max(180),
}) });
