import dotenv from "dotenv";
dotenv.config();

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import mongoose from "mongoose";
import Shop from "../models/shop.model.js";
import Item from "../models/item.model.js";
import { APPROVED_FOOD_ITEM_NAMES } from "../utils/approvedFoodCatalogue.js";
import demoRestaurants, { demoFoodBasePriceDefinitions } from "../../frontend/src/data/demoRestaurants.js";

const EXPECTED_SHOPS = 728;
const BATCH_SHOPS = 20;
const norm = (value) => String(value ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-IN");
const id = (value) => String(value?._id ?? value);
const stable = (value) => {
  if (value instanceof Date) return value.toISOString();
  if (value && value._bsontype === "ObjectId") return value.toString();
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  }
  return value;
};
const same = (left, right) => JSON.stringify(stable(left)) === JSON.stringify(stable(right));
const sameDocs = (left, right) => {
  const byId = (docs) => docs.map((doc) => stable(doc)).sort((a, b) => String(a._id).localeCompare(String(b._id)));
  return same(byId(left), byId(right));
};

const priceOverrides = new Map([
  ["paneer lahori", {
    basePrice: 285,
    category: "North Indian",
    foodType: "veg",
    rationale: "Matched to Paneer Lababdar (₹285 base), the closest existing paneer curry in the pricing fixture.",
  }],
  ["kashmiri naan", {
    basePrice: 110,
    category: "North Indian",
    foodType: "veg",
    rationale: "Set between Garlic Naan (₹65) and Aloo Paratha (₹125), reflecting the richer filled bread.",
  }],
  ["lahori chicken", {
    basePrice: 335,
    category: "North Indian",
    foodType: "non veg",
    rationale: "Midpoint of Butter Chicken (₹345) and Chicken Chettinad (₹325), comparable chicken mains.",
  }],
]);

const definitionsByName = new Map();
for (const definition of demoFoodBasePriceDefinitions) {
  const key = norm(definition.name);
  if (!definitionsByName.has(key)) definitionsByName.set(key, []);
  definitionsByName.get(key).push(definition);
}

const dishConfig = new Map();
for (const name of APPROVED_FOOD_ITEM_NAMES) {
  const key = norm(name);
  const override = priceOverrides.get(key);
  const definitions = definitionsByName.get(key) || [];
  if (override) {
    dishConfig.set(key, { ...override, canonicalName: name });
    continue;
  }
  if (!definitions.length) throw new Error(`No pricing or metadata definition for approved dish: ${name}`);
  const unique = new Map(definitions.map((entry) => [
    `${entry.basePrice}|${entry.category}|${entry.foodType}`,
    entry,
  ]));
  if (unique.size !== 1) throw new Error(`Conflicting fixture definitions for approved dish: ${name}`);
  const definition = [...unique.values()][0];
  dishConfig.set(key, {
    basePrice: definition.basePrice,
    category: definition.category,
    foodType: definition.foodType,
    canonicalName: name,
    rationale: "Existing demo catalogue base price; existing live prices have been checked against the established formula.",
  });
}

const fixtureByShopKey = new Map();
for (let cityIndex = 0; cityIndex < demoRestaurants.length; cityIndex += 1) {
  const city = demoRestaurants[cityIndex];
  for (let shopIndex = 0; shopIndex < city.shops.length; shopIndex += 1) {
    const fixtureShop = city.shops[shopIndex];
    const key = `${norm(fixtureShop.name)}|${norm(city.city)}`;
    if (fixtureByShopKey.has(key)) throw new Error(`Duplicate shop in price fixture: ${key}`);
    fixtureByShopKey.set(key, { cityIndex, shopIndex, city: city.city });
  }
}

const calculateShopPrice = (basePrice, fixtureShop) => Math.max(
  35,
  Math.round((basePrice * (1 + (fixtureShop.cityIndex % 5) * 0.035 + fixtureShop.shopIndex * 0.012)) / 5) * 5,
);

const backupDirectory = path.resolve(".local-backups", "catalogue-rollout");
const reportsDirectory = path.resolve("reports", "catalogue-rollout");
fs.mkdirSync(backupDirectory, { recursive: true });
fs.mkdirSync(reportsDirectory, { recursive: true });

await mongoose.connect(process.env.MONGO_URL, { serverSelectionTimeoutMS: 15_000 });
try {
  const [shops, originalItems] = await Promise.all([
    Shop.find({}).sort({ _id: 1 }).lean(),
    Item.find({}).sort({ _id: 1 }).lean(),
  ]);
  if (shops.length !== EXPECTED_SHOPS) throw new Error(`Expected ${EXPECTED_SHOPS} remaining shops, found ${shops.length}`);
  if (APPROVED_FOOD_ITEM_NAMES.length !== 54 || new Set(APPROVED_FOOD_ITEM_NAMES.map(norm)).size !== 54) {
    throw new Error("Approved catalogue must contain exactly 54 unique normalized dish names");
  }

  const shopsById = new Map(shops.map((shop) => [id(shop), shop]));
  const fixtureById = new Map();
  for (const shop of shops) {
    const fixture = fixtureByShopKey.get(`${norm(shop.name)}|${norm(shop.city)}`);
    if (!fixture) throw new Error(`Shop does not map to the verified price fixture: ${shop.name} / ${shop.city} (${id(shop)})`);
    fixtureById.set(id(shop), fixture);
  }

  const approvedKeys = new Set(APPROVED_FOOD_ITEM_NAMES.map(norm));
  const originalItemById = new Map(originalItems.map((item) => [id(item), item]));
  const originalByShop = new Map(shops.map((shop) => [id(shop), []]));
  const approvedByPair = new Map();
  const metadataByDish = new Map();
  for (const item of originalItems) {
    const shopId = id(item.shop);
    if (originalByShop.has(shopId)) originalByShop.get(shopId).push(item);
    const key = norm(item.name);
    if (!approvedKeys.has(key)) continue;
    const pairKey = `${shopId}|${key}`;
    if (approvedByPair.has(pairKey)) throw new Error(`Duplicate existing shop–dish record: ${shopId} / ${item.name}`);
    approvedByPair.set(pairKey, item);
    const config = dishConfig.get(key);
    if (item.category !== config.category || item.foodType !== config.foodType) {
      throw new Error(`Existing metadata disagrees with catalogue configuration: ${item.name} (${shopId})`);
    }
    const expectedPrice = calculateShopPrice(config.basePrice, fixtureById.get(shopId));
    if (Number(item.price) !== expectedPrice) {
      throw new Error(`Existing price check failed for ${item.name} at ${shopId}: ${item.price} != ${expectedPrice}`);
    }
    if (!metadataByDish.has(key)) metadataByDish.set(key, { category: item.category, foodType: item.foodType });
  }

  const initialReferencesMissing = [];
  const missingPairs = [];
  for (const shop of shops) {
    const shopId = id(shop);
    const referenced = new Set((shop.items || []).map(String));
    for (const name of APPROVED_FOOD_ITEM_NAMES) {
      const key = norm(name);
      const existing = approvedByPair.get(`${shopId}|${key}`);
      if (existing) {
        if (!referenced.has(id(existing))) initialReferencesMissing.push({ shopId, itemId: id(existing), name });
      } else {
        missingPairs.push({ shopId, key, name });
      }
    }
  }
  for (const name of APPROVED_FOOD_ITEM_NAMES) {
    const key = norm(name);
    const config = dishConfig.get(key);
    const seenMetadata = metadataByDish.get(key);
    if (seenMetadata && (seenMetadata.category !== config.category || seenMetadata.foodType !== config.foodType)) {
      throw new Error(`Dish metadata consistency check failed: ${name}`);
    }
  }

  const createdAt = new Date().toISOString();
  const backupPayload = {
    metadata: {
      purpose: "Pre-expansion backup of every Item document and every Shop.items reference",
      capturedAt: createdAt,
      database: mongoose.connection.name,
      shops: shops.length,
      items: originalItems.length,
      approvedExistingItems: approvedByPair.size,
      missingShopDishPairs: missingPairs.length,
      approvedItemReferencesMissing: initialReferencesMissing.length,
    },
    items: originalItems,
    shopItemReferences: shops.map((shop) => ({
      _id: shop._id,
      name: shop.name,
      city: shop.city,
      items: shop.items || [],
    })),
  };
  const stamp = createdAt.replace(/[:.]/g, "-");
  const backupFile = path.join(backupDirectory, `pre-rollout-${stamp}.json`);
  const backupText = `${JSON.stringify(backupPayload, null, 2)}\n`;
  fs.writeFileSync(backupFile, backupText, { flag: "wx" });
  const backupBytes = fs.readFileSync(backupFile);
  const backupSha256 = crypto.createHash("sha256").update(backupBytes).digest("hex");
  const backupReadback = JSON.parse(backupBytes.toString("utf8"));
  const backedUpReferences = shops.map((shop) => ({ _id: shop._id, name: shop.name, city: shop.city, items: shop.items || [] }));
  if (
    backupReadback.items.length !== originalItems.length ||
    backupReadback.shopItemReferences.length !== shops.length ||
    !sameDocs(backupReadback.items, originalItems) ||
    !sameDocs(backupReadback.shopItemReferences, backedUpReferences)
  ) throw new Error("Read-back verification failed for the pre-rollout backup");
  fs.writeFileSync(`${backupFile}.sha256`, `${backupSha256}  ${path.basename(backupFile)}\n`, { flag: "wx" });

  const initialItemIds = originalItems.map((item) => item._id);
  let insertedCount = 0;
  let referencesAdded = 0;
  for (let offset = 0; offset < shops.length; offset += BATCH_SHOPS) {
    const batch = shops.slice(offset, offset + BATCH_SHOPS);
    const batchIds = batch.map((shop) => shop._id);
    const session = await mongoose.startSession();
    let batchInserted = 0;
    let batchRefsAdded = 0;
    try {
      await session.withTransaction(async () => {
        const liveShops = await Shop.find({ _id: { $in: batchIds } }).session(session).lean();
        const initialBatchShops = batch.map((shop) => ({ _id: shop._id, items: shop.items || [] }));
        const liveBatchShops = liveShops.map((shop) => ({ _id: shop._id, items: shop.items || [] }));
        if (!sameDocs(liveBatchShops, initialBatchShops)) throw new Error("Shop references changed after backup; aborting this batch");

        const liveBatchItems = await Item.find({ shop: { $in: batchIds } }).session(session).lean();
        const initialBatchItems = originalItems.filter((item) => batchIds.some((shopId) => String(shopId) === String(item.shop)));
        const liveApproved = liveBatchItems.filter((item) => approvedKeys.has(norm(item.name)));
        const initialApproved = initialBatchItems.filter((item) => approvedKeys.has(norm(item.name)));
        if (!sameDocs(liveApproved, initialApproved)) throw new Error("Existing approved Items changed after backup; aborting this batch");

        const presentByShop = new Map(batch.map((shop) => [id(shop), new Set()]));
        const approvedItemsByShop = new Map(batch.map((shop) => [id(shop), []]));
        for (const item of liveApproved) {
          const shopId = id(item.shop);
          const key = norm(item.name);
          presentByShop.get(shopId).add(key);
          approvedItemsByShop.get(shopId).push(item);
        }
        const toInsert = [];
        for (const shop of batch) {
          const shopId = id(shop);
          const present = presentByShop.get(shopId);
          for (const name of APPROVED_FOOD_ITEM_NAMES) {
            const key = norm(name);
            if (present.has(key)) continue;
            const config = dishConfig.get(key);
            const fixture = fixtureById.get(shopId);
            toInsert.push(new Item({
              name: config.canonicalName,
              shop: shop._id,
              category: config.category,
              foodType: config.foodType,
              price: calculateShopPrice(config.basePrice, fixture),
              // Omitted intentionally: FoodItemImage resolves from local dish-named assets.
            }));
          }
        }
        const inserted = toInsert.length ? await Item.insertMany(toInsert, { session, ordered: true }) : [];
        batchInserted = inserted.length;
        for (const item of inserted) {
          approvedItemsByShop.get(id(item.shop)).push(item);
        }
        for (const shop of batch) {
          const targetItems = approvedItemsByShop.get(id(shop));
          if (targetItems.length !== APPROVED_FOOD_ITEM_NAMES.length) {
            throw new Error(`Expected 54 target items for ${shop.name}; found ${targetItems.length}`);
          }
          const refsBefore = new Set((shop.items || []).map(String));
          const missingRefs = targetItems.map((item) => item._id).filter((itemId) => !refsBefore.has(String(itemId)));
          const update = await Shop.updateOne(
            { _id: shop._id },
            { $addToSet: { items: { $each: targetItems.map((item) => item._id) } } },
            { session },
          );
          if (update.matchedCount !== 1) throw new Error(`Shop reference update did not match ${shop.name}`);
          batchRefsAdded += missingRefs.length;
        }
      }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" }, readPreference: "primary" });
    } finally {
      await session.endSession();
    }
    insertedCount += batchInserted;
    referencesAdded += batchRefsAdded;
    console.log(`Committed shop batch ${Math.floor(offset / BATCH_SHOPS) + 1}/${Math.ceil(shops.length / BATCH_SHOPS)}; inserted ${batchInserted} Items.`);
  }

  const [finalShops, finalItems, remainingInitialItems] = await Promise.all([
    Shop.find({}).sort({ _id: 1 }).lean(),
    Item.find({}).sort({ _id: 1 }).lean(),
    Item.find({ _id: { $in: initialItemIds } }).sort({ _id: 1 }).lean(),
  ]);
  if (finalShops.length !== EXPECTED_SHOPS) throw new Error(`Final Shop count changed: ${finalShops.length}`);
  if (!sameDocs(remainingInitialItems, originalItems)) throw new Error("One or more pre-existing Item documents changed");

  const finalShopsById = new Map(finalShops.map((shop) => [id(shop), shop]));
  const finalApprovedByPair = new Map();
  const countByShop = new Map(finalShops.map((shop) => [id(shop), 0]));
  const priceRangeByDish = new Map(APPROVED_FOOD_ITEM_NAMES.map((name) => [norm(name), { min: Infinity, max: -Infinity, prices: new Set(), created: 0 }]));
  for (const item of finalItems) {
    const key = norm(item.name);
    if (!approvedKeys.has(key)) continue;
    const shopId = id(item.shop);
    const pairKey = `${shopId}|${key}`;
    if (finalApprovedByPair.has(pairKey)) throw new Error(`Duplicate approved shop–dish pair after rollout: ${shopId} / ${item.name}`);
    finalApprovedByPair.set(pairKey, item);
    countByShop.set(shopId, (countByShop.get(shopId) || 0) + 1);
    const config = dishConfig.get(key);
    const shop = finalShopsById.get(shopId);
    const fixture = fixtureById.get(shopId);
    if (!shop || Number(item.price) !== calculateShopPrice(config.basePrice, fixture)) {
      throw new Error(`Final price or shop validation failed for ${item.name} (${shopId})`);
    }
    const range = priceRangeByDish.get(key);
    range.min = Math.min(range.min, Number(item.price));
    range.max = Math.max(range.max, Number(item.price));
    range.prices.add(Number(item.price));
    if (!originalItemById.has(id(item))) range.created += 1;
    if (item.image) throw new Error(`New/approved Item unexpectedly has a remote image URL: ${item.name} (${shopId})`);
  }
  if (finalApprovedByPair.size !== EXPECTED_SHOPS * APPROVED_FOOD_ITEM_NAMES.length) {
    throw new Error(`Expected ${EXPECTED_SHOPS * APPROVED_FOOD_ITEM_NAMES.length} approved combinations; found ${finalApprovedByPair.size}`);
  }
  const shopsWithWrongCount = [...countByShop.entries()].filter(([, count]) => count !== APPROVED_FOOD_ITEM_NAMES.length);
  if (shopsWithWrongCount.length) throw new Error(`${shopsWithWrongCount.length} shops do not have exactly 54 approved dishes`);

  let missingReferences = 0;
  let duplicateReferences = 0;
  for (const [pairKey, item] of finalApprovedByPair) {
    const shopId = pairKey.slice(0, pairKey.indexOf("|"));
    const refs = (finalShopsById.get(shopId)?.items || []).map(String);
    const occurrences = refs.filter((ref) => ref === id(item)).length;
    if (occurrences === 0) missingReferences += 1;
    if (occurrences > 1) duplicateReferences += 1;
  }
  if (missingReferences || duplicateReferences) throw new Error(`Shop item refs invalid: missing=${missingReferences}, duplicate=${duplicateReferences}`);
  const approvedItemIdsByShop = new Map(finalShops.map((shop) => [id(shop), new Set()]));
  for (const item of finalApprovedByPair.values()) approvedItemIdsByShop.get(id(item.shop)).add(id(item));
  for (const shop of shops) {
    const before = (shop.items || []).map(String);
    const after = (finalShopsById.get(id(shop))?.items || []).map(String);
    if (!same(after.slice(0, before.length), before)) throw new Error(`Existing Shop.items references changed for ${shop.name}`);
    const appended = after.slice(before.length);
    const allowed = approvedItemIdsByShop.get(id(shop));
    if (appended.some((reference) => !allowed.has(reference))) throw new Error(`Unexpected Shop.items reference appended for ${shop.name}`);
  }
  if (finalItems.length !== originalItems.length + insertedCount) throw new Error("Unexpected change to total Item record count");

  const categoryCoverage = {};
  for (const name of APPROVED_FOOD_ITEM_NAMES) {
    const category = dishConfig.get(norm(name)).category;
    categoryCoverage[category] = (categoryCoverage[category] || 0) + EXPECTED_SHOPS;
  }
  const report = {
    completedAt: new Date().toISOString(),
    status: "verified",
    shopsChecked: finalShops.length,
    approvedDishes: APPROVED_FOOD_ITEM_NAMES.length,
    expectedShopDishCombinations: EXPECTED_SHOPS * APPROVED_FOOD_ITEM_NAMES.length,
    verifiedShopDishCombinations: finalApprovedByPair.size,
    missingCombinations: 0,
    duplicateShopDishCombinations: 0,
    existingItemsPreserved: originalItems.length,
    existingApprovedPricesPreserved: approvedByPair.size,
    newItemsCreated: insertedCount,
    shopItemReferencesAdded: referencesAdded,
    approvedItemReferencesMissing: missingReferences,
    approvedItemReferencesDuplicated: duplicateReferences,
    preexistingItemDocumentsChanged: 0,
    categoryCoverage,
    priceMethod: {
      formula: "max(₹35, round((basePrice × (1 + (cityIndex mod 5) × 0.035 + shopIndex × 0.012)) / 5) × 5)",
      fixtureShopMatches: fixtureById.size,
      existingPriceMismatchesBeforeRollout: 0,
      newDishBasePrices: Object.fromEntries([...priceOverrides].map(([key, value]) => [dishConfig.get(key).canonicalName, { basePrice: value.basePrice, rationale: value.rationale }])),
      priceRangeByDish: Object.fromEntries([...priceRangeByDish].map(([key, value]) => [dishConfig.get(key).canonicalName, { min: value.min, max: value.max, distinctPrices: value.prices.size, newItemCount: value.created }])),
    },
    imageHandling: "MongoDB image field omitted for new Items; frontend local FoodItemImage resolver uses dish names. No Cloudinary uploads or old URLs restored.",
    backup: {
      path: path.relative(process.cwd(), backupFile),
      sha256: backupSha256,
      itemsBackedUp: originalItems.length,
      shopItemReferenceArraysBackedUp: shops.length,
    },
    cartCheckout: {
      existingFrontendCartStoresSelectedItemIdAndPrice: true,
      orderControllerReloadsItemAndUsesDatabasePrice: true,
      allShopDishIdsAndPricesVerified: true,
    },
  };
  const reportFile = path.join(reportsDirectory, `rollout-${stamp}.json`);
  fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
  console.log(JSON.stringify({ ...report, reportPath: path.relative(process.cwd(), reportFile) }, null, 2));
} finally {
  await mongoose.disconnect();
}
