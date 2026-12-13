import "dotenv/config";
import mongoose from "mongoose";
import Shop from "../models/shop.model.js";
import Item from "../models/item.model.js";

const uri = process.env.MONGO_URL || process.env.MONGODB_URI;
if (!uri) throw new Error("MONGO_URL or MONGODB_URI must be configured.");

try {
  await mongoose.connect(uri);
  const shopIndex = await Shop.collection.createIndex(
    { city: 1, _id: 1 },
    { name: "shop_city_lookup_ci", collation: { locale: "en", strength: 2 } },
  );
  const itemIndex = await Item.collection.createIndex(
    { shop: 1, name: 1 },
    { name: "item_shop_name_lookup" },
  );
  const [shopIndexes, itemIndexes] = await Promise.all([
    Shop.collection.listIndexes().toArray(),
    Item.collection.listIndexes().toArray(),
  ]);
  if (!shopIndexes.some((index) => index.name === shopIndex) || !itemIndexes.some((index) => index.name === itemIndex)) {
    throw new Error("One or more performance indexes were not confirmed.");
  }
  console.log(JSON.stringify({
    shopIndex,
    itemIndex,
    verified: true,
    shopIndexCount: shopIndexes.length,
    itemIndexCount: itemIndexes.length,
  }, null, 2));
} finally {
  await mongoose.disconnect();
}
