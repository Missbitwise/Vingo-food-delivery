export const hasValidOptionalCoordinates = (address = {}) => {
  const hasLatitude = address.lat !== undefined && address.lat !== null && address.lat !== "";
  const hasLongitude = address.lon !== undefined && address.lon !== null && address.lon !== "";
  if (!hasLatitude && !hasLongitude) return true;
  if (!hasLatitude || !hasLongitude) return false;
  const lat = Number(address.lat);
  const lon = Number(address.lon);
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
};

export const deliveryAddressForStorage = (address) => ({
  text: address.text.trim(),
  city: address.city.trim(),
  ...(address.lat !== undefined && address.lat !== null && address.lat !== ""
    ? { lat: Number(address.lat), lon: Number(address.lon) }
    : {}),
});
