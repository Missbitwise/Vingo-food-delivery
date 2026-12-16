import dotenv from "dotenv";
import mongoose from "mongoose";
import demoRestaurants from "../../frontend/src/data/demoRestaurants.js";
import User from "../models/user.model.js";
import Shop from "../models/shop.model.js";
import Item from "../models/item.model.js";
import logger from "../config/logger.js";

dotenv.config();

async function seedDemoData() {
  if (!process.env.MONGO_URL) {
    throw new Error("MONGO_URL is required. Set it in backend/.env before seeding.");
  }

  await mongoose.connect(process.env.MONGO_URL);
  let shopCount = 0;
  let itemCount = 0;

  for (const cityData of demoRestaurants) {
    for (const shopData of cityData.shops) {
      const [ownerName, ownerKey] = shopData.owner;
      const owner = await User.findOneAndUpdate(
        { email: `demo+${ownerKey}@vingo.example` },
        {
          $set: {
            fullName: ownerName,
            mobile: "9000000000",
            role: "owner",
            verificationStatus: "approved"
          }
        },
        { upsert: true, returnDocument: "after", runValidators: true, setDefaultsOnInsert: true }
      );

      const shop = await Shop.findOneAndUpdate(
        { owner: owner._id },
        {
          $set: {
            name: shopData.name.trim(),
            image: shopData.image,
            owner: owner._id,
            city: cityData.city,
            state: cityData.state,
            address: shopData.address,
            verificationStatus: "approved"
          }
        },
        { upsert: true, returnDocument: "after", runValidators: true, setDefaultsOnInsert: true }
      );
      shopCount += 1;

      const itemIds = [];
      for (const [name, category, price, foodType, image] of shopData.items) {
        const item = await Item.findOneAndUpdate(
          { shop: shop._id, name },
          { $set: { name, image, shop: shop._id, category, price, foodType } },
          { upsert: true, returnDocument: "after", runValidators: true, setDefaultsOnInsert: true }
        );
        itemIds.push(item._id);
        itemCount += 1;
      }

      // Replace removed/renamed seed menu entries for this shop so the public
      // city-items API cannot return orphaned items after the catalog changes.
      await Item.deleteMany({ shop: shop._id, _id: { $nin: itemIds } });
      shop.items = itemIds;
      await shop.save();
    }
  }

  console.log(`Seeded ${shopCount} demo shops and ${itemCount} menu items across ${demoRestaurants.length} cities.`);
}

seedDemoData()
  .catch((error) => {
    logger.error("Demo data seeding failed", { error });
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
