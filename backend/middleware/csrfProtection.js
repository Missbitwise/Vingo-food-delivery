import { isAllowedRequestOrigin } from "../config/origins.js";

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

export const csrfProtection = (req, res, next) => {
  if (safeMethods.has(req.method.toUpperCase())) return next();
  return requireTrustedOrigin(req, res, next);
};

export const requireTrustedOrigin = (req, res, next) => {
  const originHeader = req.get("origin");
  const refererHeader = req.get("referer");
  const source = originHeader || refererHeader;
  if (!source) {
    return res.status(403).json({ success: false, code: "CSRF_ORIGIN_REQUIRED", message: "A trusted request origin is required." });
  }

  let origin;
  try { origin = new URL(source).origin; }
  catch { return res.status(403).json({ success: false, code: "CSRF_ORIGIN_REJECTED", message: "Request origin is not allowed." }); }
  // Sec-Fetch-Site reports cross-origin frontend/backend deployments as
  // cross-site. The exact configured origin allowlist is the trust boundary;
  // this browser metadata must not override an explicit allowlist match.
  if (originHeader === "null" || !isAllowedRequestOrigin(origin, req)) {
    return res.status(403).json({ success: false, code: "CSRF_ORIGIN_REJECTED", message: "Request origin is not allowed." });
  }
  return next();
};

export default csrfProtection;
