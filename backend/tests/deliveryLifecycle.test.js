import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import DeliveryAssignment from '../models/deliveryAssignment.model.js';
import Order from '../models/order.model.js';
import User from '../models/user.model.js';
import { rejectDeliveryJob, releaseDeliveryJob } from '../controllers/delivery.controller.js';
import { broadcastPendingAssignment, recoverPendingDeliveryDispatches, recoverStaleAcceptedDeliveryAssignments } from '../services/deliveryDispatch.service.js';

const ids = {
  assignment: '64d000000000000000000001', order: '64b000000000000000000001', sub: '64b000000000000000000002',
  rider: '64a000000000000000000003', otherRider: '64a000000000000000000004', newRider: '64a000000000000000000005', owner: '64a000000000000000000002',
};
const response = () => ({ statusCode: 0, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

test('broadcast rider can reject once and repeated rejection is idempotent', async (t) => {
  let rejected = false;
  const update = mock.method(DeliveryAssignment, 'findOneAndUpdate', async (filter, change) => {
    assert.equal(filter.broadcasted, ids.rider);
    if (rejected) return null;
    rejected = true;
    assert.deepEqual(change.$pull, { broadcasted: ids.rider });
    assert.deepEqual(change.$addToSet, { declinedRiders: ids.rider });
    return { _id: ids.assignment };
  });
  const exists = mock.method(DeliveryAssignment, 'exists', async () => rejected ? { _id: ids.assignment } : null);
  t.after(() => { update.mock.restore(); exists.mock.restore(); });
  const req = { user: { _id: ids.rider }, body: { assignmentId: ids.assignment }, app: { get: () => null } };
  const first = response(); await rejectDeliveryJob(req, first);
  const second = response(); await rejectDeliveryJob(req, second);
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(second.body.alreadyRejected, true);
});

test('rider who did not receive an offer cannot reject it', async (t) => {
  const update = mock.method(DeliveryAssignment, 'findOneAndUpdate', async () => null);
  const exists = mock.method(DeliveryAssignment, 'exists', async () => null);
  t.after(() => { update.mock.restore(); exists.mock.restore(); });
  const res = response();
  await rejectDeliveryJob({ user: { _id: ids.otherRider }, body: { assignmentId: ids.assignment }, app: { get: () => null } }, res);
  assert.equal(res.statusCode, 404);
});

test('rider cannot voluntarily release an accepted delivery through the rider API', async () => {
  const res = response();
  await releaseDeliveryJob({ user: { _id: ids.rider }, body: { assignmentId: ids.assignment }, app: { get: () => null } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, 'RIDER_RELEASE_FORBIDDEN');
});
const workerFixture = (now) => {
  const state = {
    _id: ids.assignment, order: ids.order, shop: ids.owner, shopOrderId: ids.sub, status: 'broadcasted',
    broadcastStatus: 'sent', broadcasted: [ids.rider], declinedRiders: [ids.otherRider],
    acceptanceExpiresAt: new Date(now.getTime() - 1), dispatchAttempts: 0,
  };
  const events = [];
  const AssignmentModel = {
    find(query) {
      const results = query.broadcastStatus === 'sent' && state.broadcastStatus === 'sent' ? [{ _id: state._id, broadcasted: [...state.broadcasted] }]
        : query.$and && state.status === 'broadcasted' && ['pending', 'processing'].includes(state.broadcastStatus) && (!state.nextDispatchAt || state.nextDispatchAt <= now) ? [{ _id: state._id }] : [];
      return { select() { return this; }, sort() { return this; }, limit() { return this; }, lean: async () => results };
    },
    async findOneAndUpdate(filter, update) {
      if (filter.broadcastStatus === 'sent') {
        if (state.broadcastStatus !== 'sent' || state.acceptanceExpiresAt > now) return null;
      } else if (state.status !== 'broadcasted' || state.broadcastStatus !== 'pending') return null;
      Object.assign(state, update.$set || {});
      if (update.$addToSet) for (const [key, value] of Object.entries(update.$addToSet)) {
        const values = value?.$each || [value];
        state[key] = [...new Set([...(state[key] || []), ...values])];
      }
      Object.keys(update.$unset || {}).forEach((key) => delete state[key]);
      if (update.$inc) for (const [key, value] of Object.entries(update.$inc)) state[key] = (state[key] || 0) + value;
      return state;
    },
    async updateOne(_filter, update) {
      Object.assign(state, update.$set || {});
      Object.keys(update.$unset || {}).forEach((key) => delete state[key]);
      if (update.$inc) for (const [key, value] of Object.entries(update.$inc)) state[key] = (state[key] || 0) + value;
    },
  };
  const UserModel = { find(filter) { assert.ok(filter._id.$nin.includes(ids.otherRider)); assert.ok(filter._id.$nin.includes(ids.rider)); return { select() { return this; }, lean: async () => [{ _id: ids.newRider }] }; } };
  const io = { events, to(riderId) { return { emit(event, payload) { events.push({ riderId, event, payload }); } }; } };
  const OrderModel = { findById: () => ({ select() { return this; }, lean: async () => ({ paymentMethod: 'COD', deliveryAddress: {}, shopOrders: [{ _id: ids.sub, status: 'Out for Delivery', subTotal: 120 }] }) }) };
  const ShopModel = { findById: () => ({ select() { return this; }, lean: async () => ({ name: 'Shop' }) }) };
  return { state, io, AssignmentModel, UserModel, OrderModel, ShopModel };
};

test('expired assignment is atomically redispatched to eligible riders with its original ID', async () => {
  const now = new Date();
  const fixture = workerFixture(now);
  const sent = await recoverPendingDeliveryDispatches({ ...fixture, now });
  assert.equal(sent, 1);
  assert.equal(fixture.state._id, ids.assignment);
  assert.equal(fixture.state.broadcastStatus, 'sent');
  assert.deepEqual(fixture.state.broadcasted, [ids.newRider]);
  assert.ok(fixture.state.acceptanceExpiresAt > now);
  assert.ok(fixture.io.events.some((event) => event.event === 'removeDeliveryJobCard' && event.payload.reason === 'expired'));
  assert.ok(fixture.io.events.some((event) => event.event === 'newDeliveryJobAvailable' && event.riderId === ids.newRider));
  assert.ok(!fixture.io.events.some((event) => event.event === 'newDeliveryJobAvailable' && event.riderId === ids.otherRider));
});

test('duplicate worker execution only claims one expired assignment', async () => {
  const now = new Date();
  const fixture = workerFixture(now);
  const results = await Promise.all([
    recoverPendingDeliveryDispatches({ ...fixture, now }),
    recoverPendingDeliveryDispatches({ ...fixture, now }),
  ]);
  assert.deepEqual(results.sort(), [0, 1]);
  assert.equal(fixture.io.events.filter((event) => event.event === 'newDeliveryJobAvailable').length, 1);
});

test('no eligible rider schedules bounded persisted backoff instead of a rapid retry loop', async () => {
  const now = new Date();
  const state = { _id: ids.assignment, order: ids.order, shop: ids.owner, shopOrderId: ids.sub, status: 'broadcasted', broadcastStatus: 'pending', broadcasted: [], declinedRiders: [], dispatchAttempts: 0 };
  const AssignmentModel = {
    async findOneAndUpdate(_filter, update) { Object.assign(state, update.$set); return state; },
    async updateOne(_filter, update) { Object.assign(state, update.$set); if (update.$inc) state.dispatchAttempts += update.$inc.dispatchAttempts; },
  };
  const UserModel = { find: () => ({ select() { return this; }, lean: async () => [] }) };
  assert.equal(await broadcastPendingAssignment({ assignmentId: ids.assignment, io: { to: () => ({ emit() {} }) }, AssignmentModel, UserModel, now }), false);
  assert.equal(state.dispatchAttempts, 1);
  assert.ok(state.nextDispatchAt.getTime() - now.getTime() >= 15_000);
});

test('stale accepted rider is transactionally released and cannot immediately receive the same job', async (t) => {
  const now = new Date('2026-01-01T00:05:00Z');
  const state = { _id: ids.assignment, order: ids.order, shopOrderId: ids.sub, assignedTo: ids.rider, status: 'assigned', riderLastSeenAt: new Date(now.getTime() - 180_000) };
  const sub = { _id: ids.sub, owner: ids.owner, deliveryBoy: ids.rider, status: 'Driver Assigned' };
  const order = { _id: ids.order, user: ids.otherRider, paymentMethod: 'COD', shopOrders: [sub] };
  const assignmentQuery = { select() { return this; }, sort() { return this; }, limit() { return this; }, lean: async () => state.status === 'assigned' ? [{ _id: state._id, order: state.order, shopOrderId: state.shopOrderId, assignedTo: state.assignedTo }] : [] };
  const AssignmentModel = {
    find: () => assignmentQuery,
    async findOneAndUpdate(filter, update) {
      if (state.status !== 'assigned' || String(state.assignedTo) !== String(filter.assignedTo)) return null;
      Object.assign(state, update.$set);
      for (const [key, value] of Object.entries(update.$addToSet || {})) state[key] = [...new Set([...(state[key] || []), value])];
      Object.keys(update.$unset || {}).forEach((key) => delete state[key]);
      return state;
    },
  };
  const session = mock.method(mongoose, 'startSession', async () => ({ withTransaction: async (fn) => fn(), endSession: async () => {} }));
  const OrderModel = { findOneAndUpdate: (_filter, update) => ({ lean: async () => { sub.status = update.$set['shopOrders.$.status']; sub.deliveryBoy = null; return order; } }) };
  const UserModel = { updateOne: async () => ({ modifiedCount: 1 }) };
  t.after(() => session.mock.restore());
  assert.equal(await recoverStaleAcceptedDeliveryAssignments({ AssignmentModel, OrderModel, UserModel, now, timeoutMs: 120_000 }), 1);
  assert.equal(state.status, 'broadcasted');
  assert.equal(state.assignedTo, null);
  assert.deepEqual(state.declinedRiders, [ids.rider]);
  assert.equal(sub.status, 'Out for Delivery');
  assert.equal(sub.deliveryBoy, null);
  assert.equal(await recoverStaleAcceptedDeliveryAssignments({ AssignmentModel, OrderModel, UserModel, now, timeoutMs: 120_000 }), 0);
});

test('brief heartbeat gaps and a still-connected rider socket do not trigger reassignment', async () => {
  const now = new Date('2026-01-01T00:05:00Z');
  const state = { _id: ids.assignment, order: ids.order, shopOrderId: ids.sub, assignedTo: ids.rider, status: 'assigned', riderLastSeenAt: new Date(now.getTime() - 45_000) };
  let updateCalls = 0;
  const AssignmentModel = { find: (query) => ({ select() { return this; }, sort() { return this; }, limit() { return this; }, lean: async () => {
    const staleBefore = query.$or[0].riderLastSeenAt.$lte;
    return state.riderLastSeenAt <= staleBefore ? [{ _id: state._id, order: state.order, shopOrderId: state.shopOrderId, assignedTo: state.assignedTo }] : [];
  } }), findOneAndUpdate: async () => { updateCalls += 1; return null; }, updateOne: async () => { updateCalls += 1; return { modifiedCount: 1 }; } };
  const OrderModel = {};
  const UserModel = {};
  assert.equal(await recoverStaleAcceptedDeliveryAssignments({ AssignmentModel, OrderModel, UserModel, now, timeoutMs: 120_000 }), 0);
  assert.equal(updateCalls, 0);

  state.riderLastSeenAt = new Date(now.getTime() - 180_000);
  const io = { in: () => ({ fetchSockets: async () => [
    { data: { activeDeliveryHeartbeatAssignmentId: ids.assignment, activeDeliveryHeartbeatAt: new Date(now.getTime() - 30_000) } },
    { data: { activeDeliveryHeartbeatAssignmentId: ids.assignment, activeDeliveryHeartbeatAt: new Date(now.getTime() - 5_000) } },
  ] }) };
  assert.equal(await recoverStaleAcceptedDeliveryAssignments({ AssignmentModel, OrderModel, UserModel, io, now, timeoutMs: 120_000 }), 0);
  assert.equal(updateCalls, 1, 'recent authenticated heartbeat should refresh persisted last-seen time without reassignment');
});
