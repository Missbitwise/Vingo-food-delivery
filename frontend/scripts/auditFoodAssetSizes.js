import fs from "node:fs";
import { createFoodImageMap, normalizeFoodName, resolveFoodImage } from "../src/utils/foodImageResolver.js";
import { APPROVED_FOOD_ITEM_NAMES } from "../../backend/utils/approvedFoodCatalogue.js";

const directory = new URL("../src/assets/food/", import.meta.url);
const files = fs.readdirSync(directory).filter((filename) => /\.(png|jpe?g|webp)$/i.test(filename));
const groups = new Map();
for (const filename of files) {
  const key = normalizeFoodName(filename.replace(/\.(png|jpe?g|webp)$/i, "").replace(/(?:-?png|-photo)+$/i, ""));
  groups.set(key, [...(groups.get(key) || []), filename]);
}
const large = files.map((filename) => ({ filename, bytes: fs.statSync(new URL(filename, directory)).size }))
  .filter(({ bytes }) => bytes > 300_000)
  .sort((a, b) => b.bytes - a.bytes);
const imageMap = createFoodImageMap(Object.fromEntries(files.map((filename) => [`../assets/food/${filename}`, filename])));
const matchedApprovedNames = APPROVED_FOOD_ITEM_NAMES.filter((name) => resolveFoodImage(name, imageMap));
console.log(JSON.stringify({
  fileCount: files.length,
  normalizedNameConflicts: [...groups].filter(([, names]) => names.length > 1),
  approvedDishMatches: matchedApprovedNames.length,
  approvedDishNamesWithoutImages: APPROVED_FOOD_ITEM_NAMES.filter((name) => !resolveFoodImage(name, imageMap)),
  largeAssets: large,
}, null, 2));
