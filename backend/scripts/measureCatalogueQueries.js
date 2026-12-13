import "dotenv/config";
import mongoose from "mongoose";
import Shop from "../models/shop.model.js";
import Item from "../models/item.model.js";
import { approvedFoodItemFilter } from "../utils/approvedFoodCatalogue.js";

const uri = process.env.MONGO_URL || process.env.MONGODB_URI;
const city = process.argv[2] || "Jaipur";
if (!uri) throw new Error("MONGO_URL or MONGODB_URI must be configured.");

const summarize = (result) => {
  const stats = result.executionStats;
  return {
    nReturned: stats.nReturned,
    totalKeysExamined: stats.totalKeysExamined,
    totalDocsExamined: stats.totalDocsExamined,
    executionTimeMillis: stats.executionTimeMillis,
    winningStage: result.queryPlanner?.winningPlan?.queryPlan?.stage || result.queryPlanner?.winningPlan?.stage,
  };
};

try {
  await mongoose.connect(uri);
  const cityDistribution = await Shop.aggregate([
    { $group: { _id: "$city", count: { $sum: 1 } } },
    { $sort: { count: -1 } },
  ]);
  const catalogueCoverage = await Item.aggregate([
    { $match: approvedFoodItemFilter() },
    { $group: { _id: { shop: "$shop", name: { $toLower: { $trim: { input: "$name" } } } }, count: { $sum: 1 } } },
    { $group: { _id: "$_id.shop", dishes: { $sum: 1 }, duplicateNames: { $sum: { $cond: [{ $gt: ["$count", 1] }, 1, 0] } } } },
    { $group: {
      _id: null,
      shopsWithApprovedDishes: { $sum: 1 },
      minDishesPerShop: { $min: "$dishes" },
      maxDishesPerShop: { $max: "$dishes" },
      duplicateShopDishPairs: { $sum: "$duplicateNames" },
    } },
  ]);
  const approvedItemCount = await Item.countDocuments(approvedFoodItemFilter());
  const totalShopCount = await Shop.countDocuments();
  const cityShops = await Shop.find({ city }).collation({ locale: "en", strength: 2 }).select("_id name image city").sort({ _id: 1 }).lean();
  const firstShop = cityShops[0];
  const report = {
    city,
    distinctCities: cityDistribution.length,
    maxShopsInOneCity: cityDistribution[0] || null,
    catalogueCoverage: {
      totalShops: totalShopCount,
      approvedItemRecords: approvedItemCount,
      approvedShopDishStats: catalogueCoverage[0] || null,
    },
    shopsInCity: cityShops.length,
    firstShopId: firstShop?._id?.toString(),
    cityShopsExplain: summarize(await Shop.find({ city }).collation({ locale: "en", strength: 2 }).sort({ _id: 1 }).explain("executionStats")),
  };
  if (firstShop) {
    report.singleShopMenuExplain = summarize(await Item.find({ shop: firstShop._id, ...approvedFoodItemFilter() }).sort({ name: 1 }).explain("executionStats"));
    report.cityItemsExplain = summarize(await Item.find({ shop: { $in: cityShops.map(({ _id }) => _id) }, ...approvedFoodItemFilter() }).sort({ shop: 1, name: 1 }).explain("executionStats"));
    const start = performance.now();
    const menu = await Item.find({ shop: firstShop._id, ...approvedFoodItemFilter() }).select("_id name image shop category price foodType").sort({ name: 1 }).lean();
    report.singleShopMenu = { rows: menu.length, responseBytes: Buffer.byteLength(JSON.stringify(menu)), queryAndSerializeMs: Number((performance.now() - start).toFixed(2)) };
    const startCatalogue = performance.now();
    const catalogueSource = await Item.find({ shop: firstShop._id, ...approvedFoodItemFilter() }).select("_id name image shop category price foodType").sort({ name: 1 }).lean();
    report.catalogueSource = { rows: catalogueSource.length, queryAndSerializeMs: Number((performance.now() - startCatalogue).toFixed(2)) };
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  await mongoose.disconnect();
}
