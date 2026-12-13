import DeliveryAssignment from "../models/deliveryAssignment.model.js";
import Order from "../models/order.model.js";

export const RIDER_LOCATION_THROTTLE_MS = 3_000;
export const RIDER_LOCATION_STALE_MS = 30_000;
export const trackingRoom = (assignmentId) => `delivery_tracking:${assignmentId}`;
const ACTIVE_ORDER_STATUSES = ["Driver Assigned", "Out for Delivery"];
const validObjectId = (value) => /^[a-f\d]{24}$/i.test(String(value || ""));

export const parseRiderCoordinates = (payload) => {
  const coords = payload?.coords || payload?.location || payload;
  const numeric = (value) => typeof value === "number" || typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  if (Array.isArray(coords) && coords.length !== 2) return null;
  const latitude = Array.isArray(coords) ? numeric(coords[0]) : numeric(coords?.latitude ?? coords?.lat);
  const longitude = Array.isArray(coords) ? numeric(coords[1]) : numeric(coords?.longitude ?? coords?.lng ?? coords?.lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
      || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return { latitude, longitude };
};

const ownedOrder = async (OrderModel, customerId, masterOrderId) => OrderModel.findOne({ _id: masterOrderId, user: customerId }).select("_id user shopOrders").lean();

export const getLatestCustomerDeliveryLocation = async ({ customerId, masterOrderId, subOrderId, now = new Date(), AssignmentModel = DeliveryAssignment, OrderModel = Order }) => {
  if (!validObjectId(customerId) || !validObjectId(masterOrderId) || !validObjectId(subOrderId)) return { notFound: true };
  const order = await ownedOrder(OrderModel, customerId, masterOrderId);
  if (!order) return { notFound: true };
  const subOrder = (order.shopOrders || []).find((entry) => String(entry._id) === String(subOrderId));
  if (!subOrder) return { notFound: true };
  const active = ACTIVE_ORDER_STATUSES.includes(subOrder.status) && Boolean(subOrder.deliveryBoy);
  if (!active) return { trackingAvailable: false, location: null, stale: false };
  const assignment = await AssignmentModel.findOne({
    order: order._id,
    shopOrderId: subOrder._id,
    assignedTo: subOrder.deliveryBoy,
    status: "assigned",
  }).select("_id location").lean();
  if (!assignment) return { trackingAvailable: false, location: null, stale: false };
  const location = assignment.location?.updatedAt ? {
    latitude: assignment.location.latitude,
    longitude: assignment.location.longitude,
    updatedAt: assignment.location.updatedAt,
  } : null;
  return {
    trackingAvailable: true,
    assignmentId: String(assignment._id),
    location,
    stale: Boolean(location && now.getTime() - new Date(location.updatedAt).getTime() > RIDER_LOCATION_STALE_MS),
  };
};

export const authorizeCustomerTracking = async ({ customerId, masterOrderId, subOrderId, AssignmentModel = DeliveryAssignment, OrderModel = Order }) => {
  const result = await getLatestCustomerDeliveryLocation({ customerId, masterOrderId, subOrderId, AssignmentModel, OrderModel });
  if (result.notFound || !result.trackingAvailable) return null;
  return result.assignmentId;
};

export const updateAssignedRiderLocation = async ({ riderId, assignmentId, coordinates, now = new Date(), AssignmentModel = DeliveryAssignment, OrderModel = Order, throttleMs = RIDER_LOCATION_THROTTLE_MS }) => {
  if (!validObjectId(riderId) || !validObjectId(assignmentId) || !coordinates
      || !Number.isFinite(coordinates.latitude) || coordinates.latitude < -90 || coordinates.latitude > 90
      || !Number.isFinite(coordinates.longitude) || coordinates.longitude < -180 || coordinates.longitude > 180) {
    return { updated: false, reason: "invalid" };
  }
  const assignment = await AssignmentModel.findOne({ _id: assignmentId, assignedTo: riderId, status: "assigned" }).select("_id order shopOrderId assignedTo").lean();
  if (!assignment) return { updated: false, reason: "inactive" };
  const order = await OrderModel.findOne({
    _id: assignment.order,
    shopOrders: { $elemMatch: { _id: assignment.shopOrderId, deliveryBoy: riderId, status: { $in: ACTIVE_ORDER_STATUSES } } },
  }).select("_id shopOrders").lean();
  if (!order) return { updated: false, reason: "inactive" };
  const location = { ...coordinates, updatedAt: now };
  const updatedAssignment = await AssignmentModel.findOneAndUpdate(
    { _id: assignment._id, assignedTo: riderId, status: "assigned", $or: [
      { "location.updatedAt": { $lte: new Date(now.getTime() - throttleMs) } },
      { "location.updatedAt": { $exists: false } },
    ] },
    { $set: { location, riderLastSeenAt: now } },
    { returnDocument: "after", projection: "_id order shopOrderId location" },
  ).lean();
  if (updatedAssignment) return { updated: true, assignment: updatedAssignment };
  const stillActive = await AssignmentModel.exists({ _id: assignment._id, assignedTo: riderId, status: "assigned" });
  return { updated: false, reason: stillActive ? "throttled" : "inactive" };
};

export const touchActiveDeliveryAssignment = async ({ riderId, assignmentId, now = new Date(), AssignmentModel = DeliveryAssignment, OrderModel = Order, throttleMs = 15_000 }) => {
  if (!validObjectId(riderId) || !validObjectId(assignmentId)) return { active: false, reason: "invalid" };
  const assignment = await AssignmentModel.findOne({ _id: assignmentId, assignedTo: riderId, status: "assigned" })
    .select("_id order shopOrderId")
    .lean();
  if (!assignment) return { active: false, reason: "inactive" };
  const order = await OrderModel.findOne({
    _id: assignment.order,
    shopOrders: { $elemMatch: { _id: assignment.shopOrderId, deliveryBoy: riderId, status: { $in: ACTIVE_ORDER_STATUSES } } },
  }).select("_id").lean();
  if (!order) return { active: false, reason: "inactive" };
  const updated = await AssignmentModel.updateOne({
    _id: assignment._id, assignedTo: riderId, status: "assigned",
    $or: [{ riderLastSeenAt: { $lte: new Date(now.getTime() - throttleMs) } }, { riderLastSeenAt: { $exists: false } }],
  }, { $set: { riderLastSeenAt: now } });
  return { active: true, touched: Boolean(updated?.modifiedCount) };
};

export const registerDeliveryTrackingSocketHandlers = (io, socket, { AssignmentModel = DeliveryAssignment, OrderModel = Order, now = () => new Date() } = {}) => {
  socket.on("leaveOrderTrackingRoom", (payload = {}, acknowledge = () => {}) => {
    const reply = typeof acknowledge === "function" ? acknowledge : () => {};
    if (socket.data?.user?.role !== "user" || !validObjectId(payload.assignmentId)) return reply({ success: false });
    void socket.leave(trackingRoom(payload.assignmentId));
    return reply({ success: true });
  });

  socket.on("joinOrderTrackingRoom", async (payload = {}, acknowledge = () => {}) => {
    const reply = typeof acknowledge === "function" ? acknowledge : () => {};
    const user = socket.data?.user;
    if (user?.role !== "user") return reply({ success: false, code: "TRACKING_FORBIDDEN" });
    try {
      const assignmentId = await authorizeCustomerTracking({
        customerId: user.id,
        masterOrderId: payload.masterOrderId,
        subOrderId: payload.subOrderId,
        AssignmentModel,
        OrderModel,
      });
      if (!assignmentId) return reply({ success: false, code: "TRACKING_UNAVAILABLE" });
      const room = trackingRoom(assignmentId);
      await socket.join(room);
      return reply({ success: true, assignmentId });
    } catch {
      return reply({ success: false, code: "TRACKING_UNAVAILABLE" });
    }
  });

  socket.on("shareRiderLocationUpdate", async (payload = {}, acknowledge = () => {}) => {
    const reply = typeof acknowledge === "function" ? acknowledge : () => {};
    const user = socket.data?.user;
    if (user?.role !== "deliveryBoy") return reply({ success: false, code: "RIDER_FORBIDDEN" });
    const coordinates = parseRiderCoordinates(payload);
    if (!coordinates) return reply({ success: false, code: "INVALID_LOCATION" });
    try {
      const result = await updateAssignedRiderLocation({
        riderId: user.id,
        assignmentId: payload.assignmentId,
        coordinates,
        now: now(),
        AssignmentModel,
        OrderModel,
      });
      if (!result.updated) return reply({ success: false, code: result.reason === "throttled" ? "LOCATION_THROTTLED" : result.reason === "invalid" ? "INVALID_LOCATION" : "ASSIGNMENT_INACTIVE" });
      const event = {
        assignmentId: String(result.assignment._id),
        masterOrderId: String(result.assignment.order),
        subOrderId: String(result.assignment.shopOrderId),
        location: result.assignment.location,
      };
      io.to(trackingRoom(result.assignment._id)).emit("riderLocationUpdated", event);
      return reply({ success: true, updatedAt: result.assignment.location.updatedAt });
    } catch {
      return reply({ success: false, code: "LOCATION_UPDATE_FAILED" });
    }
  });

  socket.on("riderDeliveryHeartbeat", async (payload = {}, acknowledge = () => {}) => {
    const reply = typeof acknowledge === "function" ? acknowledge : () => {};
    const user = socket.data?.user;
    if (user?.role !== "deliveryBoy") return reply({ success: false, code: "RIDER_FORBIDDEN" });
    try {
      const result = await touchActiveDeliveryAssignment({ riderId: user.id, assignmentId: payload.assignmentId, now: now(), AssignmentModel, OrderModel });
      if (!result.active) return reply({ success: false, code: "ASSIGNMENT_INACTIVE" });
      socket.data.activeDeliveryHeartbeatAssignmentId = String(payload.assignmentId);
      socket.data.activeDeliveryHeartbeatAt = now();
      return reply({ success: true });
    } catch {
      return reply({ success: false, code: "HEARTBEAT_FAILED" });
    }
  });
};
