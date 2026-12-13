export const normalizeFoodName = (value = '') => String(value)
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '');

const normalizeFoodFilename = (filename) => normalizeFoodName(
  filename
    .replace(/\.(png|jpe?g|webp)$/i, '')
    // Some downloaded filenames include their format or a descriptive tag before the extension.
    .replace(/(?:-?png|-photo)+$/i, ''),
);

const filenameRank = (path, dishKey) => {
  const filename = path.split('/').pop() || '';
  const rawStem = filename.replace(/\.(png|jpe?g|webp)$/i, '');
  const rawKey = normalizeFoodName(rawStem);
  const extension = filename.match(/\.(png|jpe?g|webp)$/i)?.[1]?.toLowerCase();
  const extensionRank = { webp: 0, jpg: 1, jpeg: 2, png: 3 }[extension] ?? 4;
  return [rawKey === dishKey ? 0 : 1, extensionRank, path];
};

const compareRanks = (left, right) => {
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] < right[index]) return -1;
    if (left[index] > right[index]) return 1;
  }
  return 0;
};

export const createFoodImageMap = (imageModules) => Object.entries(imageModules).reduce((images, [path, url]) => {
  const filename = path.split('/').pop() || '';
  const key = normalizeFoodFilename(filename);
  if (!key) return images;

  const current = images.get(key);
  const candidate = { path, url, rank: filenameRank(path, key) };
  if (!current || compareRanks(candidate.rank, current.rank) < 0) images.set(key, candidate);
  return images;
}, new Map());

export const resolveFoodImage = (name, imageMap) => imageMap.get(normalizeFoodName(name))?.url || '';

export const resolveFoodImageSource = (uploadedImageUrl, name, imageMap, failedImageUrl = '') => {
  let normalizedRemoteUrl = '';
  if (typeof uploadedImageUrl === 'string' && uploadedImageUrl.trim()) {
    try {
      const parsed = new URL(uploadedImageUrl);
      if (['https:', 'http:'].includes(parsed.protocol)) normalizedRemoteUrl = parsed.href;
    } catch {
      // Invalid remote URLs fall back to the local dish-named asset.
    }
  }

  if (normalizedRemoteUrl && normalizedRemoteUrl !== failedImageUrl) return normalizedRemoteUrl;
  const localUrl = resolveFoodImage(name, imageMap);
  return localUrl && localUrl !== failedImageUrl ? localUrl : '';
};
