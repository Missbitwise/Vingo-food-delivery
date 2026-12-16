import test from 'node:test';
import assert from 'node:assert/strict';
import { provisionVerifiedAdmin } from '../services/adminProvisioning.service.js';
import { signIn } from '../controllers/auth.controller.js';
import User from '../models/user.model.js';
import { mock } from 'node:test';
import bcrypt from 'bcryptjs';

const identity = { googleId: 'verified-google-subject', email: 'urmilarajapurkar953@gmail.com', fullName: 'Platform Admin' };

test('verified configured identity provisions an admin account when the email is unused', async () => {
  let created;
  const UserModel = {
    async findOne() { return null; },
    async create(fields) { created = { _id: '64a000000000000000000099', ...fields }; return created; },
  };
  const user = await provisionVerifiedAdmin(identity, { UserModel, configuredEmail: identity.email });
  assert.equal(user.role, 'admin');
  assert.equal(user.email, identity.email);
  assert.equal(created.verificationStatus, 'approved');
});

test('configured Google identity promotes only its matching customer account and removes password login', async () => {
  const existing = { _id: '64a000000000000000000098', email: identity.email, role: 'user', password: 'old-hash', tokenVersion: 3, save: async function save() { this.saved = true; } };
  const UserModel = { async findOne() { return existing; } };
  const user = await provisionVerifiedAdmin(identity, { UserModel, configuredEmail: identity.email });
  assert.equal(user.role, 'admin');
  assert.equal(user.password, undefined);
  assert.equal(user.googleId, identity.googleId);
  assert.equal(user.tokenVersion, 4);
  assert.equal(user.saved, true);
});

test('admin provisioning does not convert a partner account or link another Google identity', async () => {
  const partner = { _id: '64a000000000000000000097', email: identity.email, role: 'owner', googleId: identity.googleId };
  const UserModel = { async findOne() { return partner; } };
  await assert.rejects(provisionVerifiedAdmin(identity, { UserModel, configuredEmail: identity.email }), { statusCode: 409 });

  const otherGoogle = { ...partner, role: 'user', googleId: 'different-google-subject' };
  await assert.rejects(provisionVerifiedAdmin(identity, { UserModel: { async findOne(filter) { return filter.googleId ? null : otherGoogle; } }, configuredEmail: identity.email }), { statusCode: 401 });
});

test('administrator password login is denied so the verified Google identity remains authoritative', async (t) => {
  const stub = mock.method(User, 'findOne', async () => ({ role: 'admin' }));
  t.after(() => stub.mock.restore());
  const res = { statusCode: undefined, body: undefined, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await signIn({ body: { email: identity.email, password: 'anything' } }, res);
  assert.equal(res.statusCode, 403);
  assert.match(res.body.message, /verified Google identity/);
});

test('existing owner accounts can sign in with their password while verification is pending', async (t) => {
  const owner = { _id: '64a000000000000000000096', email: 'owner@example.com', password: 'stored-hash', role: 'owner', verificationStatus: 'pending', tokenVersion: 0 };
  const userStub = mock.method(User, 'findOne', async () => owner);
  const passwordStub = mock.method(bcrypt, 'compare', async () => true);
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'registration-login-test-secret';
  t.after(() => {
    userStub.mock.restore();
    passwordStub.mock.restore();
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  const res = { statusCode: undefined, body: undefined, cookieName: undefined, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }, cookie(name) { this.cookieName = name; } };
  await signIn({ body: { email: owner.email, password: 'secret1' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.user.role, 'owner');
  assert.equal(res.body.user.verificationStatus, 'pending');
  assert.equal(res.cookieName, 'token');
});
