import test from 'node:test';
import assert from 'node:assert/strict';
import { applyApplicationDecisionState } from './applicationDecisionState.js';

test('rejecting an owner updates the shop status and removes it from pending without reloading', () => {
  const owner = { _id: 'owner-1', role: 'owner', verificationStatus: 'pending', shop: { verificationStatus: 'pending' } };
  const state = applyApplicationDecisionState({ applications: [owner], overview: { pendingOwners: 1, pendingDeliveryPartners: 0, approvedApplications: 0, rejectedApplications: 0 }, application: owner, status: 'rejected', reason: 'Missing details', statusFilter: 'pending' });
  assert.deepEqual(state.applications, []);
  assert.equal(state.overview.pendingOwners, 0);
  assert.equal(state.overview.rejectedApplications, 1);
});

test('rejection remains visible and records its reason in the all-status filter', () => {
  const rider = { _id: 'rider-1', role: 'deliveryBoy', verificationStatus: 'pending' };
  const state = applyApplicationDecisionState({ applications: [rider], overview: { pendingOwners: 0, pendingDeliveryPartners: 1, approvedApplications: 0, rejectedApplications: 0 }, application: rider, status: 'rejected', reason: 'Invalid vehicle details', statusFilter: 'all' });
  assert.equal(state.applications[0].verificationStatus, 'rejected');
  assert.equal(state.applications[0].verificationReason, 'Invalid vehicle details');
  assert.equal(state.overview.pendingDeliveryPartners, 0);
  assert.equal(state.overview.rejectedApplications, 1);
});
