import Order from "../models/order.model.js";
import mongoose from "mongoose";
import User from "../models/user.model.js";
import DeliveryAssignment from "../models/deliveryAssignment.model.js";
import { dispatchShopOrder, broadcastPendingAssignment } from "../services/deliveryDispatch.service.js";
import crypto from "node:crypto";
import Review from "../models/Review.js";
import { loadValidatedOrderCart, buildOrderAmounts, validateDeliveryAddress, toStoredDeliveryAddress } from "../services/checkout.service.js";
import { createCODOrder, PaymentServiceError } from "../services/payment.service.js";
import { checkDeliveryDispatchEligibility } from "../services/deliveryDispatchEligibility.service.js";
import logger from "../config/logger.js";
import { availableAssignmentsFilter, canAdvanceShopOrder, customerOrderFilter, customerReviewOrderFilter, ownedSubOrderFilter } from "../utils/accessControl.js";
import { getLatestCustomerDeliveryLocation } from "../services/deliveryTracking.service.js";
import { enqueueCustomerNotification } from "../services/customerNotification.service.js";
import { cancelShopSubOrder, OrderCancellationError } from "../services/orderCancellation.service.js";
import { notifyPlacedOrderShops } from "../services/orderNotification.service.js";



// =========================================================================
// 📡 GLOBAL COMPATIBILITY UTILITIES
// =========================================================================
const checkIfCOD = (paymentMethodString) => {
  if (!paymentMethodString) return false;
  const normalized = String(paymentMethodString).toLowerCase();
  return normalized.includes('cod') || normalized.includes('cash');
};

// Helper to determine the real total with delivery rules applied
const calculateTotalWithDeliveryRules = (subTotalAmount) => {
  const numericSubtotal = Number(subTotalAmount) || 0;
  // If the subtotal is 500 or more, delivery is free (Add 0), otherwise add 40
  return numericSubtotal >= 500 ? numericSubtotal : numericSubtotal + 40;
};

export const validateCityCart = async (req, res) => {
  try {
    const { items, selectedCity, deliveryAddress } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: "Cart is empty." });
    }
    if (!selectedCity || !String(selectedCity).trim()) {
      return res.status(400).json({ success: false, message: "Select a delivery city before ordering." });
    }
    const addressError = validateDeliveryAddress(deliveryAddress, selectedCity);
    if (addressError) return res.status(400).json({ success: false, message: addressError });
    const cart = await loadValidatedOrderCart(items, selectedCity);
    if (cart.error) return res.status(400).json({ success: false, message: cart.error });
    const { pricing } = buildOrderAmounts(cart);
    return res.status(200).json({ success: true, pricing });
  } catch (error) {
    logger.error("Cart city validation failed", { error });
    return res.status(500).json({ success: false, message: "Could not validate the cart city." });
  }
};

// ==========================================
// 3. PLACE ORDER (COD REUSE ROUTINE)
// ==========================================
export const placeOrder = async (req, res) => {
  try {
    const { items, paymentMethod, deliveryAddress, selectedCity } = req.body;
    const userId = req.user?._id;
    if (!userId) return res.status(401).json({ success: false, message: "User session not authenticated." });
    if (!["COD", "Cash on Delivery"].includes(paymentMethod)) {
      return res.status(400).json({ success: false, code: "ONLINE_CHECKOUT_REQUIRED", message: "Online orders must use the verified payment checkout flow." });
    }
    const addressError = validateDeliveryAddress(deliveryAddress, selectedCity);
    if (addressError) return res.status(400).json({ success: false, message: addressError });
    const cart = await loadValidatedOrderCart(items, selectedCity);
    if (cart.error) return res.status(400).json({ success: false, message: cart.error });
    const { pricing, items: normalizedItems, shopOrders } = buildOrderAmounts(cart);
    const amountPaise = Math.round(pricing.total * 100);
    if (!Number.isSafeInteger(amountPaise) || amountPaise < 1) return res.status(400).json({ success: false, message: "Order total must be greater than zero." });
    const storedAddress = toStoredDeliveryAddress(deliveryAddress);
    const requestHash = crypto.createHash("sha256").update(JSON.stringify({
      items: normalizedItems,
      selectedCity: String(selectedCity).trim().toLowerCase(),
      deliveryAddress: storedAddress,
      paymentMethod: "COD",
    })).digest("hex");
    const result = await createCODOrder({
      userId,
      idempotencyKey: req.get("Idempotency-Key") || req.body.idempotencyKey,
      requestHash,
      orderFields: {
        paymentMethod: "COD",
        paymentStatus: "CollectionPending",
        paymentProvider: "cash_on_delivery",
        shopNotificationsStatus: "pending",
        paymentCurrency: "INR",
        paymentAmountPaise: amountPaise,
        fulfillmentStatus: "Pending",
        deliveryAddress: storedAddress,
        shopOrders,
        items: normalizedItems,
        totalAmount: pricing.total,
      },
    });
    const io = req.app.get("io");
    try { await notifyPlacedOrderShops({ orderId: result.order._id, io }); }
    catch (error) { logger.error("COD shop order notification queued for retry", { event: "order.notification.failed", orderId: String(result.order._id), errorCode: String(error.code || error.name) }); }
    const populatedOrder = await Order.findById(result.order._id)
      .populate("user", "fullName email mobile")
      .populate({ path: "shopOrders.shop", select: "name image address" })
      .populate({ path: "shopOrders.shopOrderItems.item", select: "name price image" });
    return res.status(201).json({ success: true, message: "Cash on delivery order placed successfully.", paymentStatus: "CollectionPending", orders: [populatedOrder] });
  } catch (error) {
    if (error instanceof PaymentServiceError) return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    logger.error("COD order placement failed", { event: "order.cod.create.failed", error });
    return res.status(500).json({ success: false, message: "Could not place the cash on delivery order." });
  }
};

// 4. GET USER ORDERS
// ==========================================
export const getUserOrders = async (req, res) => {
  try {
    const userId = req.user?._id;
    if (!userId) return res.status(401).json({ success: false, message: "User session not authenticated." });

    const rawOrders = await Order.find(customerOrderFilter(userId))
      .populate({ path: "shopOrders.shop", select: "name image address text city" })
      .populate({ path: "shopOrders.shopOrderItems.item", select: "name image price" })
      .sort({ createdAt: -1 })
      .lean();

    const assignmentOrders = rawOrders
      .filter((order) => order.shopOrders?.some((subOrder) => subOrder.status === "Out for Delivery"))
      .map((order) => order._id);
    const assignments = assignmentOrders.length
      ? await DeliveryAssignment.find({ order: { $in: assignmentOrders } }).select("order shopOrderId status assignedTo broadcastStatus broadcasted").lean()
      : [];
    const assignmentBySubOrder = new Map(assignments.map((assignment) => [`${assignment.order}:${assignment.shopOrderId}`, assignment]));
    rawOrders.forEach((order) => order.shopOrders?.forEach((subOrder) => {
      const assignment = assignmentBySubOrder.get(`${order._id}:${subOrder._id}`);
      const ordinaryEligible = ["Pending", "Accepted", "Preparing", "Ready for pickup"].includes(subOrder.status);
      const broadcastOnly = subOrder.status === "Out for Delivery" && assignment?.status === "broadcasted"
        && assignment.broadcastStatus === "sent" && assignment.broadcasted?.length > 0 && !assignment.assignedTo;
      subOrder.customerCancellationEligible = ordinaryEligible || broadcastOnly;
      subOrder.cancellationChargePercentage = ["Accepted", "Preparing", "Ready for pickup"].includes(subOrder.status) || broadcastOnly ? 50 : 0;
    }));

    const driverIds = [];
    rawOrders.forEach(order => {
      order.shopOrders?.forEach(sub => { if (sub.deliveryBoy) driverIds.push(sub.deliveryBoy.toString()); });
    });

    const drivers = await User.find({ _id: { $in: driverIds } }).select("fullName name email phone role").lean();
    const driverMap = {};
    drivers.forEach(d => { driverMap[d._id.toString()] = d; });

    const processedOrders = rawOrders.map(order => {
      if (order.shopOrders) {
        order.shopOrders = order.shopOrders.map(sub => {
          sub.deliveryBoy = (sub.deliveryBoy && driverMap[sub.deliveryBoy.toString()]) ? driverMap[sub.deliveryBoy.toString()] : null;
          return sub;
        });
      }
      return order;
    });

    return res.status(200).json({ success: true, orders: processedOrders });
  } catch (error) {
    logger.error("User order history lookup failed", { error });
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const getDeliveryTrackingLocation = async (req, res) => {
  try {
    const result = await getLatestCustomerDeliveryLocation({
      customerId: req.user?._id,
      masterOrderId: req.params.masterOrderId,
      subOrderId: req.params.subOrderId,
    });
    if (result.notFound) return res.status(404).json({ success: false, message: "Order not found for this customer." });
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    logger.error("Delivery tracking location lookup failed", { event: "delivery.tracking.lookup_failed", error });
    return res.status(500).json({ success: false, message: "Could not retrieve delivery tracking location." });
  }
};

// =========================================================
// 5. GET OWNER SHOP ORDERS (ROBUST SYNCED TRANSLATION)
// =========================================================
export const getOwnerShopOrders = async (req, res) => {
  try {
    const ownerId = req.user?._id;
    if (!ownerId) return res.status(401).json({ success: false, message: "Unauthorized." });

    const orders = await Order.find({ "shopOrders.owner": ownerId })
      .populate("user", "fullName name email phone")
      .populate({ path: "shopOrders.shop", select: "name image address" })
      .populate({ path: "shopOrders.shopOrderItems.item", select: "name image price" });

    const structuredOrders = [];

    orders.forEach((masterOrder) => {
      masterOrder.shopOrders.forEach((subOrder) => {
        if (subOrder.owner && subOrder.owner.toString() === ownerId.toString()) {
          
          const isCOD = checkIfCOD(masterOrder.paymentMethod);
          
          structuredOrders.push({
            masterOrderId: masterOrder._id,
            subOrderId: subOrder._id,
            customer: masterOrder.user,
            deliveryAddress: masterOrder.deliveryAddress,
            paymentMethod: isCOD ? "Cash on Delivery" : "Online Payment",
            paymentStatus: masterOrder.paymentStatus || "Pending",
            status: subOrder.status || "Pending",
            deliveryBoy: subOrder.deliveryBoy || null,
            shop: subOrder.shop,
            items: subOrder.shopOrderItems,
            subTotal: subOrder.subTotal,
            totalWithDelivery: calculateTotalWithDeliveryRules(subOrder.subTotal), 
            createdAt: masterOrder.createdAt
          });
        }
      });
    });

    structuredOrders.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return res.status(200).json({ success: true, orders: structuredOrders });
  } catch (error) {
    logger.error("Owner order history lookup failed", { error });
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// 6. UPDATE SUB-ORDER STATUS & DRIVER DISPATCH
// ==========================================
export const updateSubOrderStatus = async (req, res) => {
  try {
    const { masterOrderId, subOrderId, status } = req.body;
    
    const allowedMerchantStatuses = ["Accepted", "Preparing", "Ready for pickup", "Out for Delivery"];
    if (!allowedMerchantStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Action Denied: shops can only accept, prepare, mark ready, or dispatch an order."
      });
    }

    const currentOrder = await Order.findOne(ownedSubOrderFilter(masterOrderId, subOrderId, req.user._id))
      .populate({ path: "shopOrders.shop", select: "name" });
    if (!currentOrder) return res.status(404).json({ success: false, message: "Order element not found for your shop." });
    const currentSubOrder = currentOrder.shopOrders.id(subOrderId);
    if (!canAdvanceShopOrder(currentSubOrder?.status, status)) return res.status(400).json({ success: false, message: "Invalid order status transition." });

    if (status === "Out for Delivery") {
      const eligibility = await checkDeliveryDispatchEligibility(currentOrder);
      if (!eligibility.eligible) {
        return res.status(409).json({
          success: false,
          code: "ORDER_NOT_ELIGIBLE_FOR_DISPATCH",
          message: eligibility.message,
        });
      }
    }

    let updatedMasterOrder;
    let dispatchAssignment;
    if (status === "Out for Delivery") {
      const result = await dispatchShopOrder({
        masterOrderId, subOrderId, ownerId: req.user._id, currentStatus: currentSubOrder.status,
        paymentMethod: currentOrder.paymentMethod, paymentStatus: currentOrder.paymentStatus,
        successfulPayment: currentOrder.successfulPayment, successfulPaymentTransaction: currentOrder.successfulPaymentTransaction,
      });
      updatedMasterOrder = result.order;
      dispatchAssignment = result.assignment;
    } else {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
      updatedMasterOrder = await Order.findOneAndUpdate(
        ownedSubOrderFilter(masterOrderId, subOrderId, req.user._id, currentSubOrder.status),
        { $set: { "shopOrders.$.status": status } }, { returnDocument: 'after', session }
      ).populate("user", "fullName email phone").populate({ path: "shopOrders.shop", select: "name" });
          if (!updatedMasterOrder) throw Object.assign(new Error("Order element not found."), { statusCode: 404 });
          const updatedSubOrder = updatedMasterOrder.shopOrders.id(subOrderId);
          if (status === "Preparing") {
            const shopName = updatedSubOrder.shop?.name || "The shop";
            await enqueueCustomerNotification({ order: updatedMasterOrder, subOrder: updatedSubOrder, eventKey: `order:${updatedMasterOrder._id}:sub:${updatedSubOrder._id}:status:Preparing`, type: "order_preparing", title: "Your order is being prepared", message: `${shopName} is preparing your order.`, metadata: { masterOrderId: String(updatedMasterOrder._id), subOrderId: String(updatedSubOrder._id), shopName }, session });
          }
        });
      } finally { await session.endSession(); }
    }

    if (!updatedMasterOrder) return res.status(404).json({ success: false, message: "Order element not found." });

    const subOrder = updatedMasterOrder.shopOrders.id(subOrderId);
    if (!subOrder) return res.status(404).json({ success: false, message: "Sub-order details not found." });

    // ========================================================
    // 📡 FIXED REAL-TIME BROADCAST FOR INTERMEDIATE STATUSES
    // ========================================================
    const io = req.app.get("io");
    if (io) {
      const customerIdStr = updatedMasterOrder.user?._id?.toString() || updatedMasterOrder.user?.toString();
      
      if (customerIdStr) {
        const isCOD = checkIfCOD(updatedMasterOrder.paymentMethod);
        const resolvedMethod = isCOD ? "Cash on Delivery" : "Online Payment";

        const socketPayload = {
          masterOrderId: updatedMasterOrder._id.toString(),
          subOrderId: subOrderId.toString(),
          status: status,       
          newStatus: status,    
          orderStatus: status,  
          deliveryBoy: subOrder.deliveryBoy || null, 
          paymentMethod: resolvedMethod
        };

        // Emit to both potential room strings to eliminate namespace problems
        io.to(customerIdStr).emit("orderStatusUpdated", socketPayload);
        io.to(subOrderId.toString()).emit("orderStatusUpdated", socketPayload);
        if (subOrder.owner) io.to(subOrder.owner.toString()).emit("orderStatusUpdated", socketPayload);

        logger.debug("Order status event broadcast", { status });
      }
    }

    // ========================================================
    // 🚏 DRIVER DISPATCH MANAGEMENT SYSTEM (Out for Delivery)
    // ========================================================
    let dispatchSent = true;
    if (dispatchAssignment) {
      try { dispatchSent = await broadcastPendingAssignment({ assignmentId: dispatchAssignment._id, io }); }
      catch (error) {
        dispatchSent = false;
        logger.warn("Delivery broadcast deferred to recovery worker", { event: "delivery.assignment.broadcast_deferred", assignmentId: String(dispatchAssignment._id), errorCode: String(error.code || error.name) });
      }
    }

    return res.status(200).json({ success: true, message: dispatchAssignment && !dispatchSent ? "Order dispatched; delivery notifications are queued for background retry." : "Status updated successfully!", status: subOrder.status, dispatchPending: Boolean(dispatchAssignment && !dispatchSent), assignmentId: dispatchAssignment?._id?.toString() || null });
  } catch (error) {
    logger.error("Order status update failed", { error });
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const cancelCustomerSubOrder = async (req, res) => {
  try {
    const result = await cancelShopSubOrder({
      masterOrderId: req.body.masterOrderId,
      subOrderId: req.body.subOrderId,
      customerId: req.user?._id,
      action: "customer",
      io: req.app.get("io"),
    });
    return res.status(200).json({ success: true, message: "Shop order cancelled.", cancellation: {
      status: result.refundStatus,
      originalAmountPaise: result.originalAmountPaise,
      foodSubtotalPaise: result.foodSubtotalPaise,
      allocatedDeliveryFeePaise: result.allocatedDeliveryFeePaise,
      cancellationChargePaise: result.cancellationChargePaise,
      refundAmountPaise: result.refundAmountPaise,
      ...(result.idempotencyKey ? { idempotencyKey: result.idempotencyKey } : {}),
    } });
  } catch (error) {
    if (error instanceof OrderCancellationError) return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    if (error.code === 11000) return res.status(409).json({ success: false, code: "ORDER_STATE_CHANGED", message: "This shop order was already changed. Refresh your order and try again." });
    logger.error("Customer suborder cancellation failed", { event: "order.cancellation.failed", error });
    return res.status(500).json({ success: false, message: "Could not cancel this shop order." });
  }
};

export const rejectShopSubOrder = async (req, res) => {
  try {
    const result = await cancelShopSubOrder({
      masterOrderId: req.body.masterOrderId,
      subOrderId: req.body.subOrderId,
      ownerId: req.user?._id,
      action: "owner",
      io: req.app.get("io"),
    });
    return res.status(200).json({ success: true, message: "Pending order rejected.", cancellation: {
      status: result.refundStatus,
      originalAmountPaise: result.originalAmountPaise,
      foodSubtotalPaise: result.foodSubtotalPaise,
      allocatedDeliveryFeePaise: result.allocatedDeliveryFeePaise,
      refundAmountPaise: result.refundAmountPaise,
      cancellationChargePaise: 0,
    } });
  } catch (error) {
    if (error instanceof OrderCancellationError) return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    if (error.code === 11000) return res.status(409).json({ success: false, code: "ORDER_STATE_CHANGED", message: "This shop order was already changed. Refresh your order and try again." });
    logger.error("Shop suborder rejection failed", { event: "order.rejection.failed", error });
    return res.status(500).json({ success: false, message: "Could not reject this shop order." });
  }
};

// ==========================================
// 7. GET AVAILABLE JOBS FOR DELIVERY BOYS
// ==========================================
export const getAvailableJobs = async (req, res) => {
  try {
    const rider = await User.findById(req.user._id).select("verificationStatus").lean();
    const isApprovedRider = rider?.verificationStatus === "approved";
    const assignments = isApprovedRider
      ? await DeliveryAssignment.find(availableAssignmentsFilter(req.user._id))
        .select("_id order shop shopOrderId createdAt acceptanceExpiresAt").populate({ path: "shop", select: "name address city" }).sort({ createdAt: -1 }).lean()
      : [];
    const jobs = [];
    for (const assignment of assignments) {
      const order = await Order.findOne({ _id: assignment.order, shopOrders: { $elemMatch: { _id: assignment.shopOrderId, status: "Out for Delivery", deliveryBoy: null } } })
        .select("paymentMethod deliveryAddress.city shopOrders").lean();
      const subOrder = order?.shopOrders?.find((entry) => entry._id.toString() === assignment.shopOrderId.toString());
      if (!subOrder) continue;
      const isCOD = checkIfCOD(order.paymentMethod);
      const totalWithDelivery = calculateTotalWithDeliveryRules(subOrder.subTotal);
      jobs.push({ assignmentId: assignment._id, masterOrderId: assignment.order, subOrderId: assignment.shopOrderId,
        deliveryCity: order.deliveryAddress?.city,
        acceptanceExpiresAt: assignment.acceptanceExpiresAt,
        paymentMethod: isCOD ? "COD Cash on Delivery" : "Online Prepaid Payment",
        collectionInstruction: isCOD ? "COLLECT CASH AT DOORSTEP: INR " + totalWithDelivery : "PREPAID ORDER - DO NOT COLLECT CASH",
        status: subOrder.status, shop: assignment.shop, subTotal: subOrder.subTotal, createdAt: assignment.createdAt });
    }
    let activeJob = null;
    const activeAssignment = await DeliveryAssignment.findOne({ assignedTo: req.user._id, status: "assigned" })
      .populate({ path: "shop", select: "name address" }).lean();
    if (activeAssignment) {
      const order = await Order.findOne({ _id: activeAssignment.order, shopOrders: { $elemMatch: {
        _id: activeAssignment.shopOrderId, deliveryBoy: req.user._id, status: { $in: ["Driver Assigned", "Out for Delivery"] },
      } } }).select("user paymentMethod deliveryAddress shopOrders").lean();
      const subOrder = order?.shopOrders?.find((entry) => entry._id.toString() === activeAssignment.shopOrderId.toString());
      if (subOrder) {
        const customer = await User.findById(order.user).select("fullName email mobile").lean();
        activeJob = {
          assignmentId: activeAssignment._id.toString(), masterOrderId: activeAssignment.order.toString(),
          subOrderId: activeAssignment.shopOrderId.toString(), deliveryAddress: order.deliveryAddress,
          customer: customer ? { fullName: customer.fullName, email: customer.email, mobile: customer.mobile } : null,
          paymentMethod: order.paymentMethod, shopName: activeAssignment.shop?.name,
          shopAddress: activeAssignment.shop?.address, subTotal: subOrder.subTotal, status: subOrder.status,
        };
      }
    }
    return res.status(200).json({ success: true, jobs, activeJob });
  } catch (error) {
    logger.error("Available delivery jobs lookup failed", { error });
    return res.status(500).json({ success: false, message: "Could not retrieve available delivery jobs." });
  }
};

// 8. RATE ITEM
// ==========================================
export const rateItem = async (req, res) => {
  try {
    const { itemId, subOrderId, rating } = req.body;
    const userId = req.user._id; 

    if (!itemId || !subOrderId || !rating) {
      return res.status(400).json({ 
        success: false, 
        message: "Missing required rating parameters (itemId, subOrderId, rating)." 
      });
    }

    if (rating < 1 || rating > 5) {
      return res.status(400).json({ 
        success: false, 
        message: "Rating scale must fall between 1 and 5 stars." 
      });
    }

    const eligibleOrder = await Order.findOne(customerReviewOrderFilter(userId, subOrderId, itemId)).select("_id").lean();
    if (!eligibleOrder) return res.status(404).json({ success: false, message: "A delivered order containing this item was not found." });

    const existingReview = await Review.findOne({ userId, subOrderId, itemId });
    if (existingReview) {
      return res.status(400).json({
        success: false,
        message: "You have already submitted a rating for this item."
      });
    }

    const newReview = new Review({
      userId,
      itemId,
      subOrderId,
      rating
    });
    await newReview.save();

    await Order.updateOne(
      { user: userId, "shopOrders._id": subOrderId, "shopOrders.shopOrderItems.item": itemId },
      { 
        $set: { "shopOrders.$[outer].shopOrderItems.$[inner].isRated": true } 
      },
      {
        arrayFilters: [
          { "outer._id": subOrderId },
          { "inner.item": itemId }
        ]
      }
    );

    return res.status(201).json({
      success: true,
      message: "Thank you! Your rating has been successfully logged.",
      review: newReview
    });

  } catch (error) {
    logger.error("Item review registration failed", { error });
    return res.status(500).json({
      success: false,
      message: "Internal server compilation fault updating product metrics.",
      error: error.message
    });
  }
};

// ==========================================
// 9. RIDER DELIVERY HISTORY
// ==========================================
export const getRiderDeliveryHistory = async (req, res) => {
  try {
    const riderId = req.user._id; 

    const orders = await Order.find({
      "shopOrders.deliveryBoy": riderId,
      "shopOrders.status": { $in: ["Completed", "Delivered"] }
    })
    .sort({ createdAt: -1 })
    .populate("shopOrders.shop", "name image")
    .populate("shopOrders.shopOrderItems.item", "name image");

    let historyList = [];

    orders.forEach(masterOrder => {
      masterOrder.shopOrders.forEach(subOrder => {
        if (subOrder.deliveryBoy && subOrder.deliveryBoy.toString() === riderId.toString() && ["Completed", "Delivered"].includes(subOrder.status)) {
          
          const totalItemsCount = subOrder.shopOrderItems.reduce((sum, item) => sum + item.quantity, 0);
          const calculatedSubTotal = subOrder.shopOrderItems.reduce((sum, item) => sum + (item.price * item.quantity), 0);

          historyList.push({
            masterOrderId: masterOrder._id,
            subOrderId: subOrder._id,
            shopName: subOrder.shop?.name || "Partner Shop",
            shopImage: subOrder.shop?.image || "",
            items: subOrder.shopOrderItems.map(io => ({
              name: io.item?.name || "Menu Item",
              quantity: io.quantity,
              price: io.price
            })),
            itemCount: totalItemsCount,
            amount: calculatedSubTotal,
            paymentMethod: masterOrder.paymentMethod,
            deliveryAddress: masterOrder.deliveryAddress?.text || "Customer Address",
            completedAt: subOrder.updatedAt || masterOrder.updatedAt 
          });
        }
      });
    });

    return res.status(200).json({
      success: true,
      count: historyList.length,
      history: historyList
    });

  } catch (error) {
    logger.error("Rider delivery history lookup failed", { error });
    return res.status(500).json({
      success: false,
      message: "Internal configuration server error building rider analytics.",
      error: error.message
    });
  }
};

// ==========================================
// 10. AUTHENTICATED USER CONFIGS
// ==========================================
export const getCurrentUser = async (req, res) => {
  try {
    const userId = req.user?.id; 
    if (!userId) return res.status(401).json({ message: "No ID" });

    const user = await User.findById(userId).select("-password");
    if (!user) return res.status(404).json({ message: "User not found" });

    return res.status(200).json({ user }); 
  } catch (error) {
    logger.error("Legacy current-user lookup failed", { error });
    res.status(500).json({ message: error.message });
  }
}

export const updateUserLocation = async (req, res) => {
  try {
    const { lat, lon } = req.body;
    const userId = req.user?.id; 

    const user = await User.findByIdAndUpdate(userId, {
        location: {
            type: 'Point',
            coordinates: [lon, lat]
        }
    }, { returnDocument: 'after' }); 

    if (!user) {
        return res.status(400).json({ message: "user is not found" });
    }

    return res.status(200).json({ message: 'location updated' });
  } catch (error) {
    logger.error("Legacy user location update failed", { error });
    return res.status(500).json({ message: `update location error: ${error.message}` });
  }
};
