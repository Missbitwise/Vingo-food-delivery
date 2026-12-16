import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { dispatchShopOrder, broadcastPendingAssignment, recoverPendingDeliveryDispatches, findEligibleRiders } from '../services/deliveryDispatch.service.js';

const ids = { order: '64b000000000000000000001', sub: '64b000000000000000000002', shop: '64c000000000000000000002', owner: '64a000000000000000000002', rider: '64a000000000000000000003' };

test('delivery assignment fanout queries only approved rider accounts', async () => {
  let filter;
  const riders = await findEligibleRiders({ find(query) { filter = query; return { select() { return this; }, lean: async () => [{ _id: ids.rider }] }; } }, [], null);
  assert.equal(filter.verificationStatus, 'approved');
  assert.equal(riders[0], ids.rider);
});
const orderDoc = () => {
  const subs = [{ _id: ids.sub, owner: ids.owner, shop: ids.shop, status: 'Preparing', subTotal: 120 }];
  subs.id = (id) => subs.find((sub) => String(sub._id) === String(id));
  return { _id: ids.order, paymentMethod: 'COD', paymentStatus: 'CollectionPending', shopOrders: subs };
};
const sessionStub = () => mock.method(mongoose, 'startSession', async () => ({ withTransaction: async (fn) => fn(), endSession: async () => {} }));
const userQuery = (riders) => ({ select() { return this; }, session() { return this; }, lean: async () => riders });

test('dispatch atomically updates the owned suborder and creates a unique assignment in one transaction', async (t) => {
  const session = sessionStub(); t.after(() => session.mock.restore());
  const order = orderDoc(); let saveCount = 0; let capturedFilter; let passedSession;
  let createdAssignment;
  class Assignment { constructor(fields) { Object.assign(this, fields); this._id = '64d000000000000000000001'; createdAssignment = this; } async save(options) { saveCount += 1; passedSession = options.session; } }
  Assignment.findOne = async () => createdAssignment;
  const result = await dispatchShopOrder({ masterOrderId: ids.order, subOrderId: ids.sub, ownerId: ids.owner, currentStatus: 'Preparing', paymentMethod: 'COD', paymentStatus: 'CollectionPending' }, {
    OrderModel: { findOneAndUpdate: async (filter, _update, options) => { capturedFilter = filter; passedSession = options.session; order.shopOrders[0].status = 'Out for Delivery'; return order; }, findById: () => ({ populate: async () => order }) },
    AssignmentModel: Assignment, UserModel: { find: () => userQuery([{ _id: ids.rider }]) },
  });
  assert.equal(order.shopOrders[0].status, 'Out for Delivery');
  assert.equal(saveCount, 1);
  assert.equal(capturedFilter.shopOrders.$elemMatch.owner, ids.owner);
  assert.equal(capturedFilter.paymentStatus, 'CollectionPending');
  assert.equal(result.assignment.shopOrderId, ids.sub);
});

test('assignment creation failure aborts the transaction and leaves the suborder unchanged', async (t) => {
  const session = mock.method(mongoose, 'startSession', async () => ({ withTransaction: async (fn) => { const state = 'Preparing'; try { await fn(); } catch (error) { order.shopOrders[0].status = state; throw error; } }, endSession: async () => {} })); t.after(() => session.mock.restore());
  const order = orderDoc();
  class BrokenAssignment { constructor(fields) { Object.assign(this, fields); } async save() { throw new Error('assignment write failed'); } }
  await assert.rejects(dispatchShopOrder({ masterOrderId: ids.order, subOrderId: ids.sub, ownerId: ids.owner, currentStatus: 'Preparing', paymentMethod: 'COD', paymentStatus: 'CollectionPending' }, {
    OrderModel: { findOneAndUpdate: async (_filter, _update, options) => { assert.ok(options.session); order.shopOrders[0].status = 'Out for Delivery'; return order; } }, AssignmentModel: BrokenAssignment, UserModel: { find: () => userQuery([]) },
  }), /assignment write failed/);
  assert.equal(order.shopOrders[0].status, 'Preparing');
});

test('no eligible riders leaves a persisted retryable assignment and recovery broadcasts once riders return', async () => {
  const assignment = { _id: '64d000000000000000000001', order: ids.order, shop: ids.shop, shopOrderId: ids.sub, status: 'broadcasted', broadcastStatus: 'pending', broadcasted: [] };
  let riders = [];
  const AssignmentModel = {
    async findOneAndUpdate(filter, update) { if (filter._id !== assignment._id || assignment.broadcastStatus !== 'pending') return null; Object.assign(assignment, update.$set); return { ...assignment, save: async () => {} }; },
    async updateOne(_filter, update) { Object.assign(assignment, update.$set); },
    find() { return { select() { return this; }, sort() { return this; }, limit() { return this; }, lean: async () => [{ _id: assignment._id }] }; },
  };
  const UserModel = { find: () => ({ select() { return this; }, lean: async () => riders }) };
  const io = { emitted: [], to(id) { return { emit: (_event, payload) => this.emitted.push({ id, payload }) }; }, emitted: [] };
  const common = { assignmentId: assignment._id, io, AssignmentModel, UserModel, OrderModel: { findById: () => ({ select() { return this; }, lean: async () => ({ paymentMethod: 'COD', deliveryAddress: {}, shopOrders: [{ _id: ids.sub, status: 'Out for Delivery', subTotal: 120 }] }) }) }, ShopModel: { findById: () => ({ select() { return this; }, lean: async () => ({ name: 'Shop' }) }) } };
  assert.equal(await broadcastPendingAssignment(common), false);
  assert.equal(assignment.broadcastStatus, 'pending');
  const retryAt = assignment.nextDispatchAt;
  riders = [{ _id: ids.rider }];
  assert.equal(await recoverPendingDeliveryDispatches({ io, AssignmentModel, UserModel, OrderModel: common.OrderModel, ShopModel: common.ShopModel, now: new Date(retryAt) }), 1);
  assert.equal(assignment.broadcastStatus, 'sent');
  assert.equal(io.emitted.length, 1);
  assert.equal(io.emitted[0].payload.assignmentId, assignment._id);
  assert.equal(await recoverPendingDeliveryDispatches({ io, AssignmentModel }), 0);
});

test('duplicate assignment key resolves to the committed order and existing assignment', async (t) => {
  const session = mock.method(mongoose, 'startSession', async () => ({ withTransaction: async (fn) => fn(), endSession: async () => {} })); t.after(() => session.mock.restore());
  const order = orderDoc(); order.shopOrders[0].status = 'Out for Delivery';
  const existing = { _id: '64d000000000000000000001', shopOrderId: ids.sub };
  class DuplicateAssignment { constructor() {} async save() { const error = new Error('duplicate'); error.code = 11000; throw error; } static async findOne() { return existing; } }
  const result = await dispatchShopOrder({ masterOrderId: ids.order, subOrderId: ids.sub, ownerId: ids.owner, currentStatus: 'Preparing', paymentMethod: 'COD', paymentStatus: 'CollectionPending' }, {
    OrderModel: { findOneAndUpdate: async () => { const error = new Error('duplicate'); error.code = 11000; throw error; }, findById: () => ({ populate: async () => order }) }, AssignmentModel: DuplicateAssignment, UserModel: { find: () => userQuery([]) },
  });
  assert.equal(result.assignment, existing);
  assert.equal(result.duplicate, true);
});



test('concurrent dispatch attempts converge on one assignment', async (t) => {
  const session = mock.method(mongoose, 'startSession', async () => ({ withTransaction: async (fn) => fn(), endSession: async () => {} })); t.after(() => session.mock.restore());
  const order = orderDoc(); order.shopOrders[0].status = 'Out for Delivery';
  let persisted;
  class ConcurrentAssignment { constructor(fields) { Object.assign(this, fields); this._id = '64d000000000000000000001'; } async save() { await new Promise((resolve) => setImmediate(resolve)); if (persisted) { const error = new Error('duplicate'); error.code = 11000; throw error; } persisted = this; } static async findOne() { return persisted; } }
  const OrderModel = { findOneAndUpdate: async (_filter, _update) => order, findById: () => ({ populate: async () => order }) };
  const args = { masterOrderId: ids.order, subOrderId: ids.sub, ownerId: ids.owner, currentStatus: 'Preparing', paymentMethod: 'COD', paymentStatus: 'CollectionPending' };
  const dependencies = { OrderModel, AssignmentModel: ConcurrentAssignment, UserModel: { find: () => userQuery([]) } };
  const results = await Promise.all([dispatchShopOrder(args, dependencies), dispatchShopOrder(args, dependencies)]);
  assert.equal(results.length, 2);
  assert.equal(results[0].assignment, results[1].assignment);
  assert.equal(results.filter((result) => result.duplicate).length, 1);
});
