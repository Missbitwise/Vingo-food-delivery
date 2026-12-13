import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authorizeCustomerTracking,
  getLatestCustomerDeliveryLocation,
  parseRiderCoordinates,
  registerDeliveryTrackingSocketHandlers,
  trackingRoom,
  updateAssignedRiderLocation,
  touchActiveDeliveryAssignment,
} from '../services/deliveryTracking.service.js';

const ids = { order: '64b000000000000000000001', sub: '64b000000000000000000002', assignment: '64d000000000000000000001', customer: '64a000000000000000000001', rider: '64a000000000000000000003', stranger: '64a000000000000000000004' };
const makeSub = (overrides = {}) => ({ _id: ids.sub, deliveryBoy: ids.rider, status: 'Driver Assigned', ...overrides });
const makeOrderModel = ({ owner = ids.customer, sub = makeSub() } = {}) => ({
  findOne: (filter) => ({ select() { return this; }, lean: async () => {
    if (String(filter._id) !== ids.order) return null;
    if (filter.user && String(filter.user) !== String(owner)) return null;
    if (filter.shopOrders?.$elemMatch && (String(sub.deliveryBoy) !== String(filter.shopOrders.$elemMatch.deliveryBoy) || !filter.shopOrders.$elemMatch.status.$in.includes(sub.status))) return null;
    return { _id: ids.order, user: owner, shopOrders: [sub] };
  } }),
});
const activeAssignment = (location = undefined) => ({ _id: ids.assignment, order: ids.order, shopOrderId: ids.sub, assignedTo: ids.rider, status: 'assigned', ...(location ? { location } : {}) });
const makeAssignmentModel = ({ assignment = activeAssignment(), throttle = false } = {}) => ({
  findOne: (filter) => ({ select() { return this; }, lean: async () => {
    if (filter._id && String(filter._id) !== String(assignment._id)) return null;
    if (filter.order && String(filter.order) !== String(assignment.order)) return null;
    if (filter.shopOrderId && String(filter.shopOrderId) !== ids.sub) return null;
    if (filter.assignedTo && String(filter.assignedTo) !== String(assignment.assignedTo)) return null;
    if (filter.status && filter.status !== assignment.status) return null;
    return assignment;
  } }),
  findOneAndUpdate: (filter, update) => ({ lean: async () => {
    if (throttle || String(filter._id) !== ids.assignment || String(filter.assignedTo) !== String(assignment.assignedTo) || assignment.status !== 'assigned') return null;
    assignment.location = update.$set.location;
    assignment.riderLastSeenAt = update.$set.riderLastSeenAt;
    return assignment;
  } }),
  updateOne: async (_filter, update) => { assignment.riderLastSeenAt = update.$set.riderLastSeenAt; return { modifiedCount: 1 }; },
  exists: async (filter) => assignment.status === filter.status && String(assignment.assignedTo) === String(filter.assignedTo),
});
const socketHarness = (role, userId) => {
  const handlers = new Map(); const joined = [];
  const socket = { data: { user: { role, id: userId } }, on: (event, handler) => handlers.set(event, handler), join: async (room) => joined.push(room), leave: async (room) => joined.splice(joined.indexOf(room), 1) };
  return { socket, handlers, joined };
};

test('coordinate parsing accepts valid latitude and longitude and rejects invalid geographic ranges', () => {
  assert.deepEqual(parseRiderCoordinates({ coords: [40.7, -73.9] }), { latitude: 40.7, longitude: -73.9 });
  assert.deepEqual(parseRiderCoordinates({ coords: { lat: -90, lng: 180 } }), { latitude: -90, longitude: 180 });
  for (const coords of [[90.01, 10], [-90.01, 0], [0, 180.01], [0, -180.01], [Number.NaN, 0], [0, Infinity], [null, null], ["", ""], [1]]) assert.equal(parseRiderCoordinates({ coords }), null);
});

test('active rider heartbeat verifies assignment and throttles persistence', async () => {
  const assignment = activeAssignment(); let writes = 0;
  const AssignmentModel = {
    findOne: () => ({ select() { return this; }, lean: async () => assignment }),
    updateOne: async (filter, update) => {
      if (assignment.riderLastSeenAt && assignment.riderLastSeenAt > filter.$or[0].riderLastSeenAt.$lte) return { modifiedCount: 0 };
      writes += 1; assignment.riderLastSeenAt = update.$set.riderLastSeenAt; return { modifiedCount: 1 };
    },
  };
  const OrderModel = makeOrderModel();
  const first = await touchActiveDeliveryAssignment({ riderId: ids.rider, assignmentId: ids.assignment, AssignmentModel, OrderModel, now: new Date('2026-01-01T00:00:00Z') });
  const second = await touchActiveDeliveryAssignment({ riderId: ids.rider, assignmentId: ids.assignment, AssignmentModel, OrderModel, now: new Date('2026-01-01T00:00:05Z') });
  assert.equal(first.active, true);
  assert.equal(first.touched, true);
  assert.equal(second.active, true);
  assert.equal(second.touched, false);
  assert.equal(writes, 1);
});

test('assigned rider location is persisted on the assignment and broadcast only after the write', async () => {
  const assignment = activeAssignment(); const AssignmentModel = makeAssignmentModel({ assignment });
  const OrderModel = makeOrderModel(); const events = [];
  const { socket, handlers } = socketHarness('deliveryBoy', ids.rider);
  registerDeliveryTrackingSocketHandlers({ to: (room) => ({ emit: (event, payload) => events.push({ room, event, payload }) }) }, socket, {
    AssignmentModel, OrderModel, now: () => new Date('2026-01-01T00:00:00Z'),
  });
  let ack;
  await handlers.get('shareRiderLocationUpdate')({ assignmentId: ids.assignment, coords: [40.7, -73.9] }, (result) => { ack = result; });
  assert.equal(ack.success, true);
  assert.deepEqual(assignment.location, { latitude: 40.7, longitude: -73.9, updatedAt: new Date('2026-01-01T00:00:00Z') });
  assert.equal(events[0].room, trackingRoom(ids.assignment));
  assert.equal(events[0].event, 'riderLocationUpdated');
  assert.equal(events[0].payload.location.latitude, 40.7);
});

test('a rider cannot update another rider assignment or an assignment without an active order', async () => {
  const otherAssignment = activeAssignment(); otherAssignment.assignedTo = ids.rider;
  const { updated: allowedOther } = await updateAssignedRiderLocation({ riderId: ids.stranger, assignmentId: ids.assignment, coordinates: { latitude: 1, longitude: 2 }, AssignmentModel: makeAssignmentModel({ assignment: otherAssignment }), OrderModel: makeOrderModel() });
  assert.equal(allowedOther, false);
  const inactiveAssignment = activeAssignment(); inactiveAssignment.status = 'completed';
  const { updated: allowedInactive } = await updateAssignedRiderLocation({ riderId: ids.rider, assignmentId: ids.assignment, coordinates: { latitude: 1, longitude: 2 }, AssignmentModel: makeAssignmentModel({ assignment: inactiveAssignment }), OrderModel: makeOrderModel() });
  assert.equal(allowedInactive, false);
  const completedOrder = makeOrderModel({ sub: makeSub({ status: 'Delivered' }) });
  const { updated: allowedCompleted } = await updateAssignedRiderLocation({ riderId: ids.rider, assignmentId: ids.assignment, coordinates: { latitude: 1, longitude: 2 }, AssignmentModel: makeAssignmentModel(), OrderModel: completedOrder });
  assert.equal(allowedCompleted, false);
});

test('socket location handler rejects invalid coordinates and unauthorized rider roles', async () => {
  const { socket, handlers } = socketHarness('user', ids.customer);
  registerDeliveryTrackingSocketHandlers({ to: () => ({ emit() {} }) }, socket, { AssignmentModel: makeAssignmentModel(), OrderModel: makeOrderModel() });
  let ack;
  await handlers.get('shareRiderLocationUpdate')({ assignmentId: ids.assignment, coords: [91, 0] }, (result) => { ack = result; });
  assert.equal(ack.code, 'RIDER_FORBIDDEN');
  const rider = socketHarness('deliveryBoy', ids.rider);
  registerDeliveryTrackingSocketHandlers({ to: () => ({ emit() {} }) }, rider.socket, { AssignmentModel: makeAssignmentModel(), OrderModel: makeOrderModel() });
  await rider.handlers.get('shareRiderLocationUpdate')({ assignmentId: ids.assignment, coords: [91, 0] }, (result) => { ack = result; });
  assert.equal(ack.code, 'INVALID_LOCATION');
});

test('frequent updates are throttled and do not emit or write again', async () => {
  const assignment = activeAssignment({ latitude: 1, longitude: 2, updatedAt: new Date('2026-01-01T00:00:00Z') });
  const { updated, reason } = await updateAssignedRiderLocation({ riderId: ids.rider, assignmentId: ids.assignment, coordinates: { latitude: 3, longitude: 4 }, now: new Date('2026-01-01T00:00:01Z'), AssignmentModel: makeAssignmentModel({ assignment, throttle: true }), OrderModel: makeOrderModel() });
  assert.equal(updated, false);
  assert.equal(reason, 'throttled');
  assert.equal(assignment.location.latitude, 1);
});

test('customer can retrieve latest active location and sees stale state after reconnect', async () => {
  const location = { latitude: 40.7, longitude: -73.9, updatedAt: new Date('2026-01-01T00:00:00Z') };
  const result = await getLatestCustomerDeliveryLocation({ customerId: ids.customer, masterOrderId: ids.order, subOrderId: ids.sub, now: new Date('2026-01-01T00:01:00Z'), AssignmentModel: makeAssignmentModel({ assignment: activeAssignment(location) }), OrderModel: makeOrderModel() });
  assert.equal(result.trackingAvailable, true);
  assert.equal(result.stale, true);
  assert.deepEqual(result.location, location);
  const reconnect = await getLatestCustomerDeliveryLocation({ customerId: ids.customer, masterOrderId: ids.order, subOrderId: ids.sub, AssignmentModel: makeAssignmentModel({ assignment: activeAssignment(location) }), OrderModel: makeOrderModel() });
  assert.deepEqual(reconnect.location, location);
});

test('completed delivery no longer exposes the retained rider location', async () => {
  const location = { latitude: 40.7, longitude: -73.9, updatedAt: new Date('2026-01-01T00:00:00Z') };
  const result = await getLatestCustomerDeliveryLocation({
    customerId: ids.customer, masterOrderId: ids.order, subOrderId: ids.sub,
    AssignmentModel: makeAssignmentModel({ assignment: activeAssignment(location) }),
    OrderModel: makeOrderModel({ sub: makeSub({ status: 'Delivered' }) }),
  });
  assert.deepEqual(result, { trackingAvailable: false, location: null, stale: false });
});

test('customer cannot retrieve or subscribe to another customer order tracking room', async () => {
  const dependencies = { AssignmentModel: makeAssignmentModel(), OrderModel: makeOrderModel({ owner: ids.customer }) };
  assert.equal(await authorizeCustomerTracking({ customerId: ids.stranger, masterOrderId: ids.order, subOrderId: ids.sub, ...dependencies }), null);
  const { socket, handlers, joined } = socketHarness('user', ids.stranger);
  registerDeliveryTrackingSocketHandlers({}, socket, dependencies);
  let ack;
  await handlers.get('joinOrderTrackingRoom')({ masterOrderId: ids.order, subOrderId: ids.sub }, (result) => { ack = result; });
  assert.equal(ack.code, 'TRACKING_UNAVAILABLE');
  assert.deepEqual(joined, []);
  const unauthorized = socketHarness('owner', ids.customer);
  registerDeliveryTrackingSocketHandlers({}, unauthorized.socket, dependencies);
  await unauthorized.handlers.get('joinOrderTrackingRoom')({ masterOrderId: ids.order, subOrderId: ids.sub }, (result) => { ack = result; });
  assert.equal(ack.code, 'TRACKING_FORBIDDEN');
  assert.deepEqual(unauthorized.joined, []);
});

test('tracking subscription is available only after an active assignment is accepted', async () => {
  const { socket, handlers, joined } = socketHarness('user', ids.customer);
  registerDeliveryTrackingSocketHandlers({}, socket, { AssignmentModel: makeAssignmentModel({ assignment: { ...activeAssignment(), status: 'broadcasted', assignedTo: null } }), OrderModel: makeOrderModel() });
  let ack;
  await handlers.get('joinOrderTrackingRoom')({ masterOrderId: ids.order, subOrderId: ids.sub }, (result) => { ack = result; });
  assert.equal(ack.code, 'TRACKING_UNAVAILABLE');
  assert.deepEqual(joined, []);
});

test('customer subscription joins only the backend-selected active assignment room', async () => {
  const { socket, handlers, joined } = socketHarness('user', ids.customer);
  registerDeliveryTrackingSocketHandlers({}, socket, { AssignmentModel: makeAssignmentModel(), OrderModel: makeOrderModel() });
  let ack;
  await handlers.get('joinOrderTrackingRoom')({ masterOrderId: ids.order, subOrderId: ids.sub }, (result) => { ack = result; });
  assert.deepEqual(ack, { success: true, assignmentId: ids.assignment });
  assert.deepEqual(joined, [trackingRoom(ids.assignment)]);
});

test('customer can leave a tracking room without gaining access to other rooms', async () => {
  const { socket, handlers, joined } = socketHarness('user', ids.customer);
  joined.push(trackingRoom(ids.assignment));
  registerDeliveryTrackingSocketHandlers({}, socket, { AssignmentModel: makeAssignmentModel(), OrderModel: makeOrderModel() });
  let ack;
  handlers.get('leaveOrderTrackingRoom')({ assignmentId: ids.assignment }, (result) => { ack = result; });
  assert.deepEqual(ack, { success: true });
  assert.deepEqual(joined, []);
  handlers.get('leaveOrderTrackingRoom')({ assignmentId: 'invalid' }, (result) => { ack = result; });
  assert.deepEqual(ack, { success: false });
});
