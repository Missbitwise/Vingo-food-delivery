import express from "express";
import isAuth from "../middleware/isAuth.js"; 
import authorizeRoles, { requireApprovedBusiness } from "../middleware/authorizeRoles.js";
import { 
  placeOrder, 
  validateCityCart,
  getUserOrders, 
  getOwnerShopOrders, 
  updateSubOrderStatus,
  rateItem,
  getRiderDeliveryHistory,
  getDeliveryTrackingLocation,
  cancelCustomerSubOrder,
  rejectShopSubOrder,
} from "../controllers/order.controller.js"; 
import { validateRequest } from "../middleware/validateRequest.js";
import { cartValidationSchema, cancelSubOrderSchema, deliveryTrackingParamsSchema, placeOrderSchema, rateItemSchema, updateOrderStatusSchema } from "../validations/order.validation.js";

const orderRouter = express.Router();

orderRouter.post("/place", isAuth, authorizeRoles("user"), validateRequest(placeOrderSchema), placeOrder);
orderRouter.post("/validate-city", isAuth, authorizeRoles("user"), validateRequest(cartValidationSchema), validateCityCart);

orderRouter.get("/user-history", isAuth, authorizeRoles("user"), getUserOrders);
orderRouter.get("/tracking-location/:masterOrderId/:subOrderId", isAuth, authorizeRoles("user"), validateRequest(deliveryTrackingParamsSchema, ["params"]), getDeliveryTrackingLocation);
orderRouter.post("/cancel-suborder", isAuth, authorizeRoles("user"), validateRequest(cancelSubOrderSchema), cancelCustomerSubOrder);
orderRouter.get("/owner-dashboard", isAuth, authorizeRoles("owner"), getOwnerShopOrders);

orderRouter.put("/update-status", isAuth, authorizeRoles("owner"), requireApprovedBusiness("owner"), validateRequest(updateOrderStatusSchema), updateSubOrderStatus);
orderRouter.post("/reject-suborder", isAuth, authorizeRoles("owner"), requireApprovedBusiness("owner"), validateRequest(cancelSubOrderSchema), rejectShopSubOrder);

orderRouter.post("/rate-item", isAuth, authorizeRoles("user"), validateRequest(rateItemSchema), rateItem);
orderRouter.get("/rider-history", isAuth, authorizeRoles("deliveryBoy"), getRiderDeliveryHistory);

export default orderRouter;
