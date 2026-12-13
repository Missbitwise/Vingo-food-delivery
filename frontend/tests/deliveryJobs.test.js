import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileDeliveryJobs, upsertDeliveryJob } from '../src/utils/deliveryJobs.js';

test('socket offer and API snapshot render one card per assignment', () => {
  const api = [{ assignmentId: 'assignment-1', shopName: 'Kitchen' }];
  const live = new Map([['assignment-1', { job: { assignmentId: 'assignment-1', shopAddress: 'Main Road' }, revision: 1 }]]);
  const jobs = reconcileDeliveryJobs(api, live, 0);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].shopAddress, 'Main Road');
  assert.equal(upsertDeliveryJob(jobs, { assignmentId: 'assignment-1', status: 'Out for Delivery' }).length, 1);
});

test('an offer received while the API request is in flight is retained', () => {
  const live = new Map([['assignment-2', { job: { assignmentId: 'assignment-2' }, revision: 2 }]]);
  assert.deepEqual(reconcileDeliveryJobs([], live, 1).map((job) => job.assignmentId), ['assignment-2']);
});

test('a later API snapshot removes missed offers and preserves active assignment separation', () => {
  const staleLiveOffer = new Map([['assignment-old', { job: { assignmentId: 'assignment-old' }, revision: 1 }]]);
  assert.deepEqual(reconcileDeliveryJobs([], staleLiveOffer, 1), []);
  const active = reconcileDeliveryJobs([{ assignmentId: 'assignment-active' }, { assignmentId: 'assignment-offer' }], new Map(), 0, 'assignment-active');
  assert.deepEqual(active.map((job) => job.assignmentId), ['assignment-offer']);
});

test('removal received during an API request wins over that stale snapshot', () => {
  const updates = new Map([['assignment-3', { removed: true, revision: 4 }]]);
  assert.deepEqual(reconcileDeliveryJobs([{ assignmentId: 'assignment-3' }], updates, 3), []);
});
