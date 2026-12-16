import "dotenv/config";

const allowedNodeEnvironments = new Set(["development", "test", "production"]);
const allowedLogLevels = new Set(["error", "warn", "info", "http", "verbose", "debug", "silly"]);

export const parseClientOrigins = (value, { production = false } = {}) => {
  if (typeof value !== "string" || !value.trim()) return [];
  const entries = value.split(",").map((entry) => entry.trim()).filter(Boolean);
  const origins = [];
  for (const entry of entries) {
    let parsed;
    try { parsed = new URL(entry); }
    catch { throw new Error("CLIENT_ORIGINS must contain comma-separated HTTP(S) origins."); }
    if (!["http:", "https:"].includes(parsed.protocol)
        || parsed.origin !== entry.replace(/\/$/, "")
        || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash
        || (production && parsed.protocol !== "https:")) {
      throw new Error("CLIENT_ORIGINS contains an invalid origin; production origins must use HTTPS.");
    }
    if (!origins.includes(parsed.origin)) origins.push(parsed.origin);
  }
  return origins;
};

const present = (env, name) => typeof env[name] === "string" && env[name].trim().length > 0;

export const validateEnvironment = (env = process.env) => {
  const issues = [];
  const nodeEnv = env.NODE_ENV?.trim();
  if (!nodeEnv) issues.push("NODE_ENV is required (development, test, or production)");
  else if (!allowedNodeEnvironments.has(nodeEnv)) issues.push("NODE_ENV must be development, test, or production");
  const production = nodeEnv === "production";

  for (const name of ["MONGO_URL", "JWT_SECRET"]) {
    if (!present(env, name)) issues.push(`${name} is required`);
  }
  if (present(env, "MONGO_URL")) {
    try {
      const uri = new URL(env.MONGO_URL);
      if (!(["mongodb:", "mongodb+srv:"].includes(uri.protocol) && uri.hostname)) throw new Error();
    } catch {
      issues.push("MONGO_URL must be a valid mongodb:// or mongodb+srv:// connection string");
    }
  }
  if (production && present(env, "JWT_SECRET") && env.JWT_SECRET.length < 32) {
    issues.push("JWT_SECRET must contain at least 32 characters in production");
  }

  let clientOrigins = [];
  if (present(env, "CLIENT_ORIGINS")) {
    try { clientOrigins = parseClientOrigins(env.CLIENT_ORIGINS, { production }); }
    catch (error) { issues.push(error.message); }
    if (production && clientOrigins.length === 0) issues.push("CLIENT_ORIGINS must contain at least one trusted HTTPS origin in production");
  } else if (production) {
    issues.push("CLIENT_ORIGINS is required in production");
  }

  const paymentVariables = ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET"];
  const configuredPaymentVariables = paymentVariables.filter((name) => present(env, name));
  if (production) {
    for (const name of paymentVariables) if (!present(env, name)) issues.push(`${name} is required in production`);
  } else if (configuredPaymentVariables.length > 0 && configuredPaymentVariables.length !== paymentVariables.length) {
    issues.push("RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, and RAZORPAY_WEBHOOK_SECRET must be configured together");
  }

  const cloudinaryVariables = ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"];
  const configuredCloudinaryVariables = cloudinaryVariables.filter((name) => present(env, name));
  if (production) {
    for (const name of cloudinaryVariables) if (!present(env, name)) issues.push(`${name} is required in production`);
  } else if (configuredCloudinaryVariables.length > 0 && configuredCloudinaryVariables.length !== cloudinaryVariables.length) {
    issues.push("CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET must be configured together");
  }

  const mailVariables = ["EMAIL", "PASS"];
  const configuredMailVariables = mailVariables.filter((name) => present(env, name));
  if (production) {
    for (const name of mailVariables) if (!present(env, name)) issues.push(`${name} is required in production`);
  } else if (configuredMailVariables.length > 0 && configuredMailVariables.length !== mailVariables.length) {
    issues.push("EMAIL and PASS must be configured together");
  }

  if (production && !present(env, "OTP_HMAC_SECRET")) issues.push("OTP_HMAC_SECRET is required in production");
  if (present(env, "OTP_HMAC_SECRET") && env.OTP_HMAC_SECRET.length < 32) {
    issues.push("OTP_HMAC_SECRET must contain at least 32 characters");
  }
  if (production && !present(env, "GOOGLE_CLIENT_ID")) issues.push("GOOGLE_CLIENT_ID is required for verified administrator provisioning in production");
  if (present(env, "GOOGLE_CLIENT_ID") && !env.GOOGLE_CLIENT_ID.trim()) issues.push("GOOGLE_CLIENT_ID cannot be blank when configured");
  if (production && !present(env, "ADMIN_EMAIL")) issues.push("ADMIN_EMAIL is required in production");
  if (present(env, "ADMIN_EMAIL") && env.ADMIN_EMAIL.trim().toLowerCase() !== "urmilarajapurkar953@gmail.com") issues.push("ADMIN_EMAIL must be urmilarajapurkar953@gmail.com");

  if (present(env, "PORT") && (!/^\d+$/.test(env.PORT) || Number(env.PORT) < 1 || Number(env.PORT) > 65535)) {
    issues.push("PORT must be an integer between 1 and 65535");
  }
  if (present(env, "DELIVERY_ASSIGNMENT_ACCEPTANCE_WINDOW_MS")
      && (!/^\d+$/.test(env.DELIVERY_ASSIGNMENT_ACCEPTANCE_WINDOW_MS)
        || Number(env.DELIVERY_ASSIGNMENT_ACCEPTANCE_WINDOW_MS) < 10_000
        || Number(env.DELIVERY_ASSIGNMENT_ACCEPTANCE_WINDOW_MS) > 15 * 60_000)) {
    issues.push("DELIVERY_ASSIGNMENT_ACCEPTANCE_WINDOW_MS must be between 10000 and 900000 milliseconds");
  }
  if (present(env, "DELIVERY_RIDER_HEARTBEAT_TIMEOUT_MS")
      && (!/^\d+$/.test(env.DELIVERY_RIDER_HEARTBEAT_TIMEOUT_MS)
        || Number(env.DELIVERY_RIDER_HEARTBEAT_TIMEOUT_MS) < 30_000
        || Number(env.DELIVERY_RIDER_HEARTBEAT_TIMEOUT_MS) > 15 * 60_000)) {
    issues.push("DELIVERY_RIDER_HEARTBEAT_TIMEOUT_MS must be between 30000 and 900000 milliseconds");
  }
  if (present(env, "LOG_LEVEL") && !allowedLogLevels.has(env.LOG_LEVEL.trim())) {
    issues.push("LOG_LEVEL must be a supported Winston level");
  }

  return { valid: issues.length === 0, issues, nodeEnv, clientOrigins };
};
