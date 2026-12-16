import test from "node:test";
import assert from "node:assert/strict";
import { calculateOrderPricing, normalizeOrderLines, validateOrderCartRecords } from "../utils/orderCart.js";

const shopA = "64a000000000000000000001";
const shopB = "64a000000000000000000002";
const itemA = "64b000000000000000000001";
const itemB = "64b000000000000000000002";

test("normalizes shop and Item IDs, merging duplicate cart lines", () => {
  assert.deepEqual(normalizeOrderLines([
    { product: itemA, shop: { _id: shopA }, quantity: 1 },
    { product: itemA, shop: shopA, quantity: 2 },
    { product: itemB, shopId: shopB, quantity: 1 },
  ]), [
    { product: itemA, shop: shopA, quantity: 3 },
    { product: itemB, shop: shopB, quantity: 1 },
  ]);
});

test("rejects malformed IDs, missing shop IDs, and invalid quantities", () => {
  assert.throws(() => normalizeOrderLines([{ product: "bad", shop: shopA, quantity: 1 }]), /invalid Item ID/);
  assert.throws(() => normalizeOrderLines([{ product: itemA, quantity: 1 }]), /missing a valid shop/);
  assert.throws(() => normalizeOrderLines([{ product: itemA, shop: shopA, quantity: 0 }]), /positive whole numbers/);
});

test("calculates totals from database item prices and per-shop delivery fees", () => {
  const lines = normalizeOrderLines([
    { product: itemA, shop: shopA, quantity: 2, price: 0.01 },
    { product: itemB, shop: shopB, quantity: 1, price: 0.01 },
  ]);
  const records = new Map([[itemA, { price: 120 }], [itemB, { price: 80 }]]);
  assert.deepEqual(calculateOrderPricing(lines, records), {
    subtotal: 320, deliveryFee: 80, total: 400, shopCount: 2,
  });
});

test("accepts a custom dish linked to an available shop in the selected city", () => {
  const lines = normalizeOrderLines([{ product: itemA, shop: shopA, quantity: 1 }]);
  const result = validateOrderCartRecords(
    lines,
    [{ _id: itemA, shop: shopA, name: "House Special Wrap", price: 175, isAvailable: true }],
    [{ _id: shopA, city: "Bengaluru", owner: "64c000000000000000000001", verificationStatus: "approved" }],
    "Bangalore",
  );
  assert.equal(result.error, undefined);
  assert.equal(result.itemById.get(itemA).name, "House Special Wrap");
});

test("continues to accept predefined dishes through the same database relationship checks", () => {
  const lines = normalizeOrderLines([{ product: itemA, shop: shopA, quantity: 1 }]);
  const result = validateOrderCartRecords(
    lines,
    [{ _id: itemA, shop: shopA, name: "Paneer Lahori", price: 210 }],
    [{ _id: shopA, city: "Kolkata", owner: "64c000000000000000000001", verificationStatus: "approved" }],
    "Kolkata",
  );
  assert.equal(result.error, undefined);
});

test("pending or rejected shops cannot be included in a customer cart", () => {
  const lines = normalizeOrderLines([{ product: itemA, shop: shopA, quantity: 1 }]);
  const item = [{ _id: itemA, shop: shopA, name: "Special", isAvailable: true }];
  for (const verificationStatus of ["pending", "rejected"]) {
    const result = validateOrderCartRecords(lines, item, [{ _id: shopA, city: "Kolkata", owner: "64c000000000000000000001", verificationStatus }], "Kolkata");
    assert.match(result.error, /awaiting verification/);
  }
});

test("rejects deleted, unavailable, wrongly linked, and wrong-city items", () => {
  const lines = normalizeOrderLines([{ product: itemA, shop: shopA, quantity: 1 }]);
  const shop = { _id: shopA, city: "Kolkata", owner: "64c000000000000000000001", verificationStatus: "approved" };
  assert.match(validateOrderCartRecords(lines, [], [shop], "Kolkata").error, /no longer exist/);
  assert.match(validateOrderCartRecords(lines, [{ _id: itemA, shop: shopA, name: "Special", isAvailable: false }], [shop], "Kolkata").error, /unavailable/);
  assert.match(validateOrderCartRecords(lines, [{ _id: itemA, shop: shopB, name: "Special" }], [shop], "Kolkata").error, /does not belong/);
  assert.match(validateOrderCartRecords(lines, [{ _id: itemA, shop: shopA, name: "Special" }], [shop], "Mumbai").error, /outside Mumbai/);
});
