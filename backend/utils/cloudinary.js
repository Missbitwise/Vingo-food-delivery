import dotenv from "dotenv";
dotenv.config();
import { v2 as cloudinary } from 'cloudinary';
import fs from 'fs';
import logger from "../config/logger.js";

cloudinary.config({ 
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME, 
    api_key: process.env.CLOUDINARY_API_KEY, 
    api_secret: process.env.CLOUDINARY_API_SECRET
});

const uploadOnCloudinary = async (localFilePath, options = {}) => {
    try {
        if (!localFilePath) return null;
        const response = await cloudinary.uploader.upload(localFilePath, {
            resource_type: options.resourceType || "auto",
            ...(options.folder ? { folder: options.folder } : {}),
        });
        return response;

    } catch (error) {
        logger.error("Cloudinary upload failed", { error: { name: error.name, http_code: error.http_code } });
        return null;
    } finally {
        if (localFilePath && fs.existsSync(localFilePath)) {
            try {
                fs.unlinkSync(localFilePath);
            } catch (cleanupError) {
                logger.warn("Temporary image cleanup failed", { error: { name: cleanupError.name, code: cleanupError.code } });
            }
        }
    }
};

export default uploadOnCloudinary;
