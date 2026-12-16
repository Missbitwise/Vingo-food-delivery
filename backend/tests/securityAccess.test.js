import test, { mock } from "node:test";
import assert from "node:assert/strict";
import User from "../models/user.model.js";
import { authorizeRoles, hasAllowedRole } from "../middleware/authorizeRoles.js";
import { signUpSchema } from "../validations/auth.validation.js";
import { verifyGoogleIdentity } from "../utils/googleIdentity.js";
import { openApiSpec } from "../config/swagger.js";
import {
  availableAssignmentsFilter,
  broadcastAssignmentClaimFilter,
  canAdvanceShopOrder,
  customerOrderFilter,
  customerReviewOrderFilter,
  ownedItemFilter,
  ownedSubOrderFilter,
  ownerShopFilter,
} from "../utils/accessControl.js";

const ids = {
  customer: "64a000000000000000000001",
  owner: "64a000000000000000000002",
  rider: "64a000000000000000000003",
  masterOrder: "64b000000000000000000001",
  subOrder: "64b000000000000000000002",
  item: "64c000000000000000000001",
  shop: "64c000000000000000000002",
  assignment: "64d000000000000000000001",
};

test("public registration validates customer, owner, and delivery applications but excludes admin", () => {
  const base = { fullName: "Taylor Customer", email: "taylor@example.com", password: "secret1", mobile: "1234567890" };
  assert.equal(signUpSchema.safeParse({ body: base }).success, true);
  assert.equal(signUpSchema.safeParse({ body: { ...base, role: "user" } }).success, true);
  assert.equal(signUpSchema.safeParse({ body: { ...base, role: "owner", shopName: "Cafe", shopAddress: "1 Main St", shopCity: "Pune", shopState: "Maharashtra" } }).success, true);
  assert.equal(signUpSchema.safeParse({ body: { ...base, role: "deliveryBoy", address: "1 Main St", vehicleType: "Bike", vehicleRegistration: "MH01AB1234" } }).success, true);
  const validOwner = { ...base, role: "owner", shopName: "Cafe", shopAddress: "1 Main St", shopCity: "Pune", shopState: "Maharashtra" };
  const malformedOwner = signUpSchema.safeParse({ body: { ...validOwner, shopName: ["Cafe"], shopAddress: ["1 Main St"], shopCity: ["Pune"], shopState: ["Maharashtra"] } });
  assert.equal(malformedOwner.success, false);
  assert.deepEqual(malformedOwner.error.issues.map((issue) => issue.path.at(-1)), ["shopName", "shopAddress", "shopCity", "shopState"]);
  for (const body of [{ ...base, role: "owner" }, { ...base, role: "deliveryBoy" }, { ...base, role: "admin" }]) assert.equal(signUpSchema.safeParse({ body }).success, false);
});

test("authorizeRoles blocks customers from owner and delivery-only workflows", async (t) => {
  const stub = mock.method(User, "findById", () => ({ select: () => ({ lean: async () => ({ role: "user" }) }) }));
  t.after(() => stub.mock.restore());
  const invoke = async (allowedRole) => {
    let nextCalled = false;
    let statusCode;
    const res = { status(code) { statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await authorizeRoles(allowedRole)({ user: { _id: ids.customer } }, res, () => { nextCalled = true; });
    return { nextCalled, statusCode, res };
  };
  assert.equal((await invoke("owner")).statusCode, 403);
  assert.equal((await invoke("deliveryBoy")).statusCode, 403);
  assert.equal(hasAllowedRole("user", ["user"]), true);
});

test("authorizeRoles permits legitimate owner, delivery partner, and admin roles", async (t) => {
  let role = "owner";
  const stub = mock.method(User, "findById", () => ({ select: () => ({ lean: async () => ({ role }) }) }));
  t.after(() => stub.mock.restore());
  const invoke = async (allowedRole) => {
    let called = false;
    await authorizeRoles(allowedRole)({ user: { _id: ids.owner } }, { status() { return this; }, json() { return this; } }, () => { called = true; });
    return called;
  };
  assert.equal(await invoke("owner"), true);
  role = "deliveryBoy";
  assert.equal(await invoke("deliveryBoy"), true);
  role = "admin";
  assert.equal(await invoke("admin"), true);
});

test("Google token verification requires matching audience, issuer, expiry, and verified email", async (t) => {
  const originalAudience = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = "vingo-test-client.apps.googleusercontent.com";
  t.after(() => originalAudience === undefined ? delete process.env.GOOGLE_CLIENT_ID : process.env.GOOGLE_CLIENT_ID = originalAudience);
  const validClaims = {
    aud: process.env.GOOGLE_CLIENT_ID, iss: "https://accounts.google.com",
    exp: String(Math.floor(Date.now() / 1000) + 600), email_verified: "true",
    sub: "google-sub-123", email: "TEST@example.com", name: "Test Person",
  };
  const goodFetch = async (url) => {
    assert.equal(new URL(url).searchParams.get("id_token"), "signed-token");
    return { ok: true, json: async () => validClaims };
  };
  assert.deepEqual(await verifyGoogleIdentity("signed-token", goodFetch), {
    googleId: "google-sub-123", email: "test@example.com", fullName: "Test Person",
  });
  assert.deepEqual(await verifyGoogleIdentity("signed-token", async () => ({
    ok: true,
    json: async () => {
      const { name, ...claimsWithoutName } = validClaims;
      return claimsWithoutName;
    },
  })), {
    googleId: "google-sub-123", email: "test@example.com", fullName: "test",
  });
  assert.deepEqual(await verifyGoogleIdentity("signed-token", async () => ({
    ok: true, json: async () => ({ ...validClaims, name: "  " }),
  })), {
    googleId: "google-sub-123", email: "test@example.com", fullName: "test",
  });
  for (const claims of [
    { ...validClaims, aud: "attacker-client" },
    { ...validClaims, iss: "attacker.example" },
    { ...validClaims, exp: "1" },
    { ...validClaims, email_verified: "false" },
  ]) {
    await assert.rejects(verifyGoogleIdentity("signed-token", async () => ({ ok: true, json: async () => claims })));
  }
  await assert.rejects(verifyGoogleIdentity("invalid", async () => ({ ok: false, json: async () => ({}) })), /Google ID token/);
});

test("ownership filters scope shop edits, item deletion, order updates, and reviews", () => {
  assert.deepEqual(ownerShopFilter(ids.owner), { owner: ids.owner });
  assert.deepEqual(customerOrderFilter(ids.customer), { user: ids.customer });
  assert.deepEqual(ownedItemFilter(ids.item, ids.shop), { _id: ids.item, shop: ids.shop });
  assert.deepEqual(ownedSubOrderFilter(ids.masterOrder, ids.subOrder, ids.owner, "Preparing"), {
    _id: ids.masterOrder,
    shopOrders: { $elemMatch: { _id: ids.subOrder, owner: ids.owner, status: "Preparing" } },
  });
  assert.deepEqual(customerReviewOrderFilter(ids.customer, ids.subOrder, ids.item), {
    user: ids.customer,
    shopOrders: { $elemMatch: { _id: ids.subOrder, status: { $in: ["Completed", "Delivered"] }, shopOrderItems: { $elemMatch: { item: ids.item } } } },
  });
  const claimFilter = broadcastAssignmentClaimFilter(ids.assignment, ids.rider);
  assert.equal(claimFilter._id, ids.assignment);
  assert.equal(claimFilter.status, "broadcasted");
  assert.equal(claimFilter.assignedTo, null);
  assert.equal(claimFilter.broadcasted, ids.rider);
  assert.ok(claimFilter.$or.some((condition) => condition.acceptanceExpiresAt?.$gt instanceof Date));
  const availableFilter = availableAssignmentsFilter(ids.rider);
  assert.equal(availableFilter.status, "broadcasted");
  assert.equal(availableFilter.assignedTo, null);
  assert.equal(availableFilter.broadcasted, ids.rider);
  assert.ok(availableFilter.$or.some((condition) => condition.acceptanceExpiresAt?.$gt instanceof Date));
  assert.equal(canAdvanceShopOrder("Pending", "Preparing"), true);
  assert.equal(canAdvanceShopOrder("Preparing", "Out for Delivery"), true);
  assert.equal(canAdvanceShopOrder("Pending", "Out for Delivery"), false);
  assert.equal(canAdvanceShopOrder("Delivered", "Preparing"), false);
});

test("OpenAPI documents verified Google tokens, role-restricted routes, and DELETE item removal", () => {
  assert.equal(openApiSpec.openapi, "3.0.3");
  assert.ok(openApiSpec.paths["/api/item/{itemId}"].delete);
  assert.equal(openApiSpec.paths["/api/item/delete/{itemId}"], undefined);
  assert.match(openApiSpec.paths["/api/auth/google-auth"].post.summary, /verified identity/i);
  assert.match(openApiSpec.paths["/api/delivery/available-jobs"].get.description, /deliveryBoy/);
  assert.ok(openApiSpec.paths["/api/orders/update-status"].put.responses[403]);
});
