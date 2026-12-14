const configuredApiUrl = import.meta.env.VITE_API_URL?.trim().replace(/\/+$/, "");

if (import.meta.env.PROD && !configuredApiUrl) {
  throw new Error("VITE_API_URL must be configured for production builds.");
}

export const serverUrl = configuredApiUrl || "";

// API calls use Vite's /api proxy in development; Socket.IO shares that proxy.
export const socketUrl = configuredApiUrl || "";
