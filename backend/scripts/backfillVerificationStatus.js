import "dotenv/config";
import { connectDB } from "../config/db.js";
import User from "../models/user.model.js";
import Shop from "../models/shop.model.js";
import logger from "../config/logger.js";

// Conservative migration: legacy partner accounts remain usable for login but
// require an explicit admin review before business operations are enabled.
try {
  if (!await connectDB()) throw new Error("Database connection and index initialization failed.");
  const [users, shops] = await Promise.all([
    User.updateMany({ role: { $in: ["owner", "deliveryBoy"] }, verificationStatus: { $exists: false } }, { $set: { verificationStatus: "pending" } }),
    Shop.updateMany({ verificationStatus: { $exists: false } }, { $set: { verificationStatus: "pending" } }),
  ]);
  logger.info("Verification status backfill completed", { users: users.modifiedCount, shops: shops.modifiedCount });
  process.exitCode = 0;
} catch (error) {
  logger.error("Verification status backfill failed", { error });
  process.exitCode = 1;
} finally {
  const mongoose = (await import("mongoose")).default;
  await mongoose.disconnect();
}
