import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRegistrationFormData } from './registrationFormData.js';

test('owner multipart registration includes each shop field exactly once as a string', () => {
  const fields = { role: 'owner', fullName: 'Shop Owner', email: 'owner@example.com', mobile: '9876543210', password: 'secret1', shopName: 'Cafe', shopAddress: '1 Main Road', shopCity: 'Pune', shopState: 'Maharashtra' };
  const formData = buildRegistrationFormData(fields);
  for (const [name, expected] of Object.entries(fields)) {
    assert.deepEqual(formData.getAll(name), [expected]);
    assert.equal(typeof formData.get(name), 'string');
  }
});

test('multipart registration rejects array and non-string fields instead of serializing malformed values', () => {
  assert.throws(() => buildRegistrationFormData({ shopName: ['Cafe'] }), /must be a string/);
});
