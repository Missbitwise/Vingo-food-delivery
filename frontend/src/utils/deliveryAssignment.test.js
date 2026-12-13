import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAssignmentAcceptPayload } from './deliveryAssignment.js';

test('accept payload sends the assignment document ID and keeps the suborder ID separate', () => {
  assert.deepEqual(buildAssignmentAcceptPayload({
    assignmentId: 'assignment-id',
    masterOrderId: 'master-order-id',
    subOrderId: 'suborder-id',
  }), {
    assignmentId: 'assignment-id',
    shopOrderId: 'suborder-id',
  });
});

test('accept payload never substitutes a suborder or master order ID for assignmentId', () => {
  assert.equal(buildAssignmentAcceptPayload({ subOrderId: 'suborder-id' }), null);
  assert.equal(buildAssignmentAcceptPayload({ masterOrderId: 'master-order-id' }), null);
});
