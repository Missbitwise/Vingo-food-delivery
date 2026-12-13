export const demoShopPhotoIds = Object.freeze([
  'photo-1555396273-367ea4eb4db5',
  'photo-1517248135467-4c7edcad34c4',
  'photo-1559339352-11d035aa65de',
  'photo-1552566626-52f8b828add9',
  'photo-1514933651103-005eec06c04b',
  'photo-1554118811-1e0d58224f24',
]);

export const isDemoShopPhoto = (value) => {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const pathname = new URL(value.trim()).pathname;
    return demoShopPhotoIds.some((photoId) => pathname.includes(photoId));
  } catch {
    return demoShopPhotoIds.some((photoId) => value.includes(photoId));
  }
};
