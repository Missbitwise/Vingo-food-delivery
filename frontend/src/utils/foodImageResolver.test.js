import test from 'node:test';
import assert from 'node:assert/strict';
import { createFoodImageMap, resolveFoodImageSource } from './foodImageResolver.js';

const localImages = createFoodImageMap({
  '../assets/food/butter-chicken-png.webp': '/assets/butter-chicken.webp',
});

test('uploaded remote images take priority over matching local dish images', () => {
  assert.equal(
    resolveFoodImageSource('https://res.cloudinary.com/demo/image/upload/v1/butter.jpg', 'Butter Chicken', localImages),
    'https://res.cloudinary.com/demo/image/upload/v1/butter.jpg',
  );
});

test('missing or failed remote images fall back to the local dish image', () => {
  assert.equal(resolveFoodImageSource('', 'Butter Chicken', localImages), '/assets/butter-chicken.webp');
  assert.equal(
    resolveFoodImageSource('https://res.cloudinary.com/demo/image/upload/v1/butter.jpg', 'Butter Chicken', localImages, 'https://res.cloudinary.com/demo/image/upload/v1/butter.jpg'),
    '/assets/butter-chicken.webp',
  );
});

test('unmatched dishes with no usable remote image resolve to the placeholder state', () => {
  assert.equal(resolveFoodImageSource('javascript:alert(1)', 'A custom dish', localImages), '');
});
