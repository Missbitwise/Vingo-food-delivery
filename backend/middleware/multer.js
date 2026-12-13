import fs from 'fs';
import multer from 'multer';
import os from 'os';
import path from 'path';

const uploadDir = path.join(os.tmpdir(), 'uploads');

if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, uploadDir);
    },
    filename: function (req, file, cb) {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const ext = path.extname(file.originalname);
        cb(null, file.fieldname + '-' + uniqueSuffix + ext);
    }
});

const allowedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']);

const shopImageFilter = (req, file, cb) => {
    if (allowedImageTypes.has(file.mimetype)) cb(null, true);
    else cb(new Error('Choose a JPEG, PNG, WebP, AVIF, or GIF image.'), false);
};

const itemImageFilter = (req, file, cb) => {
    if (allowedImageTypes.has(file.mimetype)) {
        cb(null, true);
    } else {
        cb(new Error('Choose a JPEG, PNG, WebP, AVIF, or GIF image.'), false);
    }
};

const upload = multer({ 
    storage: storage,
    fileFilter: shopImageFilter,
    limits: { fileSize: 10 * 1024 * 1024 }
});

export const itemUpload = multer({
    storage,
    fileFilter: itemImageFilter,
    limits: { fileSize: 10 * 1024 * 1024 },
});

export default upload;
