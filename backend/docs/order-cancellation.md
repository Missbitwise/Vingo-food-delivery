# Customer cancellation and shop rejection

Each action applies to one `shopOrders` subdocument. The master order and all
other shop suborders remain intact. Customer cancellation is available while
the suborder is Pending (100% eligible refund) or Accepted, Preparing, or Ready
for pickup (50% food-subtotal cancellation charge). A dispatched order may be 
cancelled only while its offer is still broadcasted and unaccepted; this uses
the Ready-for-pickup 50% rule. Once an assignment is accepted, or the order is
Driver Assigned, customer cancellation is blocked. Delivered and terminal
orders cannot be cancelled again.

Shop owners can reject only a Pending suborder. The existing accept transition
is Pending → Accepted. After acceptance, the shop is committed to fulfillment;
the normal owner API cannot cancel or reject it. Later exceptions require
support/admin resolution.

For older clients, the existing Pending → Preparing and Preparing → Out for
Delivery requests remain supported. Either transition advances the persisted
status and does not create a shopkeeper cancellation permission.

Online cancellation and rejection persist an idempotent refund intent in the
existing `PaymentTransaction.refunds` ledger in the same MongoDB transaction
as the order/assignment transition. The existing reconciliation worker sends
the refund asynchronously using the Razorpay idempotency header; provider
webhooks remain authoritative for `processed` status. A refund provider outage
therefore does not roll back an otherwise valid cancellation. Intents use
bounded retries and remain recorded as failed for manual resolution after the
retry limit. COD never creates a refund. A post-acceptance COD cancellation
records 50% of the food subtotal as outstanding without attempting collection.

Eligible paid amount is the affected shop's stored food subtotal plus its
allocated delivery fee under the existing order pricing rule. Wingo does not
currently persist order-level discounts, tax, or platform-fee allocations.
Amounts and refund ledger entries are stored in integer paise. Refunds are
never reported as complete until provider reconciliation confirms processing.

Endpoints (HTTP-only authenticated `token` cookie):

- `POST /api/orders/cancel-suborder` — customer role, `{masterOrderId, subOrderId}`.
- `POST /api/orders/reject-suborder` — owner role, `{masterOrderId, subOrderId}`.
- `PUT /api/orders/update-status` — owner role; Pending → Accepted → Preparing →
  Ready for pickup → Out for Delivery.

The cancellation/rejection routes validate identity, ownership, order status,
payment state, and assignment status on the server. Notifications are inserted
into the existing customer outbox in the same transaction and delivered by the
existing notification worker.
