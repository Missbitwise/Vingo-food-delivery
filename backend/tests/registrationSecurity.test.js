import test from 'node:test';
import assert from 'node:assert/strict';
import { isConfiguredAdminIdentity } from '../utils/googleIdentity.js';
import { authorizeRoles, requireApprovedBusiness } from '../middleware/authorizeRoles.js';
import User from '../models/user.model.js';
import Shop from '../models/shop.model.js';
import { mock } from 'node:test';

const invoke = async (middleware, req) => {
  let statusCode;
  let nextCalled = false;
  const res = { status(code) { statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
  await middleware(req, res, () => { nextCalled = true; });
  return { statusCode, nextCalled, body: res.payload };
};

test('only the exact configured verified Google identity maps to admin', () => {
  assert.equal(isConfiguredAdminIdentity('urmilarajapurkar953@gmail.com', 'urmilarajapurkar953@gmail.com'), true);
  assert.equal(isConfiguredAdminIdentity('URMILARAJAPURKAR953@GMAIL.COM', 'urmilarajapurkar953@gmail.com'), true);
  assert.equal(isConfiguredAdminIdentity('someone-else@example.com', 'urmilarajapurkar953@gmail.com'), false);
});

test('public role authorization never grants admin to a customer account', async (t) => {
  const stub = mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => ({ role: 'user' }) }) }));
  t.after(() => stub.mock.restore());
  const result = await invoke(authorizeRoles('admin'), { user: { _id: '64a000000000000000000001' } });
  assert.equal(result.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test('pending and rejected riders cannot access assignment operations', async (t) => {
  const stub = mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => ({ role: 'deliveryBoy', verificationStatus: 'pending' }) }) }));
  t.after(() => stub.mock.restore());
  const result = await invoke(requireApprovedBusiness('delivery'), { user: { _id: '64a000000000000000000003' } });
  assert.equal(result.statusCode, 403);
  assert.equal(result.body.code, 'VERIFICATION_PENDING');
  assert.equal(result.nextCalled, false);
});

test('pending shops block owner operations while approved shops permit them', async (t) => {
  const userStub = mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => ({ role: 'owner', verificationStatus: 'approved', _id: '64a000000000000000000002' }) }) }));
  let status = 'pending';
  const shopStub = mock.method(Shop, 'findOne', () => ({ select: () => ({ lean: async () => ({ verificationStatus: status }) }) }));
  t.after(() => { userStub.mock.restore(); shopStub.mock.restore(); });
  const req = { user: { _id: '64a000000000000000000002' } };
  assert.equal((await invoke(requireApprovedBusiness('owner'), req)).statusCode, 403);
  status = 'approved';
  assert.equal((await invoke(requireApprovedBusiness('owner'), req)).nextCalled, true);
});
