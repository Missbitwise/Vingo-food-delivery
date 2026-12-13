# Wingo

Wingo is a food ordering and delivery application built as a single repository with a React web client and an Express API. Customers discover food and place orders, shopkeepers manage their menus and prepare shop orders, and delivery partners accept and complete deliveries. Orders that contain items from multiple shops are split into shop-specific orders so each shop and delivery assignment can progress independently.

## What the application provides

- City-based restaurant and food discovery, search, menus, and a persistent cart.
- Customer registration, sign-in, password recovery by email OTP, and optional Google identity sign-in.
- Shopkeeper shop and menu management, order acceptance, preparation, dispatch, and order notifications.
- Delivery job offers, acceptance and reassignment, delivery OTP confirmation, delivery history, and live location tracking.
- Online Razorpay checkout with server-side payment verification and webhook processing, plus cash on delivery (COD).
- Persistent customer and shopkeeper notification inboxes, with real-time Socket.IO updates.

## Roles

| Role | Main capabilities |
| --- | --- |
| Customer (`user`) | Browse shops and menus by city, manage a cart, check out with Razorpay or COD, view/cancel eligible shop orders, track delivery, rate items, and manage notifications. |
| Shopkeeper (`owner`) | Create or edit a shop, manage food items, review incoming shop orders, update preparation and dispatch status, and receive shop order notifications. |
| Delivery partner (`deliveryBoy`) | View and accept delivery offers, decline or release a job, share location while active, confirm delivery with an OTP, collect COD, and review delivery history. |

## Technology overview

| Area | Technologies and services |
| --- | --- |
| Web client | React 19, Vite, React Router, Redux Toolkit / React Redux, Axios, Tailwind CSS 4, Socket.IO Client |
| API | Node.js ES modules, Express 5, Mongoose, Socket.IO, JWT cookies |
| Data | MongoDB through Mongoose; transaction-dependent workflows require a replica set or sharded deployment |
| Payments | Razorpay orders, payment verification, webhooks, and refunds; COD collection tracking |
| Other integrations | Cloudinary for uploaded shop and food images, Nodemailer/Gmail for OTP and notification email, Google Identity Services verification, Geoapify reverse geocoding, Google Maps browser key for map rendering |
| API reference | Swagger UI generated from the backend's OpenAPI specification |

## Repository structure

```text
vingo/
├── README.md
├── frontend/       # Vite/React application, static assets, docs, tests
└── backend/        # Express API, MongoDB models, services, docs, tests
```

This is a monolithic repository with separately installed and run frontend and backend applications. They communicate over HTTP using JSON and multipart requests, with the JWT carried in an HTTP-only cookie (`withCredentials` on browser requests). The frontend also opens an authenticated Socket.IO connection to the backend for delivery, order, and notification updates. The backend enforces configured browser origins and CSRF checks for unsafe browser requests.

At a high level, Express routes apply authentication, role authorization, request validation, and rate limits before controllers invoke domain services and Mongoose models. MongoDB stores users, shops, items, master orders with embedded shop orders, delivery assignments, payments, transactions, webhook events, reviews, and notification records. Background recovery/reconciliation work is implemented in backend services and started with the server.

## Prerequisites

- A Node.js installation that supports the Vite and backend package versions, plus npm.
- A MongoDB replica set or sharded cluster for transaction-backed order, payment, and delivery operations.
- Service credentials for the integrations you enable. Backend settings are documented in [`backend/.env.example`](backend/.env.example); browser-side public keys are listed in [`frontend/.env.example`](frontend/.env.example) and noted in the frontend guide.

## Setup and run

Clone the repository, then install each application independently:

```bash
git clone <repository-url>
cd vingo
```

Create local environment files from the examples and fill in your own values:

```bash
Copy-Item backend/.env.example backend/.env
Copy-Item frontend/.env.example frontend/.env
```

Do not commit `.env` files or paste real credentials into documentation. Configure a replica-set MongoDB URL in `backend/.env` and the required backend integrations for the features you plan to use. See the detailed [backend setup](backend/README.md#installation-and-configuration) and [frontend setup](frontend/README.md#installation-and-configuration).

In separate terminals:

```bash
cd backend
npm install
npm run dev
```

```bash
cd frontend
npm install
npm run dev
```

The backend defaults to port `8000`; the Vite development server prints its local URL when it starts. In the current frontend configuration, requests from a `localhost` hostname target `http://localhost:8000`; other hostnames target the backend URL defined in `frontend/src/config.js`. For deployment to a different backend, update that application configuration as part of deployment setup.

## Documentation

- [Frontend README](frontend/README.md): client structure, routing, state, API usage, environment, and commands.
- [Backend README](backend/README.md): API architecture, routes, data models, workflows, integrations, environment, and commands.

## Screenshots

No application screenshots were found in the repository during documentation review. Add screenshots here when available.

## Information to confirm for a deployment

The repository does not establish the intended production frontend hostname, MongoDB deployment, or per-environment third-party credentials. The frontend currently selects a fixed non-local backend URL for non-local hostnames, so confirm the desired API host when deploying the web client.
