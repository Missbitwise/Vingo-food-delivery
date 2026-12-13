import { z } from "zod";
import { objectId } from "./common.validation.js";

const assignmentId = objectId;
export const acceptJobSchema = z.object({ body: z.object({ assignmentId }) });
export const rejectJobSchema = z.object({ body: z.object({ assignmentId }) });
export const releaseJobSchema = z.object({ body: z.object({ assignmentId }) });
export const sendDeliveryOtpSchema = z.object({ body: z.object({ assignmentId: assignmentId.optional(), _id: assignmentId.optional() }).refine((value) => value.assignmentId || value._id, "assignmentId is required.") });
export const verifyDeliveryOtpSchema = z.object({ body: z.object({
  assignmentId: assignmentId.optional(), _id: assignmentId.optional(), inputOTP: z.union([z.string(), z.number()]).transform(String).refine((value) => /^\d{6}$/.test(value), "OTP must contain six digits."),
}).refine((value) => value.assignmentId || value._id, "assignmentId is required.") });
