import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import DeliveryAssignment from '../models/deliveryAssignment.model.js';
import Order from '../models/order.model.js';
import User from '../models/user.model.js';
import { verifyDeliveryOTP } from '../controllers/delivery.controller.js';
import { hashOtp } from '../utils/otp.js';

const ids = {
  assignment: '64d000000000000000000001',
  order: '64b000000000000000000001',
  subOrder: '64b000000000000000000002',
  rider: '64a000000000000000000003',
  customer: '64a000000000000000000001',
};
const validOtp = '123456';

const makeResponse = () => ({
  statusCode: undefined,
  body: undefined,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

const makeSubOrder = () => ({
  _id: ids.subOrder,
  status: 'Driver Assigned',
  deliveryBoy: ids.rider,
  deliveryOTP: hashOtp(validOtp),
  deliveryOTPAttempts: 0,
  deliveryOTPExpires: new Date(Date.now() + 60_000),
});

const setupCompletion = (t, { failAssignmentUpdate = false } = {}) => {
  const events = [];
  let committedTransactions = 0;
  let transactionQueue = Promise.resolve();
  const previousSecret = process.env.OTP_HMAC_SECRET;
  process.env.OTP_HMAC_SECRET = 'test-only-otp-hmac-secret';
  const subOrder = makeSubOrder();
  const shopOrders = [subOrder];
  shopOrders.id = (id) => shopOrders.find((entry) => String(entry._id) === String(id));
  const state = {
    assignment: {
      _id: ids.assignment,
      order: ids.order,
      shopOrderId: ids.subOrder,
      assignedTo: ids.rider,
      status: 'assigned',
      location: { latitude: 12.9, longitude: 77.6, updatedAt: new Date() },
    },
    order: {
      _id: ids.order,
      user: ids.customer,
      paymentMethod: 'Online',
      shopOrders,
    },
  };

  const startSessionStub = mock.method(mongoose, 'startSession', async () => ({
    async withTransaction(work) {
      let release;
      const previous = transactionQueue;
      transactionQueue = new Promise((resolve) => { release = resolve; });
      await previous;
      const beforeAssignment = { ...state.assignment };
      const beforeSubOrder = { ...subOrder };
      try {
        await work();
        committedTransactions += 1;
        events.push('transaction:commit');
      } catch (error) {
        Object.assign(state.assignment, beforeAssignment);
        Object.assign(subOrder, beforeSubOrder);
        events.push('transaction:rollback');
        throw error;
      } finally {
        release();
      }
    },
    async endSession() { events.push('session:end'); },
  }));

  const assignmentByIdStub = mock.method(DeliveryAssignment, 'findById', async () => state.assignment);
  const assignmentFindStub = mock.method(DeliveryAssignment, 'findOne', (filter) => ({
    session: async () => String(state.assignment._id) === String(filter._id)
      && String(state.assignment.assignedTo) === String(filter.assignedTo)
      && state.assignment.status === filter.status ? state.assignment : null,
  }));
  const assignmentUpdateStub = mock.method(DeliveryAssignment, 'findOneAndUpdate', async (filter, update, options) => {
    events.push('assignment:update');
    assert.ok(options.session);
    if (failAssignmentUpdate || String(state.assignment._id) !== String(filter._id)
        || String(state.assignment.assignedTo) !== String(filter.assignedTo)
        || state.assignment.status !== filter.status) return null;
    Object.assign(state.assignment, update.$set);
    Object.keys(update.$unset || {}).forEach((key) => delete state.assignment[key]);
    return state.assignment;
  });

  const orderFindStub = mock.method(Order, 'findById', (orderId) => ({
    session: async () => String(state.order._id) === String(orderId) ? state.order : null,
    then(resolve, reject) {
      return Promise.resolve(String(state.order._id) === String(orderId) ? state.order : null).then(resolve, reject);
    },
  }));
  const orderUpdateStub = mock.method(Order, 'findOneAndUpdate', (filter, update, options) => {
    events.push('order:update');
    assert.ok(options.session);
    return { lean: async () => {
      const current = state.order.shopOrders[0];
      if (String(state.order._id) !== String(filter._id)
          || String(current._id) !== String(filter.shopOrders.$elemMatch._id)
          || String(current.deliveryBoy) !== String(filter.shopOrders.$elemMatch.deliveryBoy)
          || current.deliveryOTP !== filter.shopOrders.$elemMatch.deliveryOTP
          || current.deliveryOTPExpires <= filter.shopOrders.$elemMatch.deliveryOTPExpires.$gt
          || current.deliveryOTPAttempts >= 5
          || !['Driver Assigned', 'Out for Delivery'].includes(current.status)) return null;
      current.status = update.$set['shopOrders.$.status'];
      delete current.deliveryOTP;
      delete current.deliveryOTPExpires;
      delete current.deliveryOTPAttempts;
      return { _id: state.order._id, user: state.order.user, paymentMethod: state.order.paymentMethod };
    } };
  });
  const orderIncrementStub = mock.method(Order, 'updateOne', async () => ({ modifiedCount: 1 }));
  const riderUnlockStub = mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.after(() => {
    if (previousSecret === undefined) delete process.env.OTP_HMAC_SECRET;
    else process.env.OTP_HMAC_SECRET = previousSecret;
    startSessionStub.mock.restore();
    assignmentByIdStub.mock.restore();
    assignmentFindStub.mock.restore();
    assignmentUpdateStub.mock.restore();
    orderFindStub.mock.restore();
    orderUpdateStub.mock.restore();
    orderIncrementStub.mock.restore();
    riderUnlockStub.mock.restore();
  });

  const io = { to: () => ({ emit: (event) => {
    assert.ok(committedTransactions > 0, 'Socket.IO must emit only after a transaction commits');
    events.push(`socket:${event}`);
  } }) };
  const invoke = async () => {
    const req = {
      user: { _id: ids.rider },
      body: { assignmentId: ids.assignment, inputOTP: validOtp },
      app: { get: (key) => key === 'io' ? io : undefined },
    };
    const res = makeResponse();
    await verifyDeliveryOTP(req, res);
    return res;
  };
  return { state, events, invoke };
};

test('successful OTP completion atomically delivers the order and completes the assignment', async (t) => {
  const { state, events, invoke } = setupCompletion(t);
  const response = await invoke();

  assert.equal(response.statusCode, 200);
  assert.equal(state.order.shopOrders[0].status, 'Delivered');
  assert.equal(state.assignment.status, 'completed');
  assert.equal(state.assignment.location, undefined, 'completed assignments must not retain live location');
  assert.ok(state.assignment.completedAt instanceof Date);
  assert.ok(events.indexOf('transaction:commit') < events.indexOf('socket:orderStatusUpdated'));
  assert.ok(events.includes('socket:riderLocationStopped'));
});

test('concurrent valid OTP requests complete a delivery only once', async (t) => {
  const { state, events, invoke } = setupCompletion(t);
  const responses = await Promise.all([invoke(), invoke()]);

  assert.equal(responses.filter((response) => response.statusCode === 200).length, 1);
  assert.equal(responses.filter((response) => response.statusCode === 409).length, 1);
  assert.equal(state.order.shopOrders[0].status, 'Delivered');
  assert.equal(state.assignment.status, 'completed');
  assert.equal(events.filter((event) => event === 'socket:orderStatusUpdated').length, 1);
});

test('assignment completion failure rolls back Delivered status and sends no event', async (t) => {
  const { state, events, invoke } = setupCompletion(t, { failAssignmentUpdate: true });
  const response = await invoke();

  assert.equal(response.statusCode, 409);
  assert.equal(state.order.shopOrders[0].status, 'Driver Assigned');
  assert.equal(state.order.shopOrders[0].deliveryOTP, hashOtp(validOtp));
  assert.equal(state.assignment.status, 'assigned');
  assert.equal(state.assignment.completedAt, undefined);
  assert.ok(events.includes('transaction:rollback'));
  assert.equal(events.some((event) => event.startsWith('socket:')), false);
});

test('DeliveryAssignment declares completedAt as a Date field', () => {
  assert.equal(DeliveryAssignment.schema.path('completedAt').instance, 'Date');
});
