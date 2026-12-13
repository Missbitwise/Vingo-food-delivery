export const APPROVED_FOOD_ITEM_NAMES = Object.freeze([
  "Paneer Lahori",
  "Veg Cheese Sandwich",
  "Paneer Biryani",
  "Shahi Paneer",
  "Gulab Jamun",
  "Chicken Biryani",
  "Kashmiri Naan",
  "Rajma Chawal",
  "Tandoori Roti",
  "Veg Hakka Noodles",
  "Smoky BBQ Chicken Pizza",
  "Mutton Rogan Josh",
  "Kashmiri Dum Aloo",
  "Lahori Chicken",
  "Paneer Lababdar",
  "Chicken Dum Biryani",
  "Aloo Paratha",
  "Aloo Pitika",
  "Aloo Posto",
  "Amritsari Chole Kulche",
  "Andhra Chilli Chicken",
  "Appam (2 pcs)",
  "Assamese Masor Tenga",
  "Assamese Thali",
  "Bamboo Rice Bowl",
  "Bamboo Shoot Pork",
  "Bhopali Gosht Korma",
  "Bhutte Ka Kees",
  "Black Rice Kheer",
  "Bombay Vada Pav",
  "Butter Chicken",
  "Chhena Poda",
  "Chicken Chettinad",
  "Chicken Fried Rice",
  "Chicken Popcorn",
  "Chicken Seekh Kebab",
  "Chicken Thukpa",
  "Chilli Paneer",
  "Chilli Pork",
  "Chingri Malai Curry",
  "Chocolate Brownie",
  "Classic Margherita Pizza",
  "Coconut Fish Curry",
  "Crispy Corn",
  "Crispy Veg Burger",
  "Dal Bafla",
  "Dal Makhani",
  "Double Chicken Burger",
  "Egg Chicken Roll",
  "Farmhouse Pizza",
  "Filter Coffee",
  "Fish Tenga Curry",
  "Garadu Chaat",
  "Garlic Naan",
]);

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const approvedFoodItemFilter = () => ({
  name: {
    $in: APPROVED_FOOD_ITEM_NAMES.map((name) => new RegExp(`^\\s*${escapeRegExp(name)}\\s*$`, "i")),
  },
});

const normalizeName = (value) => String(value || "").trim().toLocaleLowerCase("en-IN");
const CITY_ALIASES = {
  bengaluru: "bangalore", bombay: "mumbai", calcutta: "kolkata", madras: "chennai",
  "new delhi": "delhi", gurugram: "gurgaon", cochin: "kochi", trivandrum: "thiruvananthapuram",
  baroda: "vadodara", mangaluru: "mangalore", mysore: "mysuru", trichy: "tiruchirappalli",
  tiruchirapalli: "tiruchirappalli", vishakhapatnam: "visakhapatnam", vizag: "visakhapatnam",
  allahabad: "prayagraj", belgaum: "belagavi", "chhatrapati sambhajinagar": "aurangabad",
};

export const normalizeFoodCity = (city) => {
  const key = normalizeName(city);
  return CITY_ALIASES[key] || key;
};

const approvedFoodNameKeys = new Set(APPROVED_FOOD_ITEM_NAMES.map(normalizeName));

export const isFoodOrderableInCity = (itemName, shopCity, selectedCity) => (
  approvedFoodNameKeys.has(normalizeName(itemName)) &&
  Boolean(normalizeFoodCity(selectedCity)) &&
  normalizeFoodCity(shopCity) === normalizeFoodCity(selectedCity)
);

export const buildApprovedFoodCatalogue = (items, city) => {
  const cityKey = normalizeFoodCity(city);
  const itemsByName = new Map();
  for (const item of items) {
    const key = normalizeName(item.name);
    if (!itemsByName.has(key)) itemsByName.set(key, []);
    itemsByName.get(key).push(item);
  }

  return APPROVED_FOOD_ITEM_NAMES.map((name) => {
    const candidates = itemsByName.get(normalizeName(name)) || [];
    const localItem = cityKey
      ? candidates.find((item) => normalizeFoodCity(item.shop?.city) === cityKey)
      : null;

    if (localItem) {
      return {
        ...localItem,
        name,
        catalogueKey: name,
        available: true,
      };
    }

    const representative = candidates[0];
    return {
      _id: null,
      catalogueKey: name,
      name,
      category: representative?.category || "Others",
      foodType: representative?.foodType || null,
      price: null,
      shop: null,
      available: false,
    };
  });
};
