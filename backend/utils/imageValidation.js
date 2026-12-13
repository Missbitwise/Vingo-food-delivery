const supportedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']);

export const isSupportedImageBuffer = (buffer, mimeType) => {
    if (!Buffer.isBuffer(buffer) || buffer.length < 8 || !supportedImageTypes.has(mimeType)) return false;
    if (mimeType === 'image/jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    if (mimeType === 'image/png') return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (mimeType === 'image/gif') return buffer.toString('ascii', 0, 3) === 'GIF';
    if (mimeType === 'image/webp') return buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
    if (mimeType === 'image/avif') return buffer.toString('ascii', 4, 8) === 'ftyp' && ['avif', 'avis'].includes(buffer.toString('ascii', 8, 12));
    return false;
};

export const isCloudinaryImageUrl = (value) => {
    try {
        const url = new URL(value);
        const cloudinaryHost = url.hostname === 'res.cloudinary.com' || url.hostname.endsWith('.cloudinary.com');
        return url.protocol === 'https:' && cloudinaryHost && url.pathname.includes('/image/upload/');
    } catch {
        return false;
    }
};
