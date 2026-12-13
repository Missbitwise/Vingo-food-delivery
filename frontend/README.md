# Wingo Frontend

The frontend is the browser application for Wingo. It provides public food and shop discovery plus role-aware experiences for customers, shopkeepers, and delivery partners. Business rules, identity verification, order persistence, and payment settlement are handled by the backend.

## Technologies

- React 19 and Vite 8 with the React Vite plugin.
- React Router for client-side routes and lazy-loaded pages.
- Redux Toolkit and React Redux for shared session, cart, shop, city, address, and map state.
- Axios for HTTP requests; Socket.IO Client for authenticated real-time events.
- Tailwind CSS 4 with the Vite plugin, Framer Motion, Swiper, React Icons, and React Hot Toast for UI behavior and presentation.
- React Hook Form and Yup are installed for form handling and validation. Firebase Auth is initialized in `firebase.js`; Google sign-in flows also call the backend's Google identity endpoint.

## Source layout

```text
src/
├── App.jsx                 # Providers, application routes, role-based redirects
├── main.jsx                # React mount, BrowserRouter, Redux Provider
├── config.js               # HTTP backend URL selection
├── components/             # Navigation, dashboards, shop, search, delivery, tracking UI
├── pages/                  # Sign-in/up, checkout, orders, shop editing, delivery history
├── context/                # Socket and notification context
├── hooks/                  # Current user, city, shop, location, socket hooks
├── redux/                  # Redux store and user, owner, map slices
├── utils/                  # Payment verification, cart, delivery, image helpers
├── data/                   # Demo restaurant and image policy data
└── assets/                 # Local food imagery
```

Other relevant files include `firebase.js` (Firebase app/Auth initialization), `vite.config.js` (React and Tailwind plugins), `eslint.config.js`, `docs/google-maps.md`, and `tests/` and `scripts/` for focused helper tests and asset auditing.

## Routing and role-aware UI

`src/App.jsx` wraps routes in `BrowserRouter` (mounted in `main.jsx`), a Redux provider, and `SocketProvider`. Pages are loaded with `React.lazy` and `Suspense`. The public landing page is `/`; sign-up and sign-in are `/signup` and `/signin`. Other routes include `/home`, `/shop/:shopId`, `/search`, `/cart`, `/checkout`, `/my-orders`, `/dashboard/orders`, `/delivery/dashboard`, `/delivery-history`, `/order-tracking/:masterOrderId/:subOrderId`, and shop/item editing routes.

The app fetches the current user from the backend and uses the returned role to redirect delivery partners to their dashboard and gate or redirect some routes. The backend remains the authority for role authorization. Public registration creates a customer; shopkeeper and delivery-partner access depends on an account with the corresponding backend role.

## State, API, and real-time updates

The Redux store combines three slices:

- `user`: current session data, selected city and location context, and cart items persisted in `localStorage`.
- `owner`: the current shop and loading/error state.
- `map`: coordinates and address persisted in `localStorage`.

Most pages use Axios against `serverUrl` from `src/config.js`, sending cookies with `withCredentials: true` for protected calls. The URL is currently selected by hostname: `localhost` uses `http://localhost:8000`; other hosts use the configured production backend URL in source. Several existing pages also contain direct `localhost:8000` requests, so a non-local deployment should review those calls as well as the shared configuration.

`SocketProvider` establishes a cookie-authenticated Socket.IO connection. It handles order and delivery events and keeps a persistent customer notification inbox synchronized with backend notification APIs. Delivery tracking subscribes to an authorized assignment room and receives live rider locations only while the assignment is active.

## Main user-facing flows

- Browse city shops, menus, and a food catalogue; search and build a cart.
- Sign in/up, recover a password with email OTP, and use Google identity sign-in where configured.
- Validate cart availability and city at checkout, then complete Razorpay checkout or submit a COD order.
- Manage a shop and its items, process incoming shop orders, and monitor delivery assignment.
- Accept delivery jobs, complete OTP-verified handoff, view delivery history, and share active delivery location.
- Follow order progress and manage customer notification preferences and read state.

## Environment and configuration

Copy the example file before starting the development server:

```bash
Copy-Item .env.example .env
```

| Variable | Purpose |
| --- | --- |
| `VITE_GOOGLE_MAPS_API_KEY` | Public browser key used by the order tracking map; restrict it to the deployed origins and APIs described in [`docs/google-maps.md`](docs/google-maps.md). |
| `VITE_GEOAPIKEY` | Browser key used for Geoapify reverse geocoding in city/address selection and checkout. It is referenced by the code but is not currently listed in `.env.example`. |
| `VITE_FIREBASE_API_KEY` | Firebase web configuration value read by `firebase.js`; other Firebase project identifiers are currently embedded in that source file. This variable is not currently listed in `.env.example`. |

Vite exposes `VITE_` variables to browser code, so only public, origin-restricted keys belong here. The current backend base URL is selected in `src/config.js` rather than through an environment variable. `VITE_RAZORPAY_KEY_ID` is referenced as a fallback in checkout, although the backend checkout response normally supplies the public Razorpay key identifier.

## Installation and commands

```bash
npm install
npm run dev
```

Available package scripts:

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Vite development server with hot module replacement. |
| `npm run build` | Create the production bundle in `dist/`. |
| `npm run preview` | Serve the built bundle locally for preview. |
| `npm run lint` | Run ESLint over the frontend project. |

Run `npm run build` to make a production build. There is no separate frontend test script in `package.json`; focused tests exist under `tests/` and `src/utils/` but are not exposed by a package script.

## Backend connection

The API uses HTTP under `/api/*`, plus Socket.IO on the same backend origin. Backend setup, cookie/CORS expectations, routes, and service requirements are documented in the [backend README](../backend/README.md).
