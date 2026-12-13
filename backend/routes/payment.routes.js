import express from "express";
import isAuth from "../middleware/isAuth.js";
import authorizeRoles from "../middleware/authorizeRoles.js";
import { validateRequest } from "../middleware/validateRequest.js";
import { confirmCashCollectionSchema, createRazorOrderSchema, retryPaymentSchema, verifyPaymentSchema } from "../validations/payment.validation.js";
import { confirmCashCollection, createCheckout, retryPayment, verifyPayment } from "../controllers/payment.controller.js";
import { checkoutRateLimit, paymentRetryRateLimit, paymentVerifyRateLimit } from "../middleware/paymentRateLimit.js";

const paymentRouter = express.Router();

// Existing path retained; /checkout is the canonical name for new clients.
paymentRouter.post("/checkout", isAuth, authorizeRoles("user"), checkoutRateLimit, validateRequest(createRazorOrderSchema), createCheckout);
paymentRouter.post("/razor-order", isAuth, authorizeRoles("user"), checkoutRateLimit, validateRequest(createRazorOrderSchema), createCheckout);
paymentRouter.post("/verify", isAuth, authorizeRoles("user"), paymentVerifyRateLimit, validateRequest(verifyPaymentSchema), verifyPayment);
paymentRouter.post("/retry", isAuth, authorizeRoles("user"), paymentRetryRateLimit, validateRequest(retryPaymentSchema), retryPayment);
paymentRouter.post("/cod/collect", isAuth, authorizeRoles("deliveryBoy"), validateRequest(confirmCashCollectionSchema), confirmCashCollection);

export default paymentRouter;
