import test from 'node:test';
import assert from 'node:assert/strict';
import { isCloudinaryImageUrl, isSupportedImageBuffer } from '../utils/imageValidation.js';

test('accepts supported image signatures only when the MIME type matches', () => {
  assert.equal(isSupportedImageBuffer(Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00]), 'image/jpeg'), true);
  assert.equal(isSupportedImageBuffer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image/png'), true);
  assert.equal(isSupportedImageBuffer(Buffer.from('RIFFxxxxWEBP'), 'image/webp'), true);
  assert.equal(isSupportedImageBuffer(Buffer.from('GIF89a00'), 'image/gif'), true);
  assert.equal(isSupportedImageBuffer(Buffer.from('xxxxftypavif'), 'image/avif'), true);
  assert.equal(isSupportedImageBuffer(Buffer.from('<html>nope</html>'), 'image/png'), false);
  assert.equal(isSupportedImageBuffer(Buffer.from([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0]), 'image/png'), false);
});

test('accepts secure Cloudinary image delivery URLs and rejects unsafe or non-image URLs', () => {
  assert.equal(isCloudinaryImageUrl('https://res.cloudinary.com/demo/image/upload/v1/item.jpg'), true);
  assert.equal(isCloudinaryImageUrl('http://res.cloudinary.com/demo/image/upload/v1/item.jpg'), false);
  assert.equal(isCloudinaryImageUrl('https://example.com/image/upload/item.jpg'), false);
  assert.equal(isCloudinaryImageUrl('not-a-url'), false);
});
