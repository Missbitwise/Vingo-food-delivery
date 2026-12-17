import test from 'node:test';
import assert from 'node:assert/strict';
import { getRoleHome, getSafeReturnLocation } from './authNavigation.js';

test('auth return destinations allow internal checkout paths and preserve step query', () => {
  assert.deepEqual(getSafeReturnLocation({ pathname: '/checkout', search: '?step=address' }), { pathname: '/checkout', search: '?step=address', hash: '' });
  assert.deepEqual(getSafeReturnLocation({ pathname: '/order-tracking/order/sub' }), { pathname: '/order-tracking/order/sub', search: '', hash: '' });
});

test('auth return destinations reject public, auth, and external paths', () => {
  for (const candidate of [{ pathname: '/' }, { pathname: '/signin' }, { pathname: 'https://evil.test/checkout' }, { pathname: '//evil.test/checkout' }, { pathname: '/\\evil.test' }]) {
    assert.equal(getSafeReturnLocation(candidate), null);
  }
});

test('role destinations remain mapped to each authenticated dashboard', () => {
  assert.equal(getRoleHome({ role: 'user' }), '/home');
  assert.equal(getRoleHome({ role: 'owner' }), '/home');
  assert.equal(getRoleHome({ role: 'deliveryBoy' }), '/delivery/dashboard');
  assert.equal(getRoleHome({ role: 'admin' }), '/admin');
});
