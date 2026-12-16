import express from "express";
import {
  acceptDeliveryJob,
  rejectDeliveryJob,
  releaseDeliveryJob,
  sendDeliveryOTP,
  verifyDeliveryOTP,
} from "../controllers/delivery.controller.js";
import { getAvailableJobs } from "../controllers/order.controller.js";
import isAuth from "../middleware/isAuth.js";
import authorizeRoles, { requireApprovedBusiness } from "../middleware/authorizeRoles.js";
import { validateRequest } from "../middleware/validateRequest.js";
import { acceptJobSchema, rejectJobSchema, releaseJobSchema, sendDeliveryOtpSchema, verifyDeliveryOtpSchema } from "../validations/delivery.validation.js";
import { sendDeliveryOtpRateLimit, verifyDeliveryOtpRateLimit } from "../middleware/deliveryOtpRateLimit.js";

const deliveryRouter = express.Router();

deliveryRouter.get("/available-jobs", isAuth, authorizeRoles("deliveryBoy"), getAvailableJobs);
deliveryRouter.post("/accept-job", isAuth, authorizeRoles("deliveryBoy"), requireApprovedBusiness("delivery"), validateRequest(acceptJobSchema), acceptDeliveryJob);
deliveryRouter.post("/reject-job", isAuth, authorizeRoles("deliveryBoy"), validateRequest(rejectJobSchema), rejectDeliveryJob);
deliveryRouter.post("/release-job", isAuth, authorizeRoles("deliveryBoy"), validateRequest(releaseJobSchema), releaseDeliveryJob);
deliveryRouter.post("/send-otp", isAuth, authorizeRoles("deliveryBoy"), sendDeliveryOtpRateLimit, validateRequest(sendDeliveryOtpSchema), sendDeliveryOTP);
deliveryRouter.post("/verify-otp", isAuth, authorizeRoles("deliveryBoy"), verifyDeliveryOtpRateLimit, validateRequest(verifyDeliveryOtpSchema), verifyDeliveryOTP);

export default deliveryRouter;
