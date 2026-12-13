# Google Maps delivery tracking

Set `VITE_GOOGLE_MAPS_API_KEY` in the frontend build environment. Vite embeds `VITE_` values into browser assets, so this must be a dedicated, website-restricted browser key and must never contain a backend secret. Restart the dev server or rebuild after changing it.

In Google Cloud, enable billing and the **Maps JavaScript API**, **Directions API (Legacy)**, and **Geocoding API** for the key's project. The map uses the Maps JavaScript API, the Directions service for driving route and ETA, and geocoding when saved delivery or shop coordinates are unavailable.

Restrict the key under Google Cloud Credentials:

- Application restriction: **Websites (HTTP referrers)**. Add the exact production domains and the local development origin (for example `http://localhost:5173/*`) separately.
- API restriction: allow only **Maps JavaScript API**, **Directions API**, and **Geocoding API**.
- Use a separate key per environment, monitor usage, and set suitable quota alerts/limits.

Google Maps Platform is billed by product and usage. Google currently publishes monthly no-cost usage caps for individual SKUs (for example, 10,000 billable events for most Essentials SKUs on pay-as-you-go accounts); caps depend on SKU, account eligibility and region, and can change. Maps use is not guaranteed to remain free. Check the current [pricing](https://developers.google.com/maps/billing-and-pricing/overview) and [usage and billing](https://developers.google.com/maps/documentation/javascript/usage-and-billing) pages, and monitor the Cloud Billing console. A route/ETA request and address geocoding can incur separate usage.

The tracking UI continues using the authenticated order tracking endpoint and assignment-scoped Socket.IO room. No driver or consumer tracking SDK is required.
