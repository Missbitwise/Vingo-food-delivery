import Shop from "../models/shop.model.js";
import mongoose from "mongoose";
import uploadOnCloudinary from "../utils/cloudinary.js";
import Item from "../models/item.model.js";
import { getPublicCache, setPublicCache, invalidatePublicDataCache } from "../utils/publicDataCache.js";
import {
    approvedFoodItemFilter,
    buildApprovedFoodCatalogue,
} from "../utils/approvedFoodCatalogue.js";
import fs from "fs";
import { isCloudinaryImageUrl, isSupportedImageBuffer } from "../utils/imageValidation.js";
import { v2 as cloudinary } from 'cloudinary'; // 👈 Added for memory stream fallback
import logger from "../config/logger.js";
import { ownedItemFilter, ownerShopFilter } from "../utils/accessControl.js";

const normalizeCity = (city) => String(city || "").trim().replace(/\s+/g, " ");
const normalizeCityKey = (city) => normalizeCity(city).toLocaleLowerCase("en-IN");
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cityMatchQuery = (city) => ({ city: { $regex: `^${normalizeCity(city).split(" ").map(escapeRegex).join("\\s+")}$`, $options: "i" } });
const parsePage = (value) => Math.max(1, Number.parseInt(value, 10) || 1);
const parseLimit = (value) => Math.min(100, Math.max(1, Number.parseInt(value, 10) || 50));
const cityShopQuery = (city) => Shop.find(cityMatchQuery(city));
const publicShopFields = "_id name image city state address";
const publicItemFields = "_id name image shop category price foodType isAvailable";
const buildGeneralFoodCatalogue = (items) => {
    const itemsByName = new Map();
    for (const item of items) {
        const key = String(item.name || "").trim().toLocaleLowerCase("en-IN");
        if (!itemsByName.has(key)) itemsByName.set(key, item);
    }
    return buildApprovedFoodCatalogue(items, "").map((entry) => {
        const item = itemsByName.get(String(entry.name).trim().toLocaleLowerCase("en-IN"));
        return item?.shop ? { ...entry, ...item, catalogueKey: entry.catalogueKey, name: entry.name, available: true } : entry;
    });
};
const isSupportedImageContent = (file) => {
    const fd = fs.openSync(file.path, "r");
    const header = Buffer.alloc(12);
    try {
        const bytesRead = fs.readSync(fd, header, 0, header.length, 0);
        return bytesRead >= 8 && isSupportedImageBuffer(header.subarray(0, bytesRead), file.mimetype);
    } finally {
        fs.closeSync(fd);
    }
};
const removeTempUpload = (file) => {
    if (file?.path && fs.existsSync(file.path)) fs.unlinkSync(file.path);
};

// 1. GET ALL SHOPS
export const getAllShops = async (req, res) => {
    try {
        const { city } = req.query;
        const hasCity = typeof city === "string" && city.trim() && !["undefined", "null", "your area"].includes(city.trim().toLowerCase());
        const page = parsePage(req.query.page);
        const limit = parseLimit(req.query.limit);
        const cacheKey = `shops:${hasCity ? normalizeCityKey(city) : "all"}:${page}:${limit}`;
        const cached = getPublicCache(cacheKey);
        if (cached) {
            res.set({ "X-Total-Count": String(cached.total), "X-Page": String(page), "X-Page-Size": String(limit) });
            return res.status(200).json(cached.shops);
        }

        const [shops, total] = await Promise.all([
            Shop.find({ ...(hasCity ? cityMatchQuery(city) : {}), verificationStatus: "approved" }).select(publicShopFields).sort({ _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
            Shop.countDocuments({ ...(hasCity ? cityMatchQuery(city) : {}), verificationStatus: "approved" }),
        ]);
        setPublicCache(cacheKey, { shops, total });
        res.set({ "X-Total-Count": String(total), "X-Page": String(page), "X-Page-Size": String(limit) });
        return res.status(200).json(shops);
    } catch (error) {
        logger.error("Shop listing failed", { error });
        return res.status(500).json({ message: error.message });
    }
};

export const getSupportedCities = async (_req, res) => {
    try {
        const cached = getPublicCache("supported-cities");
        if (cached) return res.status(200).json(cached);
        const cities = await Shop.distinct("city", { city: { $type: "string", $ne: "" } });
        const cityByKey = new Map();
        for (const city of cities) {
            const normalized = normalizeCity(city);
            const key = normalizeCityKey(normalized);
            if (key && !cityByKey.has(key)) cityByKey.set(key, normalized);
        }
        const sortedCities = [...cityByKey.values()].sort((a, b) => a.localeCompare(b));
        setPublicCache("supported-cities", sortedCities, 60_000);
        return res.status(200).json(sortedCities);
    } catch (error) {
        logger.error("Supported city lookup failed", { error });
        return res.status(500).json({ message: error.message });
    }
};

export const getCityHomeData = async (req, res) => {
    try {
        const { city } = req.query;
        const hasCity = typeof city === "string" && city.trim() && !["undefined", "null", "your area"].includes(city.trim().toLowerCase());
        const page = parsePage(req.query.page);
        const limit = parseLimit(req.query.limit);
        const cacheKey = `home:${hasCity ? normalizeCityKey(city) : "all"}:${page}:${limit}`;
        const cached = getPublicCache(cacheKey);
        if (cached) {
            res.set({ "X-Total-Count": String(cached.totalShops), "X-Page": String(page), "X-Page-Size": String(limit) });
            return res.status(200).json(cached);
        }

        const shopFilter = { ...(hasCity ? cityMatchQuery(city) : {}), verificationStatus: "approved" };
        const [shops, totalShops, representativeShop] = await Promise.all([
            Shop.find(shopFilter).select(publicShopFields).sort({ _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
            Shop.countDocuments(shopFilter),
            Shop.findOne(shopFilter).select("_id name image city").sort({ _id: 1 }).lean(),
        ]);
        const items = hasCity
            ? (representativeShop ? await Item.find({ shop: representativeShop._id, ...approvedFoodItemFilter() }).select(publicItemFields).sort({ name: 1 }).lean() : [])
            : await Item.find(approvedFoodItemFilter()).populate({ path: "shop", select: "_id name image city" }).select(publicItemFields).sort({ name: 1 }).lean();
        const catalogue = hasCity
            ? buildApprovedFoodCatalogue(items.map((item) => ({ ...item, shop: representativeShop })), city)
            : buildGeneralFoodCatalogue(items);
        const response = {
            shops,
            totalShops,
            catalogue,
        };
        setPublicCache(cacheKey, response);
        res.set({ "X-Total-Count": String(totalShops), "X-Page": String(page), "X-Page-Size": String(limit) });
        return res.status(200).json(response);
    } catch (error) {
        logger.error("City home data lookup failed", { error });
        return res.status(500).json({ message: error.message });
    }
};

export const getShopMenu = async (req, res) => {
    try {
        const { shopId } = req.params;
        const { city } = req.query;
        const hasCity = typeof city === "string" && city.trim() && !["undefined", "null", "your area"].includes(city.trim().toLowerCase());
        if (!mongoose.isValidObjectId(shopId)) {
            return res.status(400).json({ message: "A valid shop is required." });
        }
        const cacheKey = `shop-menu:${shopId}:${hasCity ? normalizeCityKey(city) : "any"}`;
        const cached = getPublicCache(cacheKey);
        if (cached) return res.status(200).json(cached);

        const shop = await Shop.findOne({ _id: shopId, verificationStatus: "approved", ...(hasCity ? cityMatchQuery(city) : {}) })
            .select(publicShopFields)
            .lean();
        if (!shop) return res.status(404).json({ message: hasCity ? "Shop not found in the selected city." : "Shop not found." });
        // The fixed catalogue filter belongs to catalogue discovery only. A
        // shop's own menu must include every item linked to this exact Shop ID,
        // including owner-created names outside the predefined catalogue.
        const items = await Item.find({ shop: shop._id, isAvailable: { $ne: false } })
            .select(publicItemFields)
            .sort({ name: 1 })
            .lean();
        const response = { shop, items };
        setPublicCache(cacheKey, response);
        return res.status(200).json(response);
    } catch (error) {
        logger.error("Shop menu lookup failed", { error });
        return res.status(500).json({ message: error.message });
    }
};

// 2. CREATE OR EDIT SHOP
export const createEditShop = async (req, res) => {
    try {
        const name = String(req.body.name || "").trim();
        const city = normalizeCity(req.body.city);
        const state = String(req.body.state || "").trim();
        const address = String(req.body.address || "").trim();
        const ownerId = req.user?._id;
        if (!ownerId) return res.status(401).json({ message: "Unauthorized." });
        if (!name || !city || !state || !address) {
            removeTempUpload(req.file);
            return res.status(400).json({ message: "Shop name, city, state, and address are required." });
        }

        let shop = await Shop.findOne(ownerShopFilter(ownerId));
        let imageUrl = shop ? shop.image : ""; 

        if (req.file) {
            if (!isSupportedImageContent(req.file)) {
                removeTempUpload(req.file);
                return res.status(400).json({ message: "The uploaded file is not a supported image." });
            }
            const uploadResponse = await uploadOnCloudinary(req.file.path);
            if (uploadResponse?.secure_url) {
                imageUrl = uploadResponse.secure_url;
            }
        }

        if (!imageUrl) return res.status(400).json({ message: "Shop image is required" });

        if (!shop) {
            shop = await Shop.create({
                name, city, state, address,
                image: imageUrl,
                owner: ownerId,
                verificationStatus: "pending",
            });
        } else {
            shop = await Shop.findByIdAndUpdate(
                shop._id, 
                { name, city, state, address, image: imageUrl }, 
                { returnDocument: 'after', runValidators: true }
            );
        }

        invalidatePublicDataCache();

        await shop.populate([
            { path: "owner", select: "fullName email mobile role" },
            { path: "items", select: "name image shop category price foodType" },
        ]);
        return res.status(200).json({ message: "Shop saved successfully", shop });

    } catch (error) {
        removeTempUpload(req.file);
        logger.error("Shop save failed", { error });
        res.status(500).json({ message: error.message || "Internal Server Error" });
    }
};

// 3. GET MY SHOP
export const getMyShop = async (req, res) => {
    try {
        const shop = await Shop.findOne({ owner: req.user._id })
            .select("name image owner city state address items verificationStatus verificationReason verificationReviewedAt")
            .populate("owner", "fullName email mobile role")
            .populate({ path: "items", select: "name image shop category price foodType", options: { sort: { name: 1 } } })
            .lean();
        return res.status(200).json(shop); 
    } catch (error) {
        logger.error("Shop lookup failed", { error });
        res.status(500).json({ message: error.message });
    }
};

// 4. ADD ITEM TO SHOP (🚀 PRODUCTION HARDENED)
// export const addItem = async (req, res) => {
//     try {
//         const { name, category, foodType, price } = req.body;
        
//         if (!req.file) {
//             return res.status(400).json({ message: "Food item image is required" });
//         }

//         let secureUrl = "";

//         // 🛠️ FALLBACK UPLOAD STREAM: If disk tracking fails on Render, use memory buffer streams!
//         try {
            
//         console.log("REQ FILE :::::::: ", req.file)
//             const result = await uploadOnCloudinary(req.file.path);
//             if (result?.secure_url) {
//                 secureUrl = result.secure_url;
//             }
//         } catch (err) {
//             console.log("Disk path temporary read failure, running stream buffer allocation fallback...");
//         }

//         // If standard disk utility fails, stream direct binary buffer data straight to Cloudinary API
//         if (!secureUrl) {
//             const uploadStream = () => {
//                 return new Promise((resolve, reject) => {
//                     const stream = cloudinary.uploader.upload_stream(
//                         { resource_type: "image", folder: "vingo_items" },
//                         (error, result) => {
//                             if (result) resolve(result);
//                             else reject(error);
//                         }
//                     );
//                     fs.createReadStream(req.file.path).pipe(stream);
//                 });
//             };
//             const streamResult = await uploadStream();
//             secureUrl = streamResult?.secure_url;
//         }

//         if (!secureUrl) {
//             return res.status(500).json({ message: "Failed to upload image content securely to cloud instances." });
//         }

//         const shop = await Shop.findOne({ owner: req.user._id });
//         if (!shop) return res.status(404).json({ message: "Shop document not found for this user." });

//         const item = await Item.create({
//             name,
//             category,
//             foodType,
//             price: Number(price), 
//             image: secureUrl,
//             shop: shop._id,
//         });

//         shop.items.push(item._id);
//         await shop.save();

//         await shop.populate([
//             { path: 'items', options: { sort: { createdAt: -1 } } },
//             { path: 'owner' }
//         ]);

//         // Clean up remaining OS disk leaks
//         if (fs.existsSync(req.file.path)) {
//             fs.unlinkSync(req.file.path);
//         }

//         return res.status(201).json(shop);
//     } catch (error) {
//         console.error("Critical Item Controller Crash:", error);
//         // Clean up disk leftovers on errors
//         if (req.file?.path && fs.existsSync(req.file.path)) {
//             fs.unlinkSync(req.file.path);
//         }
//         res.status(500).json({ message: error.message });
//     }
// };

export const addItem = async (req, res) => {
    try {
        const { name, category, foodType, price } = req.body;
        const parsedPrice = Number(price);
        if (!name?.trim() || !category || !foodType || !Number.isFinite(parsedPrice) || parsedPrice < 0) {
            removeTempUpload(req.file);
            return res.status(400).json({ message: "A name, category, food type, and valid price are required." });
        }
        const shop = await Shop.findOne(ownerShopFilter(req.user._id));
        if (!shop) {
            removeTempUpload(req.file);
            return res.status(404).json({ message: "Shop document not found for this user." });
        }

        let imageUrl;
        if (req.file) {
            if (!isSupportedImageContent(req.file)) {
                removeTempUpload(req.file);
                return res.status(400).json({ message: "The uploaded file is not a supported image." });
            }
            const result = await uploadOnCloudinary(req.file.path, { folder: "vingo_items", resourceType: "image" });
            if (!result || !isCloudinaryImageUrl(result.secure_url)) {
                return res.status(502).json({ message: "Image upload failed. The item was not created." });
            }
            imageUrl = result.secure_url;
        }

        const item = await Item.create({
            name: name.trim(),
            category,
            foodType,
            price: parsedPrice,
            ...(imageUrl ? { image: imageUrl } : {}),
            shop: shop._id,
        });

        shop.items.push(item._id);
        await shop.save();
        invalidatePublicDataCache();

        await shop.populate([
            { path: 'items', options: { sort: { createdAt: -1 } } },
            { path: 'owner' }
        ]);

        return res.status(201).json({ message: "Item created successfully", item, shop });
    } catch (error) {
        logger.error("Item creation failed", { error });
        
        if (req.file?.path && fs.existsSync(req.file.path)) {
            try {
                fs.unlinkSync(req.file.path);
            } catch (err) {
                logger.warn("Temporary item image cleanup failed", { error: { name: err.name, code: err.code } });
            }
        }
        res.status(500).json({ message: error.message });
    }
};


// 5. EDIT EXISTING ITEM
export const editItem = async (req, res) => {
    try {
        const { itemId } = req.params;
        const { name, category, foodType, price } = req.body;
        const parsedPrice = Number(price);
        if (!name?.trim() || !category || !foodType || !Number.isFinite(parsedPrice) || parsedPrice < 0) {
            removeTempUpload(req.file);
            return res.status(400).json({ message: "A name, category, food type, and valid price are required." });
        }

        const shop = await Shop.findOne(ownerShopFilter(req.user._id));
        if (!shop) {
            removeTempUpload(req.file);
            return res.status(404).json({ message: "Shop document not found for this user." });
        }
        const item = await Item.findOne(ownedItemFilter(itemId, shop._id));
        if (!item) {
            removeTempUpload(req.file);
            return res.status(404).json({ message: "Item not found in your shop." });
        }

        let imageUrl;
        if (req.file) {
            if (!isSupportedImageContent(req.file)) {
                removeTempUpload(req.file);
                return res.status(400).json({ message: "The uploaded file is not a supported image." });
            }
            const result = await uploadOnCloudinary(req.file.path, { folder: "vingo_items", resourceType: "image" });
            if (!result || !isCloudinaryImageUrl(result.secure_url)) {
                return res.status(502).json({ message: "Image upload failed. The item was not updated." });
            }
            imageUrl = result.secure_url;
        }

        item.name = name.trim();
        item.category = category;
        item.foodType = foodType;
        item.price = parsedPrice;
        if (imageUrl) item.image = imageUrl;
        await item.save();

        invalidatePublicDataCache();

        await shop.populate({ path: 'items', options: { sort: { createdAt: -1 } } });

        res.status(200).json({ message: "Item updated successfully", item, shop });
    } catch (error) {
        logger.error("Item update failed", { error });
        res.status(500).json({ message: error.message });
    }
};

// 6. DELETE ITEM
export const deleteItem = async (req, res) => {
    try {
        const { itemId } = req.params;
        const shop = await Shop.findOne(ownerShopFilter(req.user._id));
        if (!shop) return res.status(404).json({ message: "Shop document not found for this user." });
        const item = await Item.findOneAndDelete(ownedItemFilter(itemId, shop._id));
        if (!item) return res.status(404).json({ message: "Item not found in your shop." });
        invalidatePublicDataCache();
        shop.items = shop.items.filter((id) => id.toString() !== itemId);
        await shop.save();
        await shop.populate([
            { path: "items", options: { sort: { createdAt: -1 } } },
            { path: "owner", select: "fullName email mobile role" }
        ]);

        res.status(200).json(shop); 
    } catch (error) {
        logger.error("Item deletion failed", { error });
        res.status(500).json({ message: error.message });
    }
};

// 7. GET SINGLE ITEM BY ID
export const getItemById = async (req, res) => {
    try {
        const { itemId } = req.params;
        const item = await Item.findById(itemId);
        if (!item) return res.status(404).json({ message: "Item not found" });
        res.status(200).json(item);
    } catch (error) {
        logger.error("Item lookup failed", { error });
        res.status(500).json({ message: error.message });
    }
};

// 8. GET ITEMS BY CITY
export const getItemsByCity = async (req, res) => {
    try {
        const { city } = req.query;
        if (typeof city !== "string" || !city.trim() || ["undefined", "null", "your area"].includes(city.trim().toLowerCase())) {
            return res.status(200).json([]);
        }
        const cacheKey = `city-items:${normalizeCityKey(city)}:${req.query.shopId || "all"}`;
        const cached = getPublicCache(cacheKey);
        if (cached) return res.status(200).json(cached);

        let shopIds;
        if (req.query.shopId) {
            if (!mongoose.isValidObjectId(req.query.shopId)) return res.status(200).json([]);
            const shop = await Shop.findOne({ _id: req.query.shopId, verificationStatus: "approved", ...cityMatchQuery(city) })
                .select("_id")
                .lean();
            shopIds = shop ? [shop._id] : [];
        } else {
            const shops = await Shop.find({ verificationStatus: "approved", ...cityMatchQuery(city) })
                .select("_id")
                .lean();
            shopIds = shops.map((shop) => shop._id);
        }
        if (!shopIds.length) return res.status(200).json([]);

        let itemQuery = Item.find({ shop: { $in: shopIds }, ...approvedFoodItemFilter() })
            .select(publicItemFields)
            .sort({ shop: 1, name: 1 })
            .lean();
        if (!req.query.shopId) itemQuery = itemQuery.populate("shop", "name city image");
        const items = await itemQuery;
        setPublicCache(cacheKey, items);

        return res.status(200).json(items);
    } catch (error) {
        logger.error("City item lookup failed", { error });
        res.status(500).json({ message: error.message });
    }
};

// A fixed global dish catalogue with an optional city-local purchasable item per dish.
export const getApprovedFoodCatalogue = async (req, res) => {
    try {
        const { city } = req.query;
        const validCity = typeof city === "string" && city.trim() &&
            !["undefined", "null", "your area"].includes(city.trim().toLowerCase());

        const cacheKey = `catalogue:${validCity ? normalizeCityKey(city) : "all"}`;
        const cached = getPublicCache(cacheKey);
        if (cached) return res.status(200).json(cached);

        const representativeShop = validCity ? await Shop.findOne({ verificationStatus: "approved", ...cityMatchQuery(city) })
            .select("_id name image city")
            .sort({ _id: 1 })
            .lean() : null;
        const items = validCity
            ? (representativeShop ? await Item.find({ shop: representativeShop._id, ...approvedFoodItemFilter() })
                .select(publicItemFields)
                .sort({ name: 1 })
                .lean() : [])
            : await Item.find(approvedFoodItemFilter()).populate({ path: "shop", match: { verificationStatus: "approved" }, select: "_id name image city" }).select(publicItemFields).sort({ name: 1 }).lean();
        const publicItems = validCity ? items : items.filter((item) => item.shop);
        const catalogue = validCity
            ? buildApprovedFoodCatalogue(items.map((item) => ({ ...item, shop: representativeShop })), normalizeCity(city))
            : buildGeneralFoodCatalogue(publicItems);
        setPublicCache(cacheKey, catalogue);
        return res.status(200).json(catalogue);
    } catch (error) {
        logger.error("Approved catalogue lookup failed", { error });
        return res.status(500).json({ message: error.message });
    }
};
