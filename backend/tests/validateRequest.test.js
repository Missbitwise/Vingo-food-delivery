import test from "node:test";
import assert from "node:assert/strict";
import { validateRequest } from "../middleware/validateRequest.js";
import { signUpSchema } from "../validations/auth.validation.js";
import { cartValidationSchema } from "../validations/order.validation.js";
import { shopListQuerySchema } from "../validations/shop.validation.js";
import { itemParamsSchema } from "../validations/item.validation.js";

const invoke = (middleware, req) => {
  let nextCalled = false;
  let statusCode = 200;
  let payload;
  const res = {
    status(code) { statusCode = code; return this; },
    json(body) { payload = body; return this; },
  };
  middleware(req, res, () => { nextCalled = true; });
  return { req, nextCalled, statusCode, payload };
};

test("request middleware returns a consistent 400 error for invalid input", () => {
  const result = invoke(validateRequest(signUpSchema), { body: { email: "bad", password: "x" } });
  assert.equal(result.nextCalled, false);
  assert.equal(result.statusCode, 400);
  assert.equal(result.payload.success, false);
  assert.equal(result.payload.message, "Request validation failed.");
  assert.ok(result.payload.errors.length > 0);
});

test("request middleware passes normalized body values to the controller", () => {
  const result = invoke(validateRequest(signUpSchema), { body: {
    fullName: "  Alex Doe ", email: "alex@example.com", password: "secret1", mobile: "1234567890", role: "user",
  } });
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.body.fullName, "Alex Doe");
});

test("request middleware replaces Express query with parsed values", () => {
  const result = invoke(validateRequest(shopListQuerySchema, ["query"]), { query: { city: "Kolkata", page: "2", limit: "20" } });
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.query.page, 2);
  assert.equal(result.req.query.limit, 20);
});

test("request middleware validates route parameters before controller execution", () => {
  const invalid = invoke(validateRequest(itemParamsSchema, ["params"]), { params: { itemId: "not-an-object-id" } });
  assert.equal(invalid.nextCalled, false);
  assert.equal(invalid.statusCode, 400);

  const valid = invoke(validateRequest(itemParamsSchema, ["params"]), { params: { itemId: "64a000000000000000000001" } });
  assert.equal(valid.nextCalled, true);
  assert.equal(valid.req.params.itemId, "64a000000000000000000001");
});

test("cart schema accepts blank optional coordinates and rejects an incomplete coordinate pair", () => {
  const valid = cartValidationSchema.safeParse({ body: {
    items: [{ product: "64a000000000000000000001", shop: "64a000000000000000000002", quantity: "2" }],
    selectedCity: "Kolkata", deliveryAddress: { text: "12 Park Street", city: "Kolkata", lat: "", lon: "" },
  } });
  assert.equal(valid.success, true);

  const invalid = cartValidationSchema.safeParse({ body: {
    items: [{ product: "64a000000000000000000001", shop: "64a000000000000000000002", quantity: 2 }],
    selectedCity: "Kolkata", deliveryAddress: { text: "12 Park Street", city: "Kolkata", lat: 22.5 },
  } });
  assert.equal(invalid.success, false);
});
