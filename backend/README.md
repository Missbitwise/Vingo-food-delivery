# Wingo Backend

The backend is the Node.js API and real-time server for Wingo. It authenticates users, enforces role access, validates requests, persists application data in MongoDB, coordinates checkout and payment settlement, manages multi-shop order lifecycles, and emits authorized delivery and notification events.

## Technology

- Node.js ES modules and Express 5.
- MongoDB with Mongoose 9; transaction-backed operations need a replica set or sharded cluster.
- Socket.IO for authenticated order, delivery assignment, tracking, and notification events.
- JWT in an HTTP-only cookie; bcryptjs password hashing.
- Razorpay for online checkout, payment verification, webhook processing, and refunds.
- Cloudinary for shop and item image uploads; Nodemailer for email/OTP and notification email.
- Zod request schemas, Express rate limiting, Winston logging, Swagger UI/OpenAPI.

Bull and ioredis appear in the dependency manifest, but the application code reviewed does not currently instantiate a Bull queue or Redis client. The implemented recovery workers in `services/` are application services started by the backend process.

## Directory layout

```text
backend/
├── index.js              # Express and HTTP/Socket.IO startup
├── config/               # MongoDB, environment, CORS origins, logger, Razorpay, Swagger
├── routes/               # API route registration
├── controllers/          # HTTP request handlers
├── services/             # Checkout, payment, delivery, cancellation, notification workflows
├── models/               # Mongoose schemas and indexes
├── middleware/           # Auth, roles, validation, CSRF, limits, logging, errors, uploads
├── validations/          # Request schemas
├── utils/                # Auth cookies, access control, mail, Cloudinary, cart/address helpers
├── docs/                 # Operational and workflow notes
├── scripts/              # Seeding, maintenance, and performance tools
└── tests/                # Node test-runner unit/integration-style tests
```

## Startup and request architecture

`index.js` loads dotenv, validates environment settings, constructs Express and an HTTP server, attaches Socket.IO, mounts routes, connects to MongoDB, initializes model indexes, and only then starts listening. It also starts the payment reconciliation worker after database readiness and closes the worker, socket server, and MongoDB connection during graceful shutdown.

The request pipeline includes request logging, credentialed CORS with configured origin checks, the raw-body Razorpay webhook endpoint, CSRF/trusted-origin checks, JSON parsing, cookie parsing, health and API routes, then not-found and centralized error handlers. Feature routes use authentication, role authorization, schema validation, and feature-specific rate limits as applicable. Authentication reads the JWT cookie; supported role names include `user`, `owner`, and `deliveryBoy`.

## Routes

| Mount path | Responsibility |
| --- | --- |
| `/api/auth` | Sign-up/in, sign-out, email OTP/password reset, Google identity sign-in |
| `/api/user` | Current user, location update, logout |
| `/api/v1/shops` | Public cities, city home, shop lists/menus; owner shop create/edit and lookup |
| `/api/item` | City catalogue/items; owner item create, edit, and delete |
| `/api/orders` | Cart validation, COD placement, customer/owner order lists, status updates, cancellation/rejection, tracking location, ratings, rider history |
| `/api/delivery` | Available jobs, accept/reject/release, delivery OTP send/verify |
| `/api/payment` | Razorpay checkout, verification and retry; delivery partner COD collection confirmation |
| `/api/notifications` | Customer and shopkeeper notification inboxes, counts, read state, customer email preference |
| `/health` | Liveness (`/live`) and readiness (`/ready`) checks |
| `/api-docs` | Swagger UI; `/api-docs/openapi.json` serves the OpenAPI document |

The signed Razorpay webhook is mounted at `POST /api/payment/webhook` before JSON parsing so the signature is checked against the raw request body. The mounted routes and request schemas are the source of truth; the API reference can be opened at `http://localhost:8000/api-docs` while the local server is running.

## Data and multi-shop order lifecycle

Mongoose models represent users, shops, food items, reviews, orders, delivery assignments, payment attempts/transactions/webhook events, and customer/shop notification records. A customer cart may contain products from multiple shops. Checkout is validated and priced server-side, then persisted as a master order containing independent shop orders. Each shop can accept or reject its shop order and advance it through preparation and dispatch. Delivery assignments are tracked against an individual shop order, allowing separate shops within one master order to progress independently.

MongoDB indexes are initialized before the server reports readiness. Several workflows use MongoDB transactions and therefore require transaction-capable topology. Readiness is reported at `/health/ready`.

## Authentication and authorization

Signup/sign-in issue a JWT in an HTTP-only `token` cookie. Passwords are hashed with bcryptjs. Middleware verifies the cookie and role; route schemas validate bodies, query strings, and IDs. The server applies credentialed origin checks and CSRF/trusted-origin validation to browser mutations, alongside rate limits for authentication, payments, and delivery OTP operations. Google sign-in tokens are verified server-side when `GOOGLE_CLIENT_ID` is configured. Password recovery and delivery OTP use emailed codes.

## Payments

Online checkout creates a payment attempt and Razorpay order. The backend verifies the submitted signature and fetches provider payment details before marking an order paid. Webhooks are signature checked and persisted for idempotent processing; a reconciliation worker handles incomplete payment states. Cancellation/refund handling is implemented in payment and order cancellation services. COD orders are created through the order workflow and remain collection-pending until a delivery partner confirms the expected amount after delivery. The server computes that amount; clients do not submit it.

## Delivery, sockets, and notifications

Dispatch creates a delivery assignment for a shop order and offers it to eligible connected delivery partners. Acceptance, rejection, timeouts, release, and reassignment are persisted and validated against the rider identity and order state. Delivery completion requires OTP verification. Riders can share throttled location updates while an assignment is active; customers can subscribe only to a tracking assignment they own. Socket connections authenticate with the same cookie, and room membership is authorized by the backend.

Customer and shopkeeper notification records are persisted and exposed through REST routes. Socket.IO provides timely events; persistent inbox queries recover notifications missed while offline. Customer notification email is processed through the notification service where enabled. Mail transport uses the configured Gmail/Nodemailer credentials.

## Integrations

| Integration | Use | Configuration |
| --- | --- | --- |
| MongoDB | Application records, indexes, transactions | `MONGO_URL` |
| Razorpay | Checkout, verification, webhooks, refunds | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` |
| Cloudinary | Shop and food image uploads | `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` |
| Gmail/Nodemailer | OTP and notification emails | `EMAIL`, `PASS` (Gmail app password) |
| Google Identity | Verify browser Google sign-in credential and provision the configured administrator | `GOOGLE_CLIENT_ID`, `ADMIN_EMAIL` |

## Environment variables

Copy `.env.example` to `.env` and enter private values locally. The backend validates settings on startup. Never commit `.env` or include real credentials in issues or documentation.

| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | `development`, `test`, or `production`; production enables stricter configuration checks and production cookie/log behavior. |
| `PORT` | HTTP listener port; defaults to `8000`. |
| `LOG_LEVEL` | Winston log level; defaults based on runtime mode. |
| `MONGO_URL` | MongoDB connection string. Use a replica set or sharded topology for transaction-backed workflows. |
| `JWT_SECRET` | Secret used to sign/verify auth cookies. Production requires a strong value. |
| `OTP_HMAC_SECRET` | Separate secret for OTP protection; required in production. |
| `CLIENT_ORIGINS` | Comma-separated trusted browser origins; production origins must use HTTPS. |
| `RAZORPAY_KEY_ID` | Razorpay public key identifier returned to the checkout UI. |
| `RAZORPAY_KEY_SECRET` | Private Razorpay API and payment signature secret. |
| `RAZORPAY_WEBHOOK_SECRET` | Secret used to verify Razorpay webhook signatures. |
| `GOOGLE_CLIENT_ID` | Google sign-in audience used for server-side token verification. |
| `ADMIN_EMAIL` | Sole administrator identity; production must set `urmilarajapurkar953@gmail.com`. It receives admin role only after Google verifies the matching email. |
| `FRONTEND_URL` | Public frontend base URL used for application review/decision emails; defaults to the first `CLIENT_ORIGINS` entry. |
| `EMAIL`, `PASS` | Gmail account and app password used by Nodemailer. |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Cloudinary upload credentials. |
| `DELIVERY_ASSIGNMENT_ACCEPTANCE_WINDOW_MS` | Time allowed for a delivery offer before it expires; valid range is 10,000–900,000 ms. |
| `DELIVERY_RIDER_HEARTBEAT_TIMEOUT_MS` | Silence interval before an active delivery assignment is eligible for recovery/reassignment; valid range is 30,000–900,000 ms. |

In production, payment, Cloudinary, mail, origins, OTP, Google identity, and administrator email settings are required by startup validation. In development, integrations can be omitted when their feature is not being used, but partially configuring credential groups is rejected.

## Partner application verification

Public signup creates customers immediately and creates owner/delivery partner accounts in `pending` verification state. Owner shops stay hidden and cannot receive orders until an administrator approves the application. Delivery accounts do not receive or accept new assignments until approved. The configured administrator signs in with Google; the backend grants the admin role only after verifying the Google token's email and matching `ADMIN_EMAIL`. Public signup never accepts `admin`.

Legacy owner/delivery accounts and shops are intentionally treated as pending when they have no verification status. After reviewing the production data, run `npm run migrate:verification` once against the intended database to explicitly persist that conservative state. Do not replace pending values with approved values without an administrator review. Use the `/admin` dashboard to review applications and approve or reject them. Email failures are logged and do not undo an application or decision.

## Installation and configuration

Requires Node.js/npm and a MongoDB replica set or sharded deployment. From this directory:

```bash
Copy-Item .env.example .env
npm install
npm run dev
```

Set the MongoDB connection string and at least `NODE_ENV`, `MONGO_URL`, and `JWT_SECRET`. Configure `CLIENT_ORIGINS` to include the frontend development origin (commonly `http://localhost:5173`) so credentialed browser requests can reach the API. Configure the integration credentials for the flows you need. The server does not listen until MongoDB connects and model indexes initialize.

## Commands and tests

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run `index.js` under nodemon for development. |
| `npm test` | Run the Node.js built-in test runner over `backend/tests/`. |
| `npm run seed:demo` | Run `scripts/seedDemoData.js` against the configured database. |

Tests use `node --test`; individual test files can also be run with `node --test tests/<file>.test.js`. Do not point seed or maintenance scripts at a production database unless that operation is intended.

## Related guides

- [Order cancellation](docs/order-cancellation.md)
- [Customer notifications](docs/customer-notifications.md)
- [Frontend README](../frontend/README.md)
