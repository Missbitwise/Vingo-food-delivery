import Shop from "../models/shop.model.js";
import uploadOnCloudinary from "../utils/cloudinary.js";
import Item from "../models/item.model.js";
import fs from "fs";
import { v2 as cloudinary } from 'cloudinary'; // 👈 Added for memory stream fallback

// 1. GET ALL SHOPS
export const getAllShops = async (req, res) => {
    try {
        const { city } = req.query; 
        let query = {};
        
        if (city && city.trim() !== "" && city !== "your area" && city !== "undefined" && city !== "null") {
            const searchRegex = new RegExp(city.trim(), "i");
            query = {
                $or: [
                    { city: searchRegex },
                    { address: searchRegex }
                ]
            };
        }

        const shops = await Shop.find(query).populate("owner items");
        return res.status(200).json(shops);
    } catch (error) {
        console.error("Error fetching shops:", error);
        return res.status(500).json({ message: error.message });
    }
};

// 2. CREATE OR EDIT SHOP
export const createEditShop = async (req, res) => {
    try {
        const { name, city, state, address } = req.body;
        const ownerId = req.user?._id;

        console.log("REQQQQQQQQQQ: ", req)
        if (!ownerId) return res.status(401).json({ message: "Unauthorized." });

        let shop = await Shop.findOne({ owner: ownerId });
        let imageUrl = shop ? shop.image : ""; 

        if (req.file) {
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
            });
        } else {
            shop = await Shop.findByIdAndUpdate(
                shop._id, 
                { name, city, state, address, image: imageUrl }, 
                { returnDocument: 'after', runValidators: true }
            );
        }

        await shop.populate("owner items"); 
        return res.status(200).json({ message: "Shop saved successfully", shop });

    } catch (error) {
        console.error("Shop Controller Error:", error);
        res.status(500).json({ message: error.message || "Internal Server Error" });
    }
};

// 3. GET MY SHOP
export const getMyShop = async (req, res) => {
    try {
        const shop = await Shop.findOne({ owner: req.user._id }).populate("owner items");
        return res.status(200).json(shop); 
    } catch (error) {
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
        
        if (!req.file) {
            return res.status(400).json({ message: "Food item image is required" });
        }

        // Upload directly using your helper
        const result = await uploadOnCloudinary(req.file.path);
        
        if (!result || !result.secure_url) {
            return res.status(500).json({ message: "Failed to upload image to Cloudinary" });
        }

        const secureUrl = result.secure_url;

        const shop = await Shop.findOne({ owner: req.user._id });
        if (!shop) return res.status(404).json({ message: "Shop document not found for this user." });

        const item = await Item.create({
            name,
            category,
            foodType,
            price: Number(price), 
            image: secureUrl,
            shop: shop._id,
        });

        shop.items.push(item._id);
        await shop.save();

        await shop.populate([
            { path: 'items', options: { sort: { createdAt: -1 } } },
            { path: 'owner' }
        ]);

        return res.status(201).json(shop);
    } catch (error) {
        console.error("Critical Item Controller Crash:", error);
        
        if (req.file?.path && fs.existsSync(req.file.path)) {
            try {
                fs.unlinkSync(req.file.path);
            } catch (err) {
                console.error("Failed to delete temp file:", err);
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
        let imageUrl;

        if (req.file) {
            const result = await uploadOnCloudinary(req.file.path);
            if (result) imageUrl = result.secure_url;
        }

        const item = await Item.findByIdAndUpdate(
            itemId,
            { name, category, foodType, price: Number(price), image: imageUrl },
            { new: true }
        );

        if (!item) return res.status(404).json({ message: "Item not found" });

        const shop = await Shop.findOne({ owner: req.user._id })
            .populate({ path: 'items', options: { sort: { createdAt: -1 } } })
            .populate("owner");

        res.status(200).json(shop); 
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// 6. DELETE ITEM
export const deleteItem = async (req, res) => {
    try {
        const { itemId } = req.params;
        
        const item = await Item.findByIdAndDelete(itemId);
        if (!item) return res.status(404).json({ message: "Item not found" });

        const shop = await Shop.findOne({ owner: req.user._id });
        if (shop) {
            shop.items = shop.items.filter(id => id.toString() !== itemId);
            await shop.save();
            await shop.populate([
                { path: "items", options: { sort: { createdAt: -1 } } },
                { path: "owner" }
            ]);
        }

        res.status(200).json(shop); 
    } catch (error) {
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
        res.status(500).json({ message: error.message });
    }
};

// 8. GET ITEMS BY CITY
export const getItemsByCity = async (req, res) => {
    try {
        const { city } = req.query;
        let query = {};
        if (city && city !== "your area" && city !== "undefined" && city !== "null") {
            const shopsInCity = await Shop.find({ 
                city: { $regex: new RegExp(city.trim(), "i") } 
            }).select("_id");

            const shopIds = shopsInCity.map(shop => shop._id);
            query = { shop: { $in: shopIds } };
        }

        const items = await Item.find(query)
            .populate("shop", "name") 
            .sort({ createdAt: -1 });

        return res.status(200).json(items);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};
