import test, { mock } from "node:test";
import assert from "node:assert/strict";
import DeliveryAssignment from "../models/deliveryAssignment.model.js";
import Order from "../models/order.model.js";
import User from "../models/user.model.js";
import { getAvailableJobs } from "../controllers/order.controller.js";

const ids = { rider: "64a000000000000000000001", otherRider: "64a000000000000000000002", customer: "64a000000000000000000003", order: "64b000000000000000000001", sub: "64b000000000000000000002", assignment: "64d000000000000000000001" };
const res = () => ({ statusCode: 0, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
const emptyQuery = { select() { return this; }, populate() { return this; }, sort() { return this; }, lean: async () => [] };

test("only the assigned rider receives active customer delivery details", async (t) => {
  const address = { text: "12 Example Road, Sector 4", city: "Pune", lat: 18.5, lon: 73.8 };
  const assignment = { _id: ids.assignment, order: ids.order, shopOrderId: ids.sub, assignedTo: ids.rider, status: "assigned", shop: { name: "Shop", address: "Pickup Road" } };
  const activeOrder = { user: ids.customer, paymentMethod: "COD", deliveryAddress: address, shopOrders: [{ _id: ids.sub, status: "Driver Assigned", deliveryBoy: ids.rider, subTotal: 200 }] };
  const assignmentList = mock.method(DeliveryAssignment, "find", () => emptyQuery);
  const activeLookup = mock.method(DeliveryAssignment, "findOne", (filter) => {
    assert.equal(String(filter.assignedTo), ids.rider);
    assert.equal(filter.status, "assigned");
    return { populate() { return this; }, lean: async () => assignment };
  });
  const orderLookup = mock.method(Order, "findOne", (filter) => {
    assert.deepEqual(filter.shopOrders.$elemMatch, { _id: ids.sub, deliveryBoy: ids.rider, status: { $in: ["Driver Assigned", "Out for Delivery"] } });
    return { select() { return this; }, lean: async () => activeOrder };
  });
  const customerLookup = mock.method(User, "findById", (id) => {
    assert.equal(String(id), ids.customer);
    return { select() { return this; }, lean: async () => ({ fullName: "Test Customer", email: "customer@example.com", mobile: "9876543210" }) };
  });
  t.after(() => { assignmentList.mock.restore(); activeLookup.mock.restore(); orderLookup.mock.restore(); customerLookup.mock.restore(); });

  const response = res();
  await getAvailableJobs({ user: { _id: ids.rider } }, response);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.activeJob.deliveryAddress, address);
  assert.equal(response.body.activeJob.shopAddress, "Pickup Road");
  assert.deepEqual(response.body.activeJob.customer, { fullName: "Test Customer", email: "customer@example.com", mobile: "9876543210" });
});

test("an unassigned rider's available-job response contains no customer address or contact", async (t) => {
  const assignmentList = mock.method(DeliveryAssignment, "find", () => emptyQuery);
  const activeLookup = mock.method(DeliveryAssignment, "findOne", (filter) => {
    assert.equal(String(filter.assignedTo), ids.otherRider);
    return { populate() { return this; }, lean: async () => null };
  });
  const orderLookup = mock.method(Order, "findOne", async () => { throw new Error("unassigned rider must not read an order"); });
  const customerLookup = mock.method(User, "findById", async () => { throw new Error("unassigned rider must not read customer data"); });
  t.after(() => { assignmentList.mock.restore(); activeLookup.mock.restore(); orderLookup.mock.restore(); customerLookup.mock.restore(); });

  const response = res();
  await getAvailableJobs({ user: { _id: ids.otherRider } }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.activeJob, null);
  assert.deepEqual(response.body.jobs, []);
});
