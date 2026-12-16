const GOOGLE_TOKEN_INFO_URL = "https://oauth2.googleapis.com/tokeninfo";
const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
export const isConfiguredAdminIdentity = (verifiedEmail, configuredEmail = process.env.ADMIN_EMAIL || "urmilarajapurkar953@gmail.com") =>
  String(verifiedEmail || "").trim().toLowerCase() === String(configuredEmail || "").trim().toLowerCase();

/** Verify a Google ID token with Google's token-info endpoint and return only verified identity claims. */
export async function verifyGoogleIdentity(idToken, fetchImpl = fetch) {
  const audience = process.env.GOOGLE_CLIENT_ID;
  if (!audience) throw new Error("Google authentication is not configured.");
  if (typeof idToken !== "string" || !idToken.trim()) throw new Error("A Google ID token is required.");

  const url = new URL(GOOGLE_TOKEN_INFO_URL);
  url.searchParams.set("id_token", idToken);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("Google ID token verification failed.");

  const claims = await response.json();
  const expiresAt = Number(claims.exp);
  const checks = {
    audienceMatches: claims.aud === audience,
    issuerAllowed: GOOGLE_ISSUERS.has(claims.iss),
    expirationPresentAndNumeric: Number.isFinite(expiresAt),
    notExpired: Number.isFinite(expiresAt) && expiresAt > Math.floor(Date.now() / 1000),
    emailVerified: claims.email_verified === true || claims.email_verified === "true",
    subjectPresent: typeof claims.sub === "string" && Boolean(claims.sub),
    emailPresent: typeof claims.email === "string" && Boolean(claims.email),
  };
  if (Object.values(checks).some((passed) => !passed)) {
    throw new Error("Google ID token identity is invalid or unverified.");
  }

  const email = claims.email.trim().toLowerCase();
  const verifiedName = typeof claims.name === "string" ? claims.name.trim() : "";
  const fallbackName = email.split("@", 1)[0].trim().slice(0, 120) || "Google user";
  return {
    googleId: claims.sub,
    email,
    fullName: (verifiedName || fallbackName).slice(0, 120),
  };
}
