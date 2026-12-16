import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBulkApprovalState } from './bulkApprovalState.js';

const applications = [
  { _id: 'owner-1', verificationStatus: 'pending', shop: { verificationStatus: 'pending' } },
  { _id: 'rider-1', verificationStatus: 'pending' },
  { _id: 'owner-2', verificationStatus: 'pending' },
];
const overview = { pendingOwners: 2, pendingDeliveryPartners: 1, approvedApplications: 0 };
const result = { approvedOwners: 1, approvedDeliveryPartners: 1, approvedShops: 1, approvedOwnerIds: ['owner-1'], approvedDeliveryPartnerIds: ['rider-1'] };

test('bulk approval removes reviewed records from the pending list and updates dashboard counts locally', () => {
  const state = applyBulkApprovalState({ applications, overview, result, statusFilter: 'pending' });
  assert.deepEqual(state.applications.map(({ _id }) => _id), ['owner-2']);
  assert.deepEqual(state.overview, { pendingOwners: 1, pendingDeliveryPartners: 0, approvedApplications: 2 });
});

test('bulk approval preserves non-pending filter lists and marks matching applications approved', () => {
  const state = applyBulkApprovalState({ applications, overview, result, statusFilter: 'all' });
  assert.equal(state.applications.length, 3);
  assert.equal(state.applications[0].shop.verificationStatus, 'approved');
  assert.equal(state.applications[1].verificationStatus, 'approved');
});
