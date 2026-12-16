import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import DeliveryAssignment from '../models/deliveryAssignment.model.js';
import Order from '../models/order.model.js';
import Payment from '../models/payment.model.js';
import PaymentTransaction from '../models/paymentTransaction.model.js';
import Shop from '../models/shop.model.js';
import User from '../models/user.model.js';
import { acceptDeliveryJob } from '../controllers/delivery.controller.js';
import { updateSubOrderStatus } from '../controllers/order.controller.js';
import { createOrGetDeliveryAssignment } from '../services/deliveryAssignment.service.js';
import { checkDeliveryDispatchEligibility } from '../services/deliveryDispatchEligibility.service.js';

const ids = {
  assignment: '64d000000000000000000001',
  subOrder: '64b000000000000000000002',
  order: '64b000000000000000000001',
  owner: '64a000000000000000000002',
  rider: '64a000000000000000000003',
  customer: '64a000000000000000000001',
  shop: '64c000000000000000000002',
  payment: '64e000000000000000000001',
  transaction: '64e000000000000000000002',
};

const makeOrder = ({ paymentMethod = 'Online', paymentStatus = 'Pending', settlement = false } = {}) => {
  const shopOrder = {
    _id: ids.subOrder,
    owner: ids.owner,
    shop: ids.shop,
    subTotal: 120,
    status: 'Preparing',
    deliveryBoy: null,
  };
  const shopOrders = [shopOrder];
  shopOrders.id = (id) => shopOrders.find((entry) => String(entry._id) === String(id));
  return {
    _id: ids.order,
    user: ids.customer,
    paymentMethod,
    paymentStatus,
    paymentProvider: paymentMethod === 'Online' ? 'razorpay' : 'cash_on_delivery',
    paymentCurrency: 'INR',
    paymentAmountPaise: 16000,
    successfulPayment: settlement ? ids.payment : null,
    successfulPaymentTransaction: settlement ? ids.transaction : null,
    shopOrders,
  };
};

const makeResponse = () => ({
  statusCode: undefined,
  body: undefined,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

const invokeStatusUpdate = async (t, options = {}) => {
  const currentOrder = makeOrder(options);
  const updatedOrder = makeOrder(options);
  updatedOrder.shopOrders[0].status = 'Out for Delivery';
  updatedOrder.user = { _id: ids.customer };

  const updateCalls = [];
  const paymentQueries = [];
  const transactionQueries = [];
  let assignmentSaveCount = 0;
  const assignment = { _id: ids.assignment, order: ids.order, shop: ids.shop, shopOrderId: ids.subOrder, broadcasted: [ids.rider], status: 'broadcasted', broadcastStatus: 'pending' };
  const query = { select() { return this; }, session() { return this; }, lean: async () => [{ _id: ids.rider }] };
  const stubs = [
    mock.method(mongoose, 'startSession', async () => ({ withTransaction: async (work) => work(), endSession: async () => {} })),
    mock.method(Order, 'findOne', () => ({ populate: async () => currentOrder })),
    mock.method(Order, 'findOneAndUpdate', async (filter) => { updateCalls.push(filter); return updatedOrder; }),
    mock.method(Order, 'findById', () => ({ populate: async () => updatedOrder })),
    mock.method(Payment, 'exists', async (queryArg) => { paymentQueries.push(queryArg); return options.paymentEvidence !== false; }),
    mock.method(PaymentTransaction, 'exists', async (queryArg) => { transactionQueries.push(queryArg); return options.transactionEvidence !== false; }),
    mock.method(Shop, 'findById', async () => ({ name: 'Test Shop', address: 'Shop Address' })),
    mock.method(User, 'find', () => query),
    mock.method(DeliveryAssignment, 'findOne', async () => assignment),
    mock.method(DeliveryAssignment, 'findOneAndUpdate', async () => null),
    mock.method(DeliveryAssignment.prototype, 'save', async function saveAssignment() { assignmentSaveCount += 1; Object.assign(assignment, this.toObject ? this.toObject() : this); return this; }),
  ];
  t.after(() => stubs.forEach((stub) => stub.mock.restore()));

  const io = { to: () => ({ emit() {} }) };
  const req = {
    user: { _id: ids.owner },
    body: { masterOrderId: ids.order, subOrderId: ids.subOrder, status: 'Out for Delivery' },
    app: { get: (key) => key === 'io' ? io : undefined },
  };
  const res = makeResponse();
  await updateSubOrderStatus(req, res);
  return { res, updateCalls, assignmentSaveCount, paymentQueries, transactionQueries };
};

test('online Paid order dispatches only with matching captured and settled records', async (t) => {
  const { res, updateCalls, assignmentSaveCount, paymentQueries, transactionQueries } = await invokeStatusUpdate(t, {
    paymentMethod: 'Online', paymentStatus: 'Paid', settlement: true,
  });
  assert.equal(res.statusCode, 200);
  assert.equal(updateCalls.length, 1);
  assert.equal(updateCalls[0].paymentStatus, 'Paid');
  assert.equal(updateCalls[0].successfulPayment, ids.payment);
  assert.equal(updateCalls[0].successfulPaymentTransaction, ids.transaction);
  assert.equal(paymentQueries[0].status, 'captured');
  assert.equal(paymentQueries[0].settledTransaction, ids.transaction);
  assert.equal(paymentQueries[0].amountPaise, 16000);
  assert.equal(transactionQueries[0].providerStatus, 'captured');
  assert.equal(transactionQueries[0].reconciliationStatus, 'settled');
  assert.equal(transactionQueries[0].payment, ids.payment);
  assert.equal(transactionQueries[0].amountPaise, 16000);
  assert.equal(assignmentSaveCount, 1);
});

test('Online Pending, Failed, Refunded, and PartiallyRefunded orders cannot dispatch through the owner API', async (t) => {
  for (const paymentStatus of ['Pending', 'Failed', 'Refunded', 'PartiallyRefunded']) {
    await t.test(paymentStatus, async (subtest) => {
      const { res, updateCalls, assignmentSaveCount } = await invokeStatusUpdate(subtest, {
        paymentMethod: 'Online', paymentStatus, settlement: false,
      });
      assert.equal(res.statusCode, 409);
      assert.equal(res.body.code, 'ORDER_NOT_ELIGIBLE_FOR_DISPATCH');
      assert.equal(updateCalls.length, 0);
      assert.equal(assignmentSaveCount, 0);
    });
  }
});

test('a separately cancelled and partially refunded shop suborder does not block another settled suborder from dispatch', async () => {
  const order = {
    _id: ids.order,
    paymentMethod: 'Online',
    paymentStatus: 'PartiallyRefunded',
    successfulPayment: ids.payment,
    successfulPaymentTransaction: ids.transaction,
    paymentAmountPaise: 16000,
    paymentCurrency: 'INR',
    shopOrders: [{ _id: ids.subOrder, status: 'Preparing' }, { _id: ids.subOrder + '1', status: 'Cancelled', cancellation: { status: 'refunded' } }],
  };
  let paymentFilter;
  let transactionFilter;
  const result = await checkDeliveryDispatchEligibility(order, {
    PaymentModel: { exists: async (filter) => { paymentFilter = filter; return true; } },
    PaymentTransactionModel: { exists: async (filter) => { transactionFilter = filter; return true; } },
  });
  assert.equal(result.eligible, true);
  assert.deepEqual(paymentFilter.status.$in, ['captured', 'partially_refunded']);
  assert.deepEqual(transactionFilter.reconciliationStatus.$in, ['settled', 'partially_refunded']);
});

test('Online Paid order without persisted settlement evidence cannot dispatch', async (t) => {
  const { res, updateCalls, assignmentSaveCount } = await invokeStatusUpdate(t, {
    paymentMethod: 'Online', paymentStatus: 'Paid', settlement: true,
    transactionEvidence: false,
  });
  assert.equal(res.statusCode, 409);
  assert.equal(updateCalls.length, 0);
  assert.equal(assignmentSaveCount, 0);
});

test('COD CollectionPending order can dispatch and create its assignment', async (t) => {
  const { res, updateCalls, assignmentSaveCount } = await invokeStatusUpdate(t, {
    paymentMethod: 'COD', paymentStatus: 'CollectionPending',
  });
  assert.equal(res.statusCode, 200);
  assert.equal(updateCalls.length, 1);
  assert.equal(updateCalls[0].paymentMethod, 'COD');
  assert.equal(updateCalls[0].paymentStatus, 'CollectionPending');
  assert.equal(assignmentSaveCount, 1);
});

test('Cash on Delivery is supported and unsupported or inconsistent payment states are rejected', async (t) => {
  const cod = await invokeStatusUpdate(t, {
    paymentMethod: 'Cash on Delivery', paymentStatus: 'CollectionPending',
  });
  assert.equal(cod.res.statusCode, 200);

  const badCodState = await invokeStatusUpdate(t, {
    paymentMethod: 'Cash on Delivery', paymentStatus: 'Pending',
  });
  assert.equal(badCodState.res.statusCode, 409);

  const unsupported = await invokeStatusUpdate(t, {
    paymentMethod: 'Gift Card', paymentStatus: 'Paid', settlement: true,
  });
  assert.equal(unsupported.res.statusCode, 409);
  assert.equal(unsupported.res.body.code, 'ORDER_NOT_ELIGIBLE_FOR_DISPATCH');
});

test('a direct owner status API call cannot bypass online payment eligibility', async (t) => {
  const { res, updateCalls, assignmentSaveCount } = await invokeStatusUpdate(t, {
    paymentMethod: 'Online', paymentStatus: 'Pending', settlement: false,
  });
  assert.equal(res.statusCode, 409);
  assert.equal(updateCalls.length, 0);
  assert.equal(assignmentSaveCount, 0);
});

test('a shop suborder ID is not accepted in place of the assignment document ID', async (t) => {
  let receivedFilter;
  const sessionStub = mock.method(mongoose, 'startSession', async () => ({
    withTransaction: async (work) => work(),
    endSession: async () => {},
  }));
  const stub = mock.method(DeliveryAssignment, 'findOneAndUpdate', (filter) => {
    receivedFilter = filter;
    return null;
  });
  const activeStub = mock.method(DeliveryAssignment, 'findOne', () => ({ session: async () => null }));
  t.after(() => { stub.mock.restore(); activeStub.mock.restore(); sessionStub.mock.restore(); });

  const req = { body: { assignmentId: ids.subOrder }, user: { _id: ids.rider } };
  const res = makeResponse();
  await acceptDeliveryJob(req, res);

  assert.equal(receivedFilter._id, ids.subOrder);
  assert.equal(res.statusCode, 409);
});

test('DeliveryAssignment requires its order references and declares a unique order/suborder index', () => {
  assert.equal(DeliveryAssignment.schema.path('order').isRequired, true);
  assert.equal(DeliveryAssignment.schema.path('shop').isRequired, true);
  assert.equal(DeliveryAssignment.schema.path('shopOrderId').isRequired, true);

  const uniqueIndex = DeliveryAssignment.schema.indexes().find(([keys, options]) =>
    keys.order === 1 && keys.shopOrderId === 1 && options.unique === true
  );
  assert.ok(uniqueIndex, 'unique compound index should cover order and shopOrderId');
});

test('simultaneous assignment creation returns one unchanged assignment for an order/suborder pair', async () => {
  const records = new Map();
  let saveAttempts = 0;
  class ConcurrentAssignmentModel {
    constructor(fields) {
      Object.assign(this, structuredClone(fields));
    }

    async save() {
      saveAttempts += 1;
      await new Promise((resolve) => setImmediate(resolve));
      const key = `${this.order}:${this.shopOrderId}`;
      if (records.has(key)) {
        const duplicateError = new Error('duplicate key');
        duplicateError.code = 11000;
        throw duplicateError;
      }
      this._id = ids.assignment;
      records.set(key, this);
      return this;
    }

    static async findOne(filter) {
      return records.get(`${filter.order}:${filter.shopOrderId}`) || null;
    }
  }

  const [first, second] = await Promise.all([
    createOrGetDeliveryAssignment({
      order: ids.order,
      shop: ids.shop,
      shopOrderId: ids.subOrder,
      broadcasted: [ids.rider],
      status: 'broadcasted',
    }, { AssignmentModel: ConcurrentAssignmentModel }),
    createOrGetDeliveryAssignment({
      order: ids.order,
      shop: ids.shop,
      shopOrderId: ids.subOrder,
      broadcasted: [ids.customer],
      status: 'assigned',
    }, { AssignmentModel: ConcurrentAssignmentModel }),
  ]);

  assert.equal(saveAttempts, 2);
  assert.equal(records.size, 1);
  assert.equal(first.assignment, second.assignment);
  assert.equal(first.assignment._id, ids.assignment);
  assert.equal([first.created, second.created].filter(Boolean).length, 1);
  assert.equal(first.assignment.status, 'broadcasted');
  assert.deepEqual(first.assignment.broadcasted, [ids.rider]);
});
