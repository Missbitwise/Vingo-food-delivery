import test from 'node:test';
import assert from 'node:assert/strict';
import { notifyAdminOfApplication, notifyApplicantOfDecision } from '../services/applicationNotification.service.js';

test('new owner applications notify the configured administrator with review details', async () => {
  const emails = [];
  await notifyAdminOfApplication({ role: 'owner', user: { fullName: 'A Shopkeeper', email: 'owner@example.com', mobile: '1234567890', createdAt: new Date('2026-12-01T00:00:00Z') }, shop: { name: 'Cafe', address: '1 Main St', city: 'Pune' } }, async (email) => emails.push(email));
  assert.equal(emails.length, 1);
  assert.equal(emails[0].to, process.env.ADMIN_EMAIL || 'urmilarajapurkar953@gmail.com');
  assert.match(emails[0].subject, /owner application/i);
  assert.ok(emails[0].lines.some((line) => line.includes('Cafe')));
  assert.ok(emails[0].actionUrl.endsWith('/admin?tab=owners'));
});

test('new delivery partner applications notify admin and decision emails go to applicants', async () => {
  const emails = [];
  const user = { role: 'deliveryBoy', fullName: 'A Rider', email: 'rider@example.com', mobile: '1234567890', deliveryProfile: { address: '2 Main St', vehicleType: 'Motorcycle', vehicleRegistration: 'MH01AB1234' } };
  await notifyAdminOfApplication({ role: 'deliveryBoy', user }, async (email) => emails.push(email));
  await notifyApplicantOfDecision({ user, approved: false, reason: 'Please provide a clearer vehicle registration.' }, async (email) => emails.push(email));
  assert.equal(emails.length, 2);
  assert.match(emails[0].subject, /delivery partner application/i);
  assert.ok(emails[0].lines.some((line) => line.includes('Motorcycle')));
  assert.equal(emails[1].to, user.email);
  assert.match(emails[1].subject, /rejected/i);
  assert.ok(emails[1].lines.some((line) => line.includes('clearer vehicle registration')));
  assert.ok(emails[0].actionUrl.endsWith('/admin?tab=delivery'));
});

test('application mail failures do not reject successful registration or review work', async () => {
  await assert.doesNotReject(notifyAdminOfApplication({ role: 'deliveryBoy', user: { fullName: 'Rider', email: 'r@example.com', mobile: '1234567890', deliveryProfile: {} } }, async () => { throw new Error('mail unavailable'); }));
  await assert.doesNotReject(notifyApplicantOfDecision({ user: { role: 'owner', fullName: 'Owner', email: 'o@example.com' }, approved: true }, async () => { throw new Error('mail unavailable'); }));
});
