import mongoose from "mongoose";
import Order from "../models/order.model.js";
import User from "../models/user.model.js";
import Shop from "../models/shop.model.js";
import DeliveryAssignment from "../models/deliveryAssignment.model.js";
import { ownedSubOrderFilter } from "../utils/accessControl.js";
import logger from "../config/logger.js";
import { enqueueCustomerNotification } from "./customerNotification.service.js";

const riderFilter = { role: { $in: [/^delivery$/i, /^deliveryboy$/i] }, verificationStatus: "approved" };
const id = (value) => String(value?._id || value);
const ACCEPTANCE_WINDOW_MS = (() => {
  const value = Number(process.env.DELIVERY_ASSIGNMENT_ACCEPTANCE_WINDOW_MS || 60_000);
  return Number.isFinite(value) && value >= 10_000 && value <= 15 * 60_000 ? value : 60_000;
})();
const dispatchBackoffMs = (attempt) => Math.min(15_000 * (2 ** Math.min(Number(attempt) || 0, 5)), 8 * 60_000);
export const findEligibleRiders = async (UserModel, declined, io) => {
  const riders = await UserModel.find({
    ...riderFilter,
    _id: { $nin: declined },
    $or: [{ activeDeliveryAssignment: null }, { activeDeliveryAssignment: { $exists: false } }],
  }).select("_id").lean();
  const rooms = io?.sockets?.adapter?.rooms;
  return riders.map((rider) => id(rider._id)).filter((riderId) => !rooms || rooms.has(riderId));
};

export const dispatchShopOrder = async ({ masterOrderId, subOrderId, ownerId, currentStatus, paymentMethod, paymentStatus, successfulPayment, successfulPaymentTransaction }, { OrderModel = Order, AssignmentModel = DeliveryAssignment, UserModel = User } = {}) => {
  const session = await mongoose.startSession();
  let assignment;
  try {
    await session.withTransaction(async () => {
      const filter = ownedSubOrderFilter(masterOrderId, subOrderId, ownerId, currentStatus);
      filter.paymentMethod = paymentMethod;
      filter.paymentStatus = paymentStatus;
      if (paymentMethod === "Online") {
        filter.successfulPayment = successfulPayment;
        filter.successfulPaymentTransaction = successfulPaymentTransaction;
      }
      const updated = await OrderModel.findOneAndUpdate(filter, { $set: { "shopOrders.$.status": "Out for Delivery" } }, { returnDocument: "after", session });
      if (!updated) throw Object.assign(new Error("Order changed before dispatch could be committed."), { code: "DISPATCH_CONFLICT" });
      const subOrder = updated.shopOrders.id(subOrderId);
      const fields = { order: updated._id, shop: subOrder.shop, shopOrderId: subOrder._id, broadcasted: [], declinedRiders: [], status: "broadcasted", broadcastStatus: "pending", nextDispatchAt: new Date() };
      const created = new AssignmentModel(fields);
      await created.save({ session });
      await enqueueCustomerNotification({ order: updated, subOrder, eventKey: `order:${updated._id}:sub:${subOrder._id}:status:Out for Delivery`, type: "order_dispatched", title: "Your order is out for delivery", message: "Your order has been dispatched for delivery.", session });
      assignment = created;
    });
    const order = await OrderModel.findById(masterOrderId).populate("user", "fullName email phone");
    assignment = await AssignmentModel.findOne({ order: masterOrderId, shopOrderId: subOrderId });
    return { order, assignment };
  } catch (error) {
    if (error?.code === 11000) {
      const [order, existing] = await Promise.all([
        OrderModel.findById(masterOrderId).populate("user", "fullName email phone"),
        AssignmentModel.findOne({ order: masterOrderId, shopOrderId: subOrderId }),
      ]);
      if (order?.shopOrders?.id(subOrderId)?.status === "Out for Delivery" && existing) return { order, assignment: existing, duplicate: true };
    }
    throw error;
  } finally { await session.endSession(); }
};

export const broadcastPendingAssignment = async ({ assignmentId, io, AssignmentModel = DeliveryAssignment, OrderModel = Order, UserModel = User, ShopModel = Shop, now = new Date(), acceptanceWindowMs = ACCEPTANCE_WINDOW_MS }) => {
  if (!io) return false;
  const lease = `${process.pid}:${now.getTime()}:${Math.random()}`;
  const assigned = await AssignmentModel.findOneAndUpdate(
    { _id: assignmentId, status: "broadcasted", $and: [
      { $or: [{ broadcastStatus: "pending" }, { broadcastStatus: "processing", broadcastLeaseExpiresAt: { $lte: now } }] },
      { $or: [{ nextDispatchAt: { $lte: now } }, { nextDispatchAt: { $exists: false } }] },
    ] },
    { $set: { broadcastStatus: "processing", broadcastLeaseId: lease, broadcastLeaseExpiresAt: new Date(now.getTime() + 60_000) } },
    { returnDocument: "after" },
  );
  if (!assigned) return false;
  try {
    const declined = (assigned.declinedRiders || []).map(id);
    const notResponded = (assigned.unresponsiveRiders || []).map(id);
    const excludedRiders = [...new Set([...declined, ...notResponded])];
    let driverIds = (assigned.broadcasted || []).map(id).filter((riderId) => !excludedRiders.includes(riderId));
    if (driverIds.length) {
      const existingEligible = await UserModel.find({ ...riderFilter, _id: { $in: driverIds }, $or: [{ activeDeliveryAssignment: null }, { activeDeliveryAssignment: { $exists: false } }] }).select("_id").lean();
      const eligibleIds = new Set(existingEligible.map((rider) => id(rider._id)));
      driverIds = driverIds.filter((riderId) => eligibleIds.has(riderId));
    }
    if (!driverIds.length) {
      driverIds = await findEligibleRiders(UserModel, excludedRiders, io);
      if (!driverIds.length) {
        const retryAt = new Date(now.getTime() + dispatchBackoffMs((assigned.dispatchAttempts || 0) + 1));
        await AssignmentModel.updateOne({ _id: assigned._id, broadcastStatus: "processing", broadcastLeaseId: lease }, {
          $set: { broadcastStatus: "pending", nextDispatchAt: retryAt, unresponsiveRiders: [] },
          $inc: { dispatchAttempts: 1 },
          $unset: { broadcastLeaseId: 1, broadcastLeaseExpiresAt: 1, acceptanceExpiresAt: 1 },
        });
        return false;
      }
    }
    const acceptanceExpiresAt = new Date(now.getTime() + acceptanceWindowMs);
    await AssignmentModel.updateOne({ _id: assigned._id, broadcastStatus: "processing", broadcastLeaseId: lease }, {
      $set: { broadcasted: driverIds, acceptanceExpiresAt },
      $unset: { nextDispatchAt: 1 },
    });
    const order = await OrderModel.findById(assigned.order).select("paymentMethod deliveryAddress shopOrders").lean();
    const subOrder = order?.shopOrders?.find((entry) => id(entry._id) === id(assigned.shopOrderId));
    const shop = await ShopModel.findById(assigned.shop).select("name text address").lean();
    if (!subOrder || subOrder.status !== "Out for Delivery") throw new Error("Persisted dispatched suborder is missing.");
    const cod = ["cod", "cash"].some((value) => String(order.paymentMethod).toLowerCase().includes(value));
    const total = Number(subOrder.subTotal) >= 500 ? Number(subOrder.subTotal) : Number(subOrder.subTotal) + 40;
    const payload = { assignmentId: id(assigned._id), masterOrderId: id(assigned.order), subOrderId: id(assigned.shopOrderId), shopName: shop?.name || "Local Kitchen", shopAddress: shop?.text || shop?.address || "Store Address", deliveryCity: order.deliveryAddress?.city, subTotal: subOrder.subTotal, paymentMethod: cod ? "COD Cash on Delivery" : "Online Prepaid Payment", collectionInstruction: cod ? `COLLECT CASH AT DOORSTEP: INR ${total}` : "PREPAID ORDER - DO NOT COLLECT CASH", acceptanceExpiresAt };
    const finalized = await AssignmentModel.updateOne({ _id: assigned._id, broadcastStatus: "processing", broadcastLeaseId: lease }, { $set: { broadcastStatus: "sent" }, $unset: { broadcastLeaseId: 1, broadcastLeaseExpiresAt: 1 } });
    if (finalized?.matchedCount === 0) return false;
    // Removal is idempotent and can be replayed after a process restart from
    // the persisted declined/unresponsive arrays.
    for (const riderId of excludedRiders) io.to(riderId).emit("removeDeliveryJobCard", {
      assignmentId: id(assigned._id),
      reason: declined.includes(riderId) ? "rejected" : "expired",
    });
    for (const driverId of driverIds) io.to(driverId).emit("newDeliveryJobAvailable", payload);
    return true;
  } catch (error) {
    const retryAt = new Date(now.getTime() + dispatchBackoffMs((assigned.dispatchAttempts || 0) + 1));
    await AssignmentModel.updateOne({ _id: assigned._id, broadcastStatus: "processing", broadcastLeaseId: lease }, { $set: { broadcastStatus: "pending", nextDispatchAt: retryAt }, $inc: { dispatchAttempts: 1 }, $unset: { broadcastLeaseId: 1, broadcastLeaseExpiresAt: 1 } });
    throw error;
  }
};

export const recoverPendingDeliveryDispatches = async ({ io, AssignmentModel = DeliveryAssignment, UserModel = User, OrderModel = Order, ShopModel = Shop, limit = 25, now = new Date() }) => {
  // Expiration is persisted and claimed atomically, so another worker/process
  // cannot redispatch the same acceptance window at the same time.
  const expired = await AssignmentModel.find({ status: "broadcasted", broadcastStatus: "sent", acceptanceExpiresAt: { $lte: now } }).select("_id broadcasted").sort({ acceptanceExpiresAt: 1 }).limit(limit).lean();
  for (const item of expired) {
    const claimed = await AssignmentModel.findOneAndUpdate(
      { _id: item._id, status: "broadcasted", broadcastStatus: "sent", acceptanceExpiresAt: { $lte: now } },
      { $set: { broadcastStatus: "pending", broadcasted: [], nextDispatchAt: now }, $addToSet: { unresponsiveRiders: { $each: item.broadcasted || [] } }, $unset: { acceptanceExpiresAt: 1 }, $inc: { dispatchAttempts: 1 } },
      { returnDocument: "after" },
    );
    if (claimed && io) for (const riderId of item.broadcasted || []) io.to(id(riderId)).emit("removeDeliveryJobCard", { assignmentId: id(item._id), reason: "expired" });
  }
  const pending = await AssignmentModel.find({ status: "broadcasted", $and: [
    { $or: [{ broadcastStatus: "pending" }, { broadcastStatus: "processing", broadcastLeaseExpiresAt: { $lte: now } }] },
    { $or: [{ nextDispatchAt: { $lte: now } }, { nextDispatchAt: { $exists: false } }] },
  ] }).select("_id").sort({ updatedAt: 1 }).limit(limit).lean();
  let sent = 0;
  for (const assignment of pending) if (await broadcastPendingAssignment({ assignmentId: assignment._id, io, AssignmentModel, UserModel, OrderModel, ShopModel, now })) sent += 1;
  return sent;
};

const RIDER_HEARTBEAT_TIMEOUT_MS = (() => {
  const value = Number(process.env.DELIVERY_RIDER_HEARTBEAT_TIMEOUT_MS || 120_000);
  return Number.isFinite(value) && value >= 30_000 && value <= 15 * 60_000 ? value : 120_000;
})();

export const recoverStaleAcceptedDeliveryAssignments = async ({ io, AssignmentModel = DeliveryAssignment, OrderModel = Order, UserModel = User, ShopModel = Shop, limit = 25, now = new Date(), timeoutMs = RIDER_HEARTBEAT_TIMEOUT_MS }) => {
  const staleBefore = new Date(now.getTime() - timeoutMs);
  const stale = await AssignmentModel.find({ status: "assigned", $or: [
    { riderLastSeenAt: { $lte: staleBefore } },
    { riderLastSeenAt: { $exists: false }, acceptedAt: { $lte: staleBefore } },
  ] })
    .select("_id order shopOrderId assignedTo")
    .sort({ riderLastSeenAt: 1 })
    .limit(limit)
    .lean();
  let released = 0;
  for (const candidate of stale) {
    const riderId = candidate.assignedTo;
    // Multiple tabs are handled by checking for a recent authenticated
    // assignment heartbeat from any socket. Mere connection presence does not
    // keep an unattended assignment forever. The persisted timestamp grants a
    // reconnect grace period before this query is reached.
    if (io?.in) {
      try {
        const sockets = await io.in(id(riderId)).fetchSockets();
        const hasRecentAssignmentHeartbeat = sockets.some((socket) =>
          String(socket.data?.activeDeliveryHeartbeatAssignmentId) === id(candidate._id)
          && socket.data?.activeDeliveryHeartbeatAt
          && new Date(socket.data.activeDeliveryHeartbeatAt).getTime() > staleBefore.getTime()
        );
        if (hasRecentAssignmentHeartbeat) {
          await AssignmentModel.updateOne(
            { _id: candidate._id, assignedTo: riderId, status: "assigned", riderLastSeenAt: { $lte: staleBefore } },
            { $set: { riderLastSeenAt: now } },
          );
          continue;
        }
      } catch (error) {
        logger.warn("Could not inspect active rider sockets; using persisted heartbeat timeout", { event: "delivery.assignment.socket_presence_unavailable", errorCode: String(error.code || error.name) });
      }
    }
    const session = await mongoose.startSession();
    let assignment;
    let order;
    try {
      await session.withTransaction(async () => {
        assignment = await AssignmentModel.findOneAndUpdate(
          { _id: candidate._id, assignedTo: riderId, status: "assigned", $or: [
            { riderLastSeenAt: { $lte: staleBefore } },
            { riderLastSeenAt: { $exists: false }, acceptedAt: { $lte: staleBefore } },
          ] },
          {
            $set: { status: "broadcasted", assignedTo: null, broadcasted: [], broadcastStatus: "pending", nextDispatchAt: now },
            $addToSet: { declinedRiders: riderId },
            $unset: { acceptedAt: 1, acceptanceExpiresAt: 1, riderLastSeenAt: 1, location: 1 },
          },
          { returnDocument: "after", session },
        );
        if (!assignment) return;
        order = await OrderModel.findOneAndUpdate(
          { _id: candidate.order, shopOrders: { $elemMatch: { _id: candidate.shopOrderId, deliveryBoy: riderId, status: { $in: ["Driver Assigned", "Out for Delivery"] } } } },
          { $set: { "shopOrders.$.status": "Out for Delivery", "shopOrders.$.deliveryBoy": null }, $unset: {
            "shopOrders.$.deliveryOTP": 1, "shopOrders.$.deliveryOTPExpires": 1, "shopOrders.$.deliveryOTPAttempts": 1,
          } },
          { returnDocument: "after", session },
        ).lean();
        if (!order) throw new Error("Order was not eligible for stale-rider reassignment.");
        await UserModel.updateOne({ _id: riderId, activeDeliveryAssignment: candidate._id }, { $unset: { activeDeliveryAssignment: 1 } }, { session });
      });
    } catch (error) {
      logger.warn("Stale delivery rider could not be released", { event: "delivery.assignment.stale_rider_release_failed", assignmentId: id(candidate._id), errorCode: String(error.code || error.name) });
      continue;
    } finally {
      await session.endSession();
    }
    if (!assignment || !order) continue;
    released += 1;
    if (io) {
      const trackingRoom = `delivery_tracking:${candidate._id}`;
      io.to(trackingRoom).emit("riderLocationStopped", { assignmentId: String(candidate._id), subOrderId: String(candidate.shopOrderId), reason: "rider_disconnected" });
      if (io.in) io.in(trackingRoom).socketsLeave(trackingRoom);
      io.to(String(riderId)).emit("deliveryAssignmentReleased", { assignmentId: String(candidate._id), reason: "rider_disconnected" });
      const releasedSubOrder = order.shopOrders?.find((entry) => id(entry._id) === id(candidate.shopOrderId));
      if (releasedSubOrder?.owner) io.to(id(releasedSubOrder.owner)).emit("deliveryAssignmentReassigning", { assignmentId: id(candidate._id), masterOrderId: id(candidate.order), subOrderId: id(candidate.shopOrderId) });
      if (order.user) io.to(id(order.user)).emit("orderStatusUpdated", { masterOrderId: id(candidate.order), subOrderId: id(candidate.shopOrderId), newStatus: "Out for Delivery", paymentMethod: order.paymentMethod });
      try { await broadcastPendingAssignment({ assignmentId: candidate._id, io, AssignmentModel, OrderModel, UserModel, ShopModel, now }); }
      catch (error) { logger.warn("Disconnected rider job broadcast deferred to worker", { event: "delivery.assignment.broadcast_deferred", errorCode: String(error.code || error.name) }); }
    }
  }
  return released;
};
