import Item from "../models/item.model.js";
import Shop from "../models/shop.model.js";
import { normalizeFoodCity } from "../utils/approvedFoodCatalogue.js";
import { deliveryAddressForStorage, hasValidOptionalCoordinates } from "../utils/deliveryAddress.js";
import { calculateOrderPricing, normalizeOrderLines, toAmountPaise, validateOrderCartRecords } from "../utils/orderCart.js";

export const loadValidatedOrderCart = async (items, selectedCity, models = { Item, Shop }) => {
  const requestedCity = normalizeFoodCity(selectedCity);
  if (!requestedCity) return { error: "Select a supported delivery city." };
  const supportedCities = await models.Shop.distinct("city", { city: { $type: "string", $ne: "" } });
  if (!supportedCities.some((city) => normalizeFoodCity(city) === requestedCity)) {
    return { error: "Select one of the currently supported delivery cities." };
  }

  let lines;
  try { lines = normalizeOrderLines(items); }
  catch (error) { return { error: error.message }; }

  const databaseItems = await models.Item.find({ _id: { $in: lines.map((line) => line.product) } })
    .select("name shop price isAvailable").lean();
  const shopIds = [...new Set(lines.map((line) => line.shop))];
  const databaseShops = await models.Shop.find({ _id: { $in: shopIds }, verificationStatus: "approved" }).select("city owner verificationStatus").lean();
  return validateOrderCartRecords(lines, databaseItems, databaseShops, selectedCity);
};

export const buildOrderAmounts = (cart) => {
  const pricing = calculateOrderPricing(cart.lines, cart.itemById);
  const shopOrders = [];
  const grouped = new Map();
  for (const line of cart.lines) {
    if (!grouped.has(line.shop)) grouped.set(line.shop, []);
    grouped.get(line.shop).push({ item: line.product, price: toAmountPaise(cart.itemById.get(line.product).price) / 100, quantity: line.quantity });
  }
  for (const [shopId, shopOrderItems] of grouped) {
    const shop = cart.shopById.get(shopId);
    shopOrders.push({
      shop: shopId,
      owner: shop.owner,
      subTotal: shopOrderItems.reduce((sum, item) => sum + toAmountPaise(item.price) * item.quantity, 0) / 100,
      status: "Pending",
      shopOrderItems,
    });
  }
  return {
    pricing,
    items: cart.lines.map(({ product, quantity }) => ({ product, quantity })),
    shopOrders,
  };
};

export const validateDeliveryAddress = (deliveryAddress, selectedCity) => {
  if (typeof deliveryAddress?.text !== "string" || deliveryAddress.text.trim().length < 5) {
    return "Enter a complete delivery address.";
  }
  if (normalizeFoodCity(deliveryAddress.city) !== normalizeFoodCity(selectedCity)) {
    return `The delivery address must be in ${selectedCity}.`;
  }
  if (!hasValidOptionalCoordinates(deliveryAddress)) {
    return "Provide both valid latitude and longitude, or leave both blank.";
  }
  return undefined;
};

export const toStoredDeliveryAddress = deliveryAddressForStorage;
