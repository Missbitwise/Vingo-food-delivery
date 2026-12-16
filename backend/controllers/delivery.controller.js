import nodemailer from "nodemailer";
import mongoose from "mongoose";
import DeliveryAssignment from "../models/deliveryAssignment.model.js";
import Order from "../models/order.model.js";
import User from "../models/user.model.js";
import logger from "../config/logger.js";
import { broadcastAssignmentClaimFilter } from "../utils/accessControl.js";
import { generateOtp, hashOtp, verifyOtpHash } from "../utils/otp.js";
import { broadcastPendingAssignment } from "../services/deliveryDispatch.service.js";
import { enqueueCustomerNotification } from "../services/customerNotification.service.js";

// ==========================================
// NODEMAILER CONFIGURATION
// ==========================================
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.EMAIL, // Aligned with your .env screenshot
    pass: process.env.PASS   // Aligned with your .env screenshot
  }
});

// ==========================================
// 1. ACCEPT DELIVERY JOB
// ==========================================
export const acceptDeliveryJob = async (req, res) => {
  try {
    const { assignmentId } = req.body;
    const driverId = req.user?._id; 

    if (!driverId) {
      return res.status(401).json({ success: false, message: "Unauthorized: Driver session missing." });
    }

    const session = await mongoose.startSession();
    let assignment;
    let updatedOrder;
    try {
      await session.withTransaction(async () => {
        const existingActive = await DeliveryAssignment.findOne({ assignedTo: driverId, status: "assigned", _id: { $ne: assignmentId } }).session(session);
        if (existingActive) {
          const error = new Error("You already have an active delivery assignment.");
          error.statusCode = 409;
          throw error;
        }
        // This conditional write preserves rider membership/status checks and
        // allows only one transaction to claim the broadcast assignment.
        assignment = await DeliveryAssignment.findOneAndUpdate(
          broadcastAssignmentClaimFilter(assignmentId, driverId),
          { $set: { assignedTo: driverId, status: "assigned", acceptedAt: new Date(), riderLastSeenAt: new Date() } },
          { returnDocument: "after", session }
        );

        if (!assignment) {
          const error = new Error("Delivery offer expired or is no longer available to you.");
          error.statusCode = 409;
          throw error;
        }

        // Updating the rider document serializes acceptance across different
        // assignments; a transaction retry sees the occupied lock.
        const riderLock = await User.findOneAndUpdate(
          { _id: driverId, role: { $in: [/^delivery$/i, /^deliveryboy$/i] }, verificationStatus: "approved", $or: [{ activeDeliveryAssignment: null }, { activeDeliveryAssignment: { $exists: false } }] },
          { $set: { activeDeliveryAssignment: assignmentId } },
          { returnDocument: "after", session },
        );
        if (!riderLock) {
          const error = new Error("You already have an active delivery assignment.");
          error.statusCode = 409;
          throw error;
        }

        updatedOrder = await Order.findOneAndUpdate(
          { _id: assignment.order, "shopOrders._id": assignment.shopOrderId },
          {
            $set: {
              "shopOrders.$.status": "Driver Assigned",
              "shopOrders.$.deliveryBoy": driverId,
            },
          },
          { returnDocument: "after", session }
        ).lean();

        if (!updatedOrder) {
          const error = new Error("Order tracking context not found.");
          error.statusCode = 404;
          throw error;
        }
        const acceptedSubOrder = updatedOrder.shopOrders.find((sub) => String(sub._id) === String(assignment.shopOrderId));
        const assignmentChanged = Number(assignment.reassignmentCount || 0) > 0;
        await enqueueCustomerNotification({ order: updatedOrder, subOrder: acceptedSubOrder, eventKey: `order:${updatedOrder._id}:sub:${assignment.shopOrderId}:rider:${driverId}:assigned`, type: assignmentChanged ? "rider_assignment_changed" : "rider_assigned", title: assignmentChanged ? "New delivery partner assigned" : "Delivery partner assigned", message: assignmentChanged ? "A replacement delivery partner has accepted your order." : "A delivery partner has accepted your order.", session });
      });
    } finally {
      await session.endSession();
    }

    // Read shop details after commit. No event is emitted until both writes
    // have committed successfully.
    await assignment.populate("shop", "name address");
    logger.info("Delivery job accepted", { event: "delivery.assignment.accepted" });

    const driverProfile = await User.findById(driverId).select("fullName role").lean();
    const customer = await User.findById(updatedOrder.user).select("fullName email mobile").lean();

    const formattedAssignment = {
      assignmentId: assignment._id.toString(),
      orderId: assignment.order.toString(),
      shopOrderId: assignment.shopOrderId.toString(),
      shopName: assignment.shop?.name || "Partner Store",
      shopAddress: assignment.shop?.address || "Address details missing",
      deliveryAddress: updatedOrder.deliveryAddress,
      customer,
      subTotal: updatedOrder.shopOrders.find(
        (sub) => sub._id.toString() === assignment.shopOrderId.toString()
      )?.subTotal || 0,
      status: assignment.status,
      paymentMethod: updatedOrder.paymentMethod || "COD", 
      shop: {
        name: assignment.shop?.name || "Partner Store",
        address: assignment.shop?.address || "Address details missing"
      }
    };

    const io = req.app.get("io");
    if (io) {
      if (assignment.broadcasted && Array.isArray(assignment.broadcasted)) {
        assignment.broadcasted.forEach(notifiedDriverId => {
          if (notifiedDriverId.toString() !== driverId.toString()) {
            io.to(notifiedDriverId.toString()).emit("removeDeliveryJobCard", { assignmentId: assignment._id.toString(), reason: "accepted" });
          }
        });
      }

      // 🌟 FIX: We are explicitly forwarding the paymentMethod configuration parameters down to the user live window hook
      const userTargetRoomId = updatedOrder.user.toString();
      io.to(userTargetRoomId).emit("orderStatusUpdated", {
        masterOrderId: updatedOrder._id.toString(),
        subOrderId: assignment.shopOrderId.toString(),
        newStatus: "Driver Assigned",
        deliveryBoy: driverProfile,
        paymentMethod: updatedOrder.paymentMethod || "Prepaid" 
      });
      const ownerId = updatedOrder.shopOrders.find((sub) => String(sub._id) === String(assignment.shopOrderId))?.owner;
      if (ownerId) io.to(String(ownerId)).emit("deliveryAssignmentAssigned", {
        assignmentId: String(assignment._id),
        masterOrderId: String(updatedOrder._id),
        subOrderId: String(assignment.shopOrderId),
        riderId: String(driverId),
        status: "assigned",
      });
    }

    return res.status(200).json({ 
      success: true, 
      message: "Job accepted successfully!", 
      assignment: formattedAssignment 
    });

  } catch (error) {
    if (error.statusCode) {
      if (error.statusCode === 404) logger.warn("Delivery job acceptance failed: assignment or order context not found");
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    logger.error("Delivery job acceptance failed unexpectedly", { error });
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const rejectDeliveryJob = async (req, res) => {
  try {
    const riderId = req.user?._id;
    const { assignmentId } = req.body;
    const assignment = await DeliveryAssignment.findOneAndUpdate(
      { _id: assignmentId, status: "broadcasted", broadcastStatus: "sent", assignedTo: null, broadcasted: riderId, declinedRiders: { $ne: riderId }, acceptanceExpiresAt: { $gt: new Date() } },
      { $pull: { broadcasted: riderId }, $addToSet: { declinedRiders: riderId } },
      { returnDocument: "after" },
    );
    if (!assignment) {
      const alreadyDeclined = await DeliveryAssignment.exists({ _id: assignmentId, status: "broadcasted", declinedRiders: riderId });
      if (alreadyDeclined) return res.status(200).json({ success: true, alreadyRejected: true });
      return res.status(404).json({ success: false, message: "This delivery offer is no longer available to you." });
    }
    const io = req.app.get("io");
    if (io) io.to(String(riderId)).emit("removeDeliveryJobCard", { assignmentId: String(assignment._id), reason: "rejected" });
    if (assignment.broadcasted?.length === 0) {
      await DeliveryAssignment.updateOne(
        { _id: assignment._id, status: "broadcasted", broadcastStatus: "sent", broadcasted: { $size: 0 } },
        { $set: { broadcastStatus: "pending", nextDispatchAt: new Date() }, $unset: { acceptanceExpiresAt: 1 } },
      );
      if (io) {
        try { await broadcastPendingAssignment({ assignmentId: assignment._id, io }); }
        catch (error) { logger.warn("Rejected delivery offer redispatch deferred to worker", { event: "delivery.assignment.broadcast_deferred", errorCode: String(error.code || error.name) }); }
      }
    }
    return res.status(200).json({ success: true, message: "Delivery offer rejected." });
  } catch (error) {
    logger.error("Delivery rejection failed", { error });
    return res.status(500).json({ success: false, message: "Could not reject delivery offer." });
  }
};

export const releaseDeliveryJob = async (_req, res) => {
  return res.status(403).json({
    success: false,
    code: "RIDER_RELEASE_FORBIDDEN",
    message: "Accepted deliveries cannot be voluntarily released. Automatic recovery handles rider disconnections.",
  });
};
// 2. INITIATE DROP-OFF (GENERATE & SEND OTP EMAIL)
// ==========================================
export const sendDeliveryOTP = async (req, res) => {
  try {
    const assignmentId = req.body.assignmentId || req.body._id;
    const driverId = req.user?._id;

    const assignment = await DeliveryAssignment.findById(assignmentId);
    if (!assignment) {
      return res.status(404).json({ success: false, message: "Assignment details not found." });
    }

    if (assignment.assignedTo?.toString() !== driverId?.toString()) {
      return res.status(403).json({ success: false, message: "Access denied. You are not the assigned rider." });
    }

    const order = await Order.findById(assignment.order).populate("user", "email name");
    if (!order) {
      return res.status(404).json({ success: false, message: "Master order record not found." });
    }

    const shopOrder = order.shopOrders.id(assignment.shopOrderId);
    if (!shopOrder) {
      return res.status(404).json({ success: false, message: "Shop order subset layout not found." });
    }
    if (assignment.status !== "assigned" || !["Driver Assigned", "Out for Delivery"].includes(shopOrder.status)) {
      return res.status(409).json({ success: false, message: "Delivery code can only be sent for an active assigned delivery." });
    }

    const generatedOTP = generateOtp();
    
    shopOrder.deliveryOTP = hashOtp(generatedOTP);
    shopOrder.deliveryOTPAttempts = 0;
    shopOrder.deliveryOTPExpires = new Date(Date.now() + 10 * 60 * 1000);
    await order.save();

    const mailOptions = {
      from: `"Food Delivery App" <${process.env.EMAIL}>`,
      to: order.user.email,
      subject: `🔒 Secure Verification PIN for Order #${order._id.toString().slice(-6)}`,
      html: `
        <div style="font-family: sans-serif; padding: 24px; max-width: 480px; border: 1px solid #f2f2f2; border-radius: 24px; margin: 0 auto;">
          <h2 style="color: #ff4d2d; margin-top: 0;">Your delivery has arrived!</h2>
          <p style="color: #4a4a4a; font-size: 14px;">Hello <strong>${order.user.name || 'Customer'}</strong>,</p>
          <p style="color: #4a4a4a; font-size: 14px; line-height: 1.5;">The rider is currently at your doorstep. To pick up your items securely, share this verification pin directly with them:</p>
          <div style="background: #fff3f0; padding: 18px; text-align: center; font-size: 32px; font-weight: 900; letter-spacing: 6px; color: #ff4d2d; margin: 24px 0; border-radius: 16px; border: 1px dashed rgba(229,77,45,0.2);">
            ${generatedOTP}
          </div>
          <p style="font-size: 11px; color: #a0a0a0; margin-bottom: 0;">This pin is highly time-sensitive and expires in 10 minutes. For your safety, do not share it over phone calls or messaging apps.</p>
        </div>
      `
    };

    await transporter.sendMail(mailOptions);
    logger.info("Delivery OTP email sent", { event: "delivery.otp.sent" });
    return res.status(200).json({ success: true, message: "Verification PIN successfully dispatched to the user's email box." });

  } catch (error) {
    logger.error("Delivery OTP email flow failed", { error });
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// 3. VERIFY OTP AND SECURELY COMPLETE RUN
// ==========================================
export const verifyDeliveryOTP = async (req, res) => {
  try {
    const assignmentId = req.body.assignmentId || req.body._id;
    const { inputOTP } = req.body; 
    const driverId = req.user?._id;

    const assignment = await DeliveryAssignment.findById(assignmentId);
    if (!assignment) {
      return res.status(404).json({ success: false, message: "Assignment context not found." });
    }

    if (assignment.assignedTo?.toString() !== driverId?.toString()) {
      return res.status(403).json({ success: false, message: "Unauthorized run update access." });
    }

    const order = await Order.findById(assignment.order);
    if (!order) {
      return res.status(404).json({ success: false, message: "Master order context not found." });
    }

    const shopOrder = order.shopOrders.id(assignment.shopOrderId);
    if (!shopOrder) {
      return res.status(404).json({ success: false, message: "Sub-order link missing." });
    }

    const now = new Date();
    if (!shopOrder.deliveryOTP || !shopOrder.deliveryOTPExpires || now >= new Date(shopOrder.deliveryOTPExpires)) {
      return res.status(400).json({ success: false, message: "The verification code has expired. Please hit 'Resend Code'." });
    }
    if (Number(shopOrder.deliveryOTPAttempts || 0) >= 5) {
      return res.status(429).json({ success: false, message: "Too many verification attempts. Ask the customer to request a new code." });
    }
    if (!verifyOtpHash(inputOTP, shopOrder.deliveryOTP)) {
      const counted = await Order.updateOne(
        { _id: order._id, shopOrders: { $elemMatch: { _id: assignment.shopOrderId, deliveryBoy: driverId, deliveryOTP: shopOrder.deliveryOTP, deliveryOTPExpires: { $gt: now }, $or: [{ deliveryOTPAttempts: { $lt: 5 } }, { deliveryOTPAttempts: { $exists: false } }] } } },
        { $inc: { "shopOrders.$.deliveryOTPAttempts": 1 } },
      );
      const attempts = Number(shopOrder.deliveryOTPAttempts || 0) + (counted.modifiedCount ? 1 : 0);
      return res.status(attempts >= 5 ? 429 : 400).json({ success: false, message: attempts >= 5 ? "Too many verification attempts. Ask the customer to request a new code." : "Invalid verification code entered. Please ask customer to re-check." });
    }

    let completedOrder;
    const completionTime = new Date();
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const activeAssignment = await DeliveryAssignment.findOne({
          _id: assignment._id,
          assignedTo: driverId,
          status: "assigned",
        }).session(session);
        if (!activeAssignment) {
          const error = new Error("Delivery assignment is no longer active.");
          error.statusCode = 409;
          throw error;
        }

        const currentOrder = await Order.findById(activeAssignment.order).session(session);
        if (!currentOrder) {
          const error = new Error("Master order context not found.");
          error.statusCode = 404;
          throw error;
        }
        const currentSubOrder = currentOrder.shopOrders.id(activeAssignment.shopOrderId);
        if (!currentSubOrder) {
          const error = new Error("Sub-order link missing.");
          error.statusCode = 404;
          throw error;
        }
        if (!currentSubOrder.deliveryOTP || !currentSubOrder.deliveryOTPExpires
            || completionTime >= new Date(currentSubOrder.deliveryOTPExpires)) {
          const error = new Error("The verification code has expired. Please hit 'Resend Code'.");
          error.statusCode = 400;
          throw error;
        }
        if (Number(currentSubOrder.deliveryOTPAttempts || 0) >= 5) {
          const error = new Error("Too many verification attempts. Ask the customer to request a new code.");
          error.statusCode = 429;
          throw error;
        }
        if (!verifyOtpHash(inputOTP, currentSubOrder.deliveryOTP)) {
          const error = new Error("Delivery code is expired, already used, or no longer valid for this assignment.");
          error.statusCode = 400;
          throw error;
        }

        completedOrder = await Order.findOneAndUpdate(
          { _id: activeAssignment.order, shopOrders: { $elemMatch: {
            _id: activeAssignment.shopOrderId,
            deliveryBoy: driverId,
            deliveryOTP: currentSubOrder.deliveryOTP,
            deliveryOTPExpires: { $gt: completionTime },
            $or: [{ deliveryOTPAttempts: { $lt: 5 } }, { deliveryOTPAttempts: { $exists: false } }],
            status: { $in: ["Driver Assigned", "Out for Delivery"] },
          } } },
          { $set: { "shopOrders.$.status": "Delivered" }, $unset: {
            "shopOrders.$.deliveryOTP": 1,
            "shopOrders.$.deliveryOTPExpires": 1,
            "shopOrders.$.deliveryOTPAttempts": 1,
          } },
          { returnDocument: "after", session },
        ).lean();
        if (!completedOrder) {
          const error = new Error("Delivery code is expired, already used, or no longer valid for this assignment.");
          error.statusCode = 400;
          throw error;
        }

        const completedAssignment = await DeliveryAssignment.findOneAndUpdate(
          { _id: activeAssignment._id, assignedTo: driverId, status: "assigned" },
          { $set: { status: "completed", completedAt: completionTime }, $unset: { location: 1, riderLastSeenAt: 1, broadcastLeaseId: 1, broadcastLeaseExpiresAt: 1 } },
          { returnDocument: "after", session },
        );
        if (!completedAssignment) {
          const error = new Error("Delivery assignment is no longer active.");
          error.statusCode = 409;
          throw error;
        }
        await User.updateOne(
          { _id: driverId, activeDeliveryAssignment: activeAssignment._id },
          { $unset: { activeDeliveryAssignment: 1 } },
          { session },
        );
        if (completedOrder?.shopOrders) {
          const deliveredSubOrder = completedOrder.shopOrders.find((entry) => String(entry._id) === String(activeAssignment.shopOrderId));
          await enqueueCustomerNotification({ order: completedOrder, subOrder: deliveredSubOrder, eventKey: `order:${completedOrder._id}:sub:${activeAssignment.shopOrderId}:delivered`, type: "order_delivered", title: "Order delivered", message: "Your order was successfully delivered. Thank you for choosing Vingo!", emailImportant: true, session });
        }
      });
    } finally {
      await session.endSession();
    }
    logger.info("Delivery OTP verified and order completed", { event: "delivery.otp.verified" });

    // 🌟 FIX: Forward the event down along the room with payment method to keep the screen in lockstep tracking consistency
    const io = req.app.get("io");
    if (io) {
      const userTargetRoomId = completedOrder.user.toString();
      const trackingRoom = `delivery_tracking:${assignment._id}`;
      io.to(trackingRoom).emit("riderLocationStopped", { assignmentId: assignment._id.toString(), subOrderId: assignment.shopOrderId.toString(), reason: "completed" });
      if (io.in) io.in(trackingRoom).socketsLeave(trackingRoom);
      io.to(userTargetRoomId).emit("orderStatusUpdated", {
        masterOrderId: completedOrder._id.toString(),
        subOrderId: assignment.shopOrderId.toString(),
        newStatus: "Delivered",
        paymentMethod: order.paymentMethod || "Prepaid"
      });
    }

    return res.status(200).json({ success: true, message: "Order completed successfully!" });

  } catch (error) {
    if (error.statusCode) {
      if (error.statusCode === 409) logger.warn("Delivery completion rejected: assignment is no longer active");
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    logger.error("Delivery OTP verification failed unexpectedly", { error });
    return res.status(500).json({ success: false, message: error.message });
  }
};
