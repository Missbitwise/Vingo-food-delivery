# Customer notifications
 
## Socket.IO

Connections use the existing JWT cookie authentication. An authenticated customer is automatically in the private room named by the server-verified user ID. There is no client room-join event for notifications, and a customer ID supplied by a client is never used for authorization.

The server emits `customerNotification` only after a `CustomerNotification` document has been persisted. The payload is the inbox document (`_id`, `type`, `title`, `message`, optional `relatedOrder`, `relatedSubOrder` and `metadata`, `readAt`, `createdAt`). Clients should deduplicate by `_id`. On every socket connection or reconnection, clients should refresh `GET /api/notifications`; Socket.IO is a low-latency hint and the database inbox is the source of truth.

Socket delivery cannot be guaranteed to a disconnected client. The persisted inbox and authenticated list endpoint provide recovery. Duplicate socket delivery around a worker crash is possible; clients are expected to deduplicate by notification `_id`.

## HTTP

All `/api/notifications` routes require the existing JWT cookie and customer (`user`) role. The customer is always derived from the authenticated account. List pagination is bounded to 50 entries per page. Email preferences affect only email delivery; in-app notifications remain enabled.

## Event coverage

The backend currently queues order placement (COD), payment success/failure, shop preparation and dispatch, rider assignment/reassignment and release, delivery completion, refund initiation/processing, and COD collection. Each event uses a stable backend-generated event key and a unique outbox index. Payment and assignment events are customer scoped. No notification is sent for worker attempts or technical failures.

The current order API has no customer/shop cancellation transition or separate "ready for delivery" status, so those events are not synthesized. The rider tracking service does not implement a reliable destination proximity detector; no approaching notification is emitted.

## Email delivery

Email is sent asynchronously by the existing reconciliation worker using the existing Nodemailer transporter. `EMAIL` and `PASS` configure the existing Gmail transport. If either is absent, email is skipped while inbox delivery proceeds. Temporary failures use persisted bounded exponential backoff (up to eight attempts); permanent failures remain in the outbox for inspection. SMTP itself does not provide an idempotency protocol, so a process crash after SMTP accepts a message but before the outbox acknowledges it can result in a duplicate email on recovery.
