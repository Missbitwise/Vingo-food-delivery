import test from "node:test";
import assert from "node:assert/strict";
import { deliveryAddressForStorage, hasValidOptionalCoordinates } from "../utils/deliveryAddress.js";

test("manual delivery address is valid without coordinates and stores no coordinate fields", () => {
  const address = { text: "12 Park Street, Kolkata", city: "Kolkata" };
  assert.equal(hasValidOptionalCoordinates(address), true);
  assert.deepEqual(deliveryAddressForStorage(address), address);
});

test("fetched delivery coordinates are validated and preserved as numbers", () => {
  const address = { text: "12 Park Street, Kolkata", city: "Kolkata", lat: "22.5535", lon: "88.3514" };
  assert.equal(hasValidOptionalCoordinates(address), true);
  assert.deepEqual(deliveryAddressForStorage(address), {
    text: "12 Park Street, Kolkata", city: "Kolkata", lat: 22.5535, lon: 88.3514,
  });
});

test("rejects incomplete or out-of-range coordinate pairs", () => {
  assert.equal(hasValidOptionalCoordinates({ lat: 22.5 }), false);
  assert.equal(hasValidOptionalCoordinates({ lat: 91, lon: 88 }), false);
  assert.equal(hasValidOptionalCoordinates({ lat: 22.5, lon: "not-a-number" }), false);
});
