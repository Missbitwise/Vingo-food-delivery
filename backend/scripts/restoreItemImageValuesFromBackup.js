import fs from "node:fs/promises";
import path from "node:path";

const execute = process.argv.includes("--execute");
const backupIndex = process.argv.indexOf("--backup");
const backupArg = backupIndex >= 0 ? process.argv[backupIndex + 1] : null;
if (!backupArg) throw new Error("Provide --backup <verified-backup.json>.");

const backupPath = path.resolve(backupArg);
const backup = JSON.parse(await fs.readFile(backupPath, "utf8"));
if (backup.collection !== "items" || !Array.isArray(backup.items) || backup.items.length !== backup.itemCount) {
  throw new Error("Backup format or Item count is invalid.");
}
if (backup.items.some(row => !row.imageFieldPresent || typeof row.mongoItemId !== "string")) {
  throw new Error("Backup contains missing image values or invalid Item IDs.");
}
const ids = backup.items.map(row => row.mongoItemId);
if (new Set(ids).size !== ids.length) throw new Error("Backup contains duplicate Item IDs.");

if (!execute) {
  console.log(JSON.stringify({ mode: "plan_only", itemCount: ids.length, databaseConnections: 0, documentsWritten: 0, backupPath }, null, 2));
  process.exit(0);
}

if (!process.env.MONGO_URL) {
  const dotenv = (await import("dotenv")).default;
  dotenv.config({ path: path.resolve(".env"), quiet: true });
}
if (!process.env.MONGO_URL) throw new Error("MONGO_URL is missing from backend/.env");

const mongoose = (await import("mongoose")).default;
await mongoose.connect(process.env.MONGO_URL);
try {
  const collection = mongoose.connection.db.collection("items");
  const objectIds = ids.map(id => new mongoose.Types.ObjectId(id));
  const current = await collection.find({ _id: { $in: objectIds } }, { projection: { image: 1 } }).toArray();
  if (current.length !== backup.itemCount) throw new Error("Current Item IDs do not match the backup; no writes performed.");
  if (current.some(doc => Object.prototype.hasOwnProperty.call(doc, "image"))) {
    throw new Error("At least one Item already has an image field; no writes performed.");
  }

  const session = await mongoose.startSession();
  let matchedCount = 0;
  let modifiedCount = 0;
  try {
    await session.withTransaction(async () => {
      const operations = backup.items.map(row => ({
        updateOne: {
          filter: { _id: new mongoose.Types.ObjectId(row.mongoItemId), image: { $exists: false } },
          update: { $set: { image: row.imageValue } },
        },
      }));
      const result = await collection.bulkWrite(operations, { ordered: true, session });
      matchedCount = result.matchedCount;
      modifiedCount = result.modifiedCount;
      if (matchedCount !== backup.itemCount || modifiedCount !== backup.itemCount) {
        throw new Error("Restore count mismatch; transaction aborted.");
      }
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" }, readPreference: "primary" });
  } finally {
    await session.endSession();
  }

  const restored = await collection.find({ _id: { $in: objectIds } }, { projection: { image: 1 } }).toArray();
  const byId = new Map(restored.map(doc => [String(doc._id), doc.image]));
  const mismatches = backup.items.filter(row => byId.get(row.mongoItemId) !== row.imageValue);
  if (restored.length !== backup.itemCount || mismatches.length) {
    throw new Error(`Post-restore verification failed for ${mismatches.length} images.`);
  }
  console.log(JSON.stringify({ mode: "restored", collection: "items", modifiedField: "image", restoredCount: modifiedCount, verifiedCount: restored.length }, null, 2));
} finally {
  await mongoose.disconnect();
}
