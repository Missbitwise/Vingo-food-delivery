const DEFAULT_TTL_MS = 20_000;
const cache = new Map();

export const getPublicCache = (key) => {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return undefined;
  }
  return entry.value;
};

export const setPublicCache = (key, value, ttlMs = DEFAULT_TTL_MS) => {
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
};

export const invalidatePublicDataCache = () => cache.clear();
