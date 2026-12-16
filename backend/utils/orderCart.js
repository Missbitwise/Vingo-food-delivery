import { normalizeFoodCity } from "./approvedFoodCatalogue.js";

const objectIdPattern = /^[a-f\d]{24}$/i;

export const normalizeOrderLines = (items) => {
  if (!Array.isArray(items) || items.length === 0) throw new Error("Cart is empty.");

  const merged = new Map();
  for (const line of items) {
    const productId = String(line?.product || "");
    const submittedShopId = line?.shop?._id || line?.shop || line?.shopId?._id || line?.shopId;
    const shopId = String(submittedShopId || "");
    const quantity = Number(line?.quantity);
    if (!objectIdPattern.test(productId)) throw new Error("A cart item has an invalid Item ID. Refresh your cart and try again.");
    if (!objectIdPattern.test(shopId)) throw new Error("A cart item is missing a valid shop. Refresh your cart and try again.");
    if (!Number.isSafeInteger(quantity) || quantity < 1) throw new Error("Cart item quantities must be positive whole numbers.");

    const previous = merged.get(productId);
    if (previous && previous.shop !== shopId) throw new Error("A cart item is linked to conflicting shops.");
    const combinedQuantity = (previous?.quantity || 0) + quantity;
    if (!Number.isSafeInteger(combinedQuantity)) throw new Error("Cart item quantity is too large.");
    merged.set(productId, { product: productId, shop: shopId, quantity: combinedQuantity });
  }
  return [...merged.values()];
};

export const deliveryFeePerShop = (subtotal) => Number(subtotal) >= 500 ? 0 : 40;
export const toAmountPaise = (amount) => Math.round((Number(amount) + Number.EPSILON) * 100);

export const calculateOrderPricing = (lines, itemById) => {
  const subtotalPaise = lines.reduce((sum, line) => {
    const price = Number(itemById.get(line.product)?.price);
    return sum + toAmountPaise(price) * line.quantity;
  }, 0);
  const shopCount = new Set(lines.map((line) => line.shop)).size;
  const subtotal = subtotalPaise / 100;
  const deliveryFee = shopCount * deliveryFeePerShop(subtotal);
  return { subtotal, deliveryFee, total: (subtotalPaise + toAmountPaise(deliveryFee)) / 100, shopCount };
};

export const validateOrderCartRecords = (lines, databaseItems, databaseShops, selectedCity) => {
  const itemById = new Map(databaseItems.map((item) => [String(item._id), item]));
  if (itemById.size !== lines.length) return { error: "One or more cart items no longer exist. Refresh your cart and try again." };

  for (const line of lines) {
    const item = itemById.get(line.product);
    if (item.isAvailable === false) return { error: `${item.name} is currently unavailable.` };
    if (String(item.shop) !== line.shop) return { error: `${item.name} does not belong to the selected shop.` };
  }

  const shopById = new Map(databaseShops.map((shop) => [String(shop._id), shop]));
  for (const shopId of new Set(lines.map((line) => line.shop))) {
    const shop = shopById.get(shopId);
    if (!shop) return { error: "A shop in your cart no longer exists. Refresh your cart and try again." };
    if (shop.verificationStatus !== "approved") return { error: "A shop in your cart is awaiting verification and cannot receive orders yet." };
    if (normalizeFoodCity(shop.city) !== normalizeFoodCity(selectedCity)) {
      return { error: `Your cart contains a shop outside ${selectedCity}. Switch cities and rebuild your cart.` };
    }
    if (!shop.owner) return { error: "A shop in your cart is not linked to an owner." };
  }

  return { lines, itemById, shopById };
};
