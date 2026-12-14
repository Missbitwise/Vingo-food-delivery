const normalize = (value) => String(value || "").trim().toLocaleLowerCase("en-IN").replace(/[.,]/g, " ").replace(/\s+/g, " ");

// Geo results often contain a suburb or district instead of Vingo's service
// city. Keep those coverage decisions explicit and easy to extend.
const CITY_ALIASES = new Map([
  ["mira bhayandar", "mumbai"], ["mira-bhayandar", "mumbai"], ["bhayandar", "mumbai"],
  ["navi mumbai", "mumbai"], ["thane", "mumbai"], ["bombay", "mumbai"],
  ["bangalore", "bengaluru"], ["bengaluru urban", "bengaluru"],
  ["new delhi", "delhi"], ["central delhi", "delhi"], ["east delhi", "delhi"],
  ["north delhi", "delhi"], ["north east delhi", "delhi"], ["north west delhi", "delhi"],
  ["south delhi", "delhi"], ["south east delhi", "delhi"], ["south west delhi", "delhi"],
  ["west delhi", "delhi"],
]);

export function resolveSupportedCity(address, supportedCities) {
  const supported = Array.isArray(supportedCities) ? supportedCities : [];
  const candidates = [address?.city, address?.municipality, address?.county, address?.state_district,
    address?.suburb, address?.district, address?.neighbourhood, address?.neighborhood]
    .map(normalize).filter(Boolean);
  for (const candidate of candidates) {
    const exactMatch = supported.find((city) => normalize(city) === candidate);
    if (exactMatch) return exactMatch;
    const canonical = CITY_ALIASES.get(candidate) || candidate;
    const match = supported.find((city) => {
      const key = normalize(city);
      return key === canonical || (CITY_ALIASES.get(key) || key) === canonical;
    });
    if (match) return match;
  }
  return null;
}

export function chooseBrowsingCity({ manualCity, detectedCity, savedCity, supportedCities }) {
  const supported = (city) => Array.isArray(supportedCities)
    ? supportedCities.find((entry) => normalize(entry) === normalize(city)) || null
    : null;
  return supported(manualCity) || supported(detectedCity) || supported(savedCity) || null;
}
