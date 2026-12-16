import test from "node:test";
import assert from "node:assert/strict";
import { loadValidatedOrderCart, validateDeliveryAddress } from "../services/checkout.service.js";

const ids = { item: "64c000000000000000000001", shop: "64c000000000000000000002", owner: "64a000000000000000000001" };

const modelsForCity = (cities) => {
  let itemLookups = 0;
  const models = {
    Shop: {
      distinct: async () => cities,
      find: () => ({ select() { return this; }, lean: async () => [{ _id: ids.shop, city: "New Delhi", owner: ids.owner, verificationStatus: "approved" }] }),
    },
    Item: {
      find: () => {
        itemLookups += 1;
        return { select() { return this; }, lean: async () => [{ _id: ids.item, name: "Meal", shop: ids.shop, price: 150, isAvailable: true }] };
      },
    },
  };
  return { models, itemLookups: () => itemLookups };
};

test("checkout accepts a city from the current supported shop-city source", async () => {
  const fixture = modelsForCity(["New Delhi"]);
  const result = await loadValidatedOrderCart([{ product: ids.item, shop: ids.shop, quantity: 1 }], "Delhi", fixture.models);
  assert.equal(result.error, undefined);
  assert.equal(fixture.itemLookups(), 1);
});

test("checkout rejects a city absent from the supported shop-city source", async () => {
  const fixture = modelsForCity(["New Delhi"]);
  const result = await loadValidatedOrderCart([{ product: ids.item, shop: ids.shop, quantity: 1 }], "Atlantis", fixture.models);
  assert.match(result.error, /supported delivery cities/i);
  assert.equal(fixture.itemLookups(), 0);
});

test("persisted delivery address city must match the selected city", () => {
  assert.equal(validateDeliveryAddress({ text: "10 Main Street", city: "Delhi" }, "New Delhi"), undefined);
  assert.match(validateDeliveryAddress({ text: "10 Main Street", city: "Mumbai" }, "Delhi"), /must be in Delhi/i);
});
