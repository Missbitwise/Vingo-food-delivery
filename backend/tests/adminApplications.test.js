import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import User from '../models/user.model.js';
import Shop from '../models/shop.model.js';
import { bulkApproveApplications, decideApplication, getBulkApprovalPreview } from '../controllers/admin.controller.js';
import { getAllShops } from '../controllers/shop.controller.js';
import { invalidatePublicDataCache } from '../utils/publicDataCache.js';

const userId = '64a000000000000000000098';

test('admin approval updates the owner and shop status and sends applicant email without awaiting SMTP', async (t) => {
  const writes = [];
  const user = { _id: userId, role: 'owner', fullName: 'Shop Owner', email: 'owner@example.com', mobile: '1234567890' };
  const userRead = mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => user }) }));
  const userWrite = mock.method(User, 'updateOne', async (_filter, update) => { writes.push(['user', update]); return { modifiedCount: 1 }; });
  const shopRead = mock.method(Shop, 'findOne', () => ({ select() { return this; }, lean: async () => ({ _id: '64c000000000000000000001' }) }));
  const shopWrite = mock.method(Shop, 'findOneAndUpdate', async (_filter, update) => { writes.push(['shop', update]); return { _id: '64c000000000000000000001' }; });
  t.after(() => { userRead.mock.restore(); userWrite.mock.restore(); shopRead.mock.restore(); shopWrite.mock.restore(); });
  let notified;
  const res = { statusCode: undefined, body: undefined, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await decideApplication({ params: { userId }, body: { status: 'approved' }, user: { _id: '64a000000000000000000099' }, app: { get: () => async (email) => { notified = email; } } }, res);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(writes.map(([kind]) => kind), ['user', 'shop']);
  assert.ok(writes.every(([, update]) => update.$set.verificationStatus === 'approved'));
  assert.equal(notified.to, user.email);
});

test('owner rejection records its reason on both account and shop before notifying applicant', async (t) => {
  const writes = [];
  const user = { _id: userId, role: 'owner', fullName: 'Shop Owner', email: 'owner@example.com', mobile: '1234567890' };
  const userRead = mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => user }) }));
  const userWrite = mock.method(User, 'updateOne', async (_filter, update) => { writes.push(['user', update]); return { modifiedCount: 1 }; });
  const shopRead = mock.method(Shop, 'findOne', () => ({ select() { return this; }, lean: async () => ({ _id: '64c000000000000000000001' }) }));
  const shopWrite = mock.method(Shop, 'findOneAndUpdate', async (_filter, update) => { writes.push(['shop', update]); return { _id: '64c000000000000000000001' }; });
  t.after(() => { userRead.mock.restore(); userWrite.mock.restore(); shopRead.mock.restore(); shopWrite.mock.restore(); });
  const res = { statusCode: undefined, body: undefined, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await decideApplication({ params: { userId }, body: { status: 'rejected', reason: 'Shop address needs correction.' }, user: { _id: '64a000000000000000000099' }, app: { get: () => async () => {} } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(writes.map(([kind]) => kind), ['shop', 'user']);
  assert.ok(writes.every(([, update]) => update.$set.verificationStatus === 'rejected' && update.$set.verificationReason === 'Shop address needs correction.'));
});

test('delivery partner rejection saves the reason on the account', async (t) => {
  const writes = [];
  const user = { _id: userId, role: 'deliveryBoy', fullName: 'Delivery Partner', email: 'rider@example.com', verificationStatus: 'pending' };
  const userRead = mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => user }) }));
  const userWrite = mock.method(User, 'updateOne', async (filter, update) => { writes.push({ filter, update }); return { matchedCount: 1, modifiedCount: 1 }; });
  t.after(() => { userRead.mock.restore(); userWrite.mock.restore(); });
  const res = { statusCode: undefined, body: undefined, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await decideApplication({ params: { userId }, body: { status: 'rejected', reason: 'Vehicle documents are missing.' }, user: { _id: '64a000000000000000000099' }, app: { get: () => async () => {} } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(writes[0].filter.role, 'deliveryBoy');
  assert.deepEqual(writes[0].filter.$or, [{ verificationStatus: 'pending' }, { verificationStatus: { $exists: false } }]);
  assert.equal(writes[0].update.$set.verificationStatus, 'rejected');
  assert.equal(writes[0].update.$set.verificationReason, 'Vehicle documents are missing.');
});

test('rejection requires a reason and rejects malformed or previously reviewed applications without writing', async (t) => {
  let writes = 0;
  let currentStatus = 'approved';
  const userRead = mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => ({ _id: userId, role: 'deliveryBoy', verificationStatus: currentStatus }) }) }));
  const userWrite = mock.method(User, 'updateOne', async () => { writes += 1; return { matchedCount: 1 }; });
  t.after(() => { userRead.mock.restore(); userWrite.mock.restore(); });
  const call = async (id, reason, status = 'rejected') => {
    const res = { statusCode: undefined, body: undefined, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await decideApplication({ params: { userId: id }, body: { status, reason }, user: { _id: '64a000000000000000000099' } }, res);
    return res;
  };
  assert.equal((await call(userId, '  ')).statusCode, 400);
  assert.equal((await call('bad-id', 'Valid reason')).statusCode, 400);
  assert.equal((await call(userId, 'Valid reason')).statusCode, 409);
  currentStatus = 'rejected';
  assert.equal((await call(userId, 'Another reason')).statusCode, 409);
  assert.equal(writes, 0);
});

test('owner application missing its shop returns 404 rather than an internal server error', async (t) => {
  const userRead = mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => ({ _id: userId, role: 'owner', verificationStatus: 'pending' }) }) }));
  const shopRead = mock.method(Shop, 'findOne', () => ({ select() { return this; }, lean: async () => null }));
  const userWrite = mock.method(User, 'updateOne', async () => { throw new Error('Must not write when the shop is missing.'); });
  t.after(() => { userRead.mock.restore(); shopRead.mock.restore(); userWrite.mock.restore(); });
  const res = { statusCode: undefined, body: undefined, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await decideApplication({ params: { userId }, body: { status: 'rejected', reason: 'Needs correction.' }, user: { _id: '64a000000000000000000099' } }, res);
  assert.equal(res.statusCode, 404);
  assert.match(res.body.message, /No shop is associated/);
});

test('bulk approval preview returns only pending or legacy-unmarked shops and delivery accounts', async (t) => {
  const shopFind = mock.method(Shop, 'find', (filter) => ({ select() { this.filter = filter; return this; }, lean: async () => [{ _id: '64c000000000000000000011' }] }));
  const userFind = mock.method(User, 'find', () => ({ select() { return this; }, lean: async () => [{ _id: '64a000000000000000000012' }] }));
  t.after(() => { shopFind.mock.restore(); userFind.mock.restore(); });
  const res = { statusCode: undefined, body: undefined, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await getBulkApprovalPreview({}, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.shops, 1);
  assert.equal(res.body.deliveryPartners, 1);
  assert.deepEqual(res.body.shopStatuses, { pending: 0, legacyUnmarked: 1 });
  assert.deepEqual(res.body.deliveryPartnerStatuses, { pending: 0, legacyUnmarked: 1 });
  assert.deepEqual(shopFind.mock.calls[0].arguments[0].$or, [{ verificationStatus: 'pending' }, { verificationStatus: { $exists: false } }]);
});

test('bulk approval updates shops, their owners, and delivery accounts in bulk and reports stable IDs', async (t) => {
  const shopIds = ['64c000000000000000000021', '64c000000000000000000022'];
  const ownerIds = ['64a000000000000000000021', '64a000000000000000000022'];
  const riderIds = ['64a000000000000000000023', '64a000000000000000000024'];
  const calls = [];
  const shopFind = mock.method(Shop, 'find', () => ({ select() { return this; }, lean: async () => shopIds.map((_id, index) => ({ _id, owner: ownerIds[index] })) }));
  const shopWrite = mock.method(Shop, 'updateMany', async (filter, update) => { calls.push(['shops', filter, update]); return { modifiedCount: 2 }; });
  const userWrite = mock.method(User, 'updateMany', async (filter, update) => { calls.push([filter.role, filter, update]); return { modifiedCount: filter.role === 'owner' ? 2 : 2 }; });
  const userFind = mock.method(User, 'find', (filter) => ({ select() { return this; }, lean: async () => filter.role === 'owner' ? ownerIds.map((_id) => ({ _id })) : riderIds.map((_id) => ({ _id })) }));
  t.after(() => { shopFind.mock.restore(); shopWrite.mock.restore(); userWrite.mock.restore(); userFind.mock.restore(); });
  const res = { statusCode: undefined, body: undefined, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await bulkApproveApplications({ body: { shopIds, deliveryPartnerIds: riderIds }, user: { _id: '64a000000000000000000099' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.map(([type]) => type), ['shops', 'owner', 'deliveryBoy']);
  assert.ok(calls.every(([, , update]) => update.$set.verificationStatus === 'approved'));
  assert.equal(res.body.approvedShops, 2);
  assert.equal(res.body.approvedOwners, 2);
  assert.equal(res.body.approvedDeliveryPartners, 2);
  assert.deepEqual(res.body.approvedOwnerIds, ownerIds);
  assert.deepEqual(res.body.approvedDeliveryPartnerIds, riderIds);
});

test('public shop discovery queries approved shops, including shops after bulk approval', async (t) => {
  invalidatePublicDataCache();
  let discoveryFilter;
  const shopFind = mock.method(Shop, 'find', (filter) => {
    discoveryFilter = filter;
    return { select() { return this; }, sort() { return this; }, skip() { return this; }, limit() { return this; }, lean: async () => [{ _id: '64c000000000000000000031', verificationStatus: 'approved' }] };
  });
  const shopCount = mock.method(Shop, 'countDocuments', async () => 1);
  t.after(() => { shopFind.mock.restore(); shopCount.mock.restore(); invalidatePublicDataCache(); });
  const res = { headers: {}, set(headers) { Object.assign(this.headers, headers); return this; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await getAllShops({ query: {} }, res);
  assert.equal(discoveryFilter.verificationStatus, 'approved');
  assert.equal(res.body[0].verificationStatus, 'approved');
});
