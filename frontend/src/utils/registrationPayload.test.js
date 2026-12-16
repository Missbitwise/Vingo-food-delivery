import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRegistrationPayload } from './registrationPayload.js';

const common = { fullName: 'A Person', email: 'a@example.com', mobile: '1234567890', password: 'secret123' };

test('customer signup keeps the existing basic account fields', () => {
  assert.deepEqual(buildRegistrationPayload('user', common), { ...common, role: 'user' });
});

test('owner signup includes only shop application fields', () => {
  assert.deepEqual(buildRegistrationPayload('owner', { ...common, shopName: 'Cafe', shopAddress: '1 Main St', shopCity: 'Pune', shopState: 'Maharashtra' }), {
    ...common, role: 'owner', shopName: 'Cafe', shopAddress: '1 Main St', shopCity: 'Pune', shopState: 'Maharashtra',
  });
});

test('delivery signup includes profile, vehicle, and optional identity details', () => {
  assert.deepEqual(buildRegistrationPayload('deliveryBoy', { ...common, deliveryAddress: 'Some address', vehicleType: 'Motorcycle', vehicleRegistration: 'MH01AB1234', identityDocument: 'ID-123' }), {
    ...common, role: 'deliveryBoy', address: 'Some address', vehicleType: 'Motorcycle', vehicleRegistration: 'MH01AB1234', identityDocument: 'ID-123',
  });
});

test('public signup cannot construct an admin registration payload', () => {
  assert.throws(() => buildRegistrationPayload('admin', common), /supported registration type/);
});
