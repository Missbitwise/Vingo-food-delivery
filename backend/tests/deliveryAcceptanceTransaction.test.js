import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import DeliveryAssignment from '../models/deliveryAssignment.model.js';
import Order from '../models/order.model.js';
import User from '../models/user.model.js';
import { acceptDeliveryJob } from '../controllers/delivery.controller.js';

const ids = {
  assignment: '64d000000000000000000001',
  order: '64b000000000000000000001',
  subOrder: '64b000000000000000000002',
  riderOne: '64a000000000000000000003',
  riderTwo: '64a000000000000000000004',
  customer: '64a000000000000000000001',
};

const makeResponse = () => ({
  statusCode: undefined,
  body: undefined,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

const setupAcceptance = (t, { orderExists = true } = {}) => {
  const events = [];
  const state = {
    assignment: {
      _id: ids.assignment,
      order: ids.order,
      shopOrderId: ids.subOrder,
      broadcasted: [ids.riderOne, ids.riderTwo],
      assignedTo: null,
      status: 'broadcasted',
      async populate() { this.shop = { name: 'Shop', address: 'Address' }; return this; },
    },
    order: {
      _id: ids.order,
      user: ids.customer,
      deliveryAddress: { text: 'Address' },
      paymentMethod: 'Online',
      shopOrders: [{ _id: ids.subOrder, subTotal: 100, deliveryBoy: null, status: 'Out for Delivery' }],
    },
    userLocks: {},
  };
  const sessions = [];

  const startSessionStub = mock.method(mongoose, 'startSession', async () => {
    const session = {
      didClaim: false,
      didLock: false,
      async withTransaction(work) {
        events.push('transaction:start');
        try {
          await work();
          events.push('transaction:commit');
        } catch (error) {
          if (this.didClaim) {
            state.assignment.assignedTo = null;
            state.assignment.status = 'broadcasted';
            state.assignment.acceptedAt = undefined;
          }
          if (this.didLock) delete state.userLocks[this.riderId];
          events.push('transaction:rollback');
          throw error;
        }
      },
      async endSession() { events.push('session:end'); },
    };
    sessions.push(session);
    return session;
  });

  const assignmentStub = mock.method(DeliveryAssignment, 'findOneAndUpdate', async (filter, update, options) => {
    events.push('assignment:update');
    assert.ok(options.session);
    assert.equal(filter.status, 'broadcasted');
    assert.equal(filter.assignedTo, null);
    assert.ok(filter.broadcasted);
    if (state.assignment.status !== 'broadcasted' || state.assignment.assignedTo !== null
        || !state.assignment.broadcasted.some((riderId) => String(riderId) === String(filter.broadcasted))) return null;
    state.assignment.assignedTo = update.$set.assignedTo;
    state.assignment.status = update.$set.status;
    state.assignment.acceptedAt = update.$set.acceptedAt;
    const session = options.session;
    session.didClaim = true;
    return state.assignment;
  });
  const activeLookupStub = mock.method(DeliveryAssignment, 'findOne', () => ({ session: async () => null }));
  const userLockStub = mock.method(User, 'findOneAndUpdate', async (filter, update, options) => {
    assert.ok(options.session);
    if (state.userLocks[String(filter._id)]) return null;
    state.userLocks[String(filter._id)] = update.$set.activeDeliveryAssignment;
    options.session.didLock = true;
    options.session.riderId = String(filter._id);
    return { _id: filter._id };
  });

  const orderStub = mock.method(Order, 'findOneAndUpdate', (filter, update, options) => {
    events.push('order:update');
    assert.ok(options.session);
    assert.ok(sessions.includes(options.session));
    assert.equal(String(filter._id), ids.order);
    assert.equal(String(filter['shopOrders._id']), ids.subOrder);
    return { lean: async () => {
      if (!orderExists) return null;
      const riderId = update.$set['shopOrders.$.deliveryBoy'];
      state.order.shopOrders[0].deliveryBoy = riderId;
      state.order.shopOrders[0].status = update.$set['shopOrders.$.status'];
      return state.order;
    } };
  });

  const userStub = mock.method(User, 'findById', (id) => ({
    select: () => ({ lean: async () => String(id) === ids.customer
      ? { _id: ids.customer, fullName: 'Customer' }
      : { _id: id, fullName: 'Rider', role: 'delivery' } }),
  }));
  t.after(() => {
    startSessionStub.mock.restore();
    assignmentStub.mock.restore();
    activeLookupStub.mock.restore();
    userLockStub.mock.restore();
    orderStub.mock.restore();
    userStub.mock.restore();
  });

  const io = { to: (room) => ({ emit: (event, payload) => {
    events.push(`socket:${event}`);
    assert.ok(events.includes('transaction:commit'), 'socket events must follow transaction commit');
    return { room, payload };
  } }) };
  const invoke = async (riderId, requestedAssignmentId = ids.assignment) => {
    const req = {
      user: { _id: riderId },
      body: { assignmentId: requestedAssignmentId },
      app: { get: (key) => key === 'io' ? io : undefined },
    };
    const res = makeResponse();
    await acceptDeliveryJob(req, res);
    return res;
  };
  return { state, events, sessions, invoke };
};

test('delivery acceptance claims assignment and updates its order in one transaction', async (t) => {
  const { state, events, invoke } = setupAcceptance(t);
  const response = await invoke(ids.riderOne);

  assert.equal(response.statusCode, 200);
  assert.equal(state.assignment.assignedTo, ids.riderOne);
  assert.equal(state.assignment.status, 'assigned');
  assert.equal(state.order.shopOrders[0].deliveryBoy, ids.riderOne);
  assert.equal(state.order.shopOrders[0].status, 'Driver Assigned');
  assert.ok(events.indexOf('transaction:commit') < events.indexOf('socket:removeDeliveryJobCard'));
  assert.ok(events.indexOf('transaction:commit') < events.indexOf('socket:orderStatusUpdated'));
});

test('concurrent riders cannot accept the same assignment', async (t) => {
  const { state, events, invoke } = setupAcceptance(t);
  const responses = await Promise.all([invoke(ids.riderOne), invoke(ids.riderTwo)]);

  assert.deepEqual(responses.map((response) => response.statusCode).sort(), [200, 409]);
  assert.ok([ids.riderOne, ids.riderTwo].includes(state.assignment.assignedTo));
  assert.equal(state.assignment.status, 'assigned');
  assert.equal(String(state.order.shopOrders[0].deliveryBoy), String(state.assignment.assignedTo));
  assert.equal(events.filter((event) => event === 'order:update').length, 1);
  assert.equal(events.filter((event) => event === 'socket:orderStatusUpdated').length, 1);
});

test('one rider cannot concurrently accept two different assignments', async (t) => {
  const { state, events, invoke } = setupAcceptance(t);
  const responses = await Promise.all([
    invoke(ids.riderOne, ids.assignment),
    invoke(ids.riderOne, '64d000000000000000000009'),
  ]);
  assert.deepEqual(responses.map((response) => response.statusCode).sort(), [200, 409]);
  assert.equal(events.filter((event) => event === 'order:update').length, 1);
  assert.equal(state.userLocks[ids.riderOne], ids.assignment);
});

test('failed order update rolls back the assignment claim and emits no Socket.IO events', async (t) => {
  const { state, events, invoke } = setupAcceptance(t, { orderExists: false });
  const response = await invoke(ids.riderOne);

  assert.equal(response.statusCode, 404);
  assert.equal(state.assignment.assignedTo, null);
  assert.equal(state.assignment.status, 'broadcasted');
  assert.equal(state.order.shopOrders[0].deliveryBoy, null);
  assert.ok(events.includes('transaction:rollback'));
  assert.equal(events.some((event) => event.startsWith('socket:')), false);
});
