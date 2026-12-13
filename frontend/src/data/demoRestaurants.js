// Deterministic demo catalog. Fields emitted for shops and items match the
// existing Mongoose schemas; the seed script turns these records into MongoDB docs.
import { demoShopPhotoIds } from './demoImagePolicy.js';

const cities = [
  ["Gurgaon", "Haryana", "north"], ["Hyderabad", "Telangana", "south"], ["Delhi", "Delhi", "north"], ["Chennai", "Tamil Nadu", "south"],
  ["Kolkata", "West Bengal", "east"], ["Pune", "Maharashtra", "west"], ["Mumbai", "Maharashtra", "west"], ["Bangalore", "Karnataka", "south"],
  ["Ahmedabad", "Gujarat", "west"], ["Chandigarh", "Chandigarh", "north"], ["Jaipur", "Rajasthan", "north"], ["Kochi", "Kerala", "south"],
  ["Vadodara", "Gujarat", "west"], ["Nagpur", "Maharashtra", "west"], ["Lucknow", "Uttar Pradesh", "north"], ["Coimbatore", "Tamil Nadu", "south"],
  ["Indore", "Madhya Pradesh", "central"], ["Guwahati", "Assam", "northeast"], ["Visakhapatnam", "Andhra Pradesh", "south"], ["Surat", "Gujarat", "west"],
  ["Tiruchirappalli", "Tamil Nadu", "south"], ["Ludhiana", "Punjab", "north"], ["Noida", "Uttar Pradesh", "north"], ["Dehradun", "Uttarakhand", "north"],
  ["Vijayawada", "Andhra Pradesh", "south"], ["Kanpur", "Uttar Pradesh", "north"], ["Mysuru", "Karnataka", "south"], ["Nashik", "Maharashtra", "west"],
  ["Aurangabad", "Maharashtra", "west"], ["Agra", "Uttar Pradesh", "north"], ["Udaipur", "Rajasthan", "north"], ["Jalandhar", "Punjab", "north"],
  ["Kota", "Rajasthan", "north"], ["Madurai", "Tamil Nadu", "south"], ["Prayagraj", "Uttar Pradesh", "north"], ["Bhubaneswar", "Odisha", "east"],
  ["Raipur", "Chhattisgarh", "central"], ["Panaji", "Goa", "west"], ["Margao", "Goa", "west"], ["Mangalore", "Karnataka", "south"],
  ["Patna", "Bihar", "east"], ["Ujjain", "Madhya Pradesh", "central"], ["Varanasi", "Uttar Pradesh", "north"], ["Bhopal", "Madhya Pradesh", "central"],
  ["Jammu", "Jammu and Kashmir", "north"], ["Muktsar", "Punjab", "north"], ["Panipat", "Haryana", "north"], ["Belagavi", "Karnataka", "south"],
  ["Ajmer", "Rajasthan", "north"], ["Jodhpur", "Rajasthan", "north"], ["Jalalabad", "Punjab", "north"], ["Anantapur", "Andhra Pradesh", "south"],
  ["Ratnagiri", "Maharashtra", "west"], ["Darjeeling", "West Bengal", "east"], ["Raniganj", "West Bengal", "east"],
  ["Gaya", "Bihar", "east"], ["Muzaffarpur", "Bihar", "east"], ["Bhagalpur", "Bihar", "east"], ["Amritsar", "Punjab", "north"],
  ["Patiala", "Punjab", "north"], ["Bathinda", "Punjab", "north"], ["Bikaner", "Rajasthan", "north"], ["Alwar", "Rajasthan", "north"],
  ["Pushkar", "Rajasthan", "north"], ["Kolhapur", "Maharashtra", "west"], ["Solapur", "Maharashtra", "west"], ["Sangli", "Maharashtra", "west"],
  ["Latur", "Maharashtra", "west"], ["Thane", "Maharashtra", "west"], ["Meerut", "Uttar Pradesh", "north"], ["Bareilly", "Uttar Pradesh", "north"],
  ["Gorakhpur", "Uttar Pradesh", "north"], ["Mathura", "Uttar Pradesh", "north"], ["Siliguri", "West Bengal", "east"], ["Durgapur", "West Bengal", "east"],
  ["Asansol", "West Bengal", "east"], ["Thrissur", "Kerala", "south"], ["Kozhikode", "Kerala", "south"], ["Thiruvananthapuram", "Kerala", "south"],
  ["Hubli", "Karnataka", "south"], ["Dharwad", "Karnataka", "south"], ["Davanagere", "Karnataka", "south"], ["Guntur", "Andhra Pradesh", "south"],
  ["Nellore", "Andhra Pradesh", "south"], ["Kurnool", "Andhra Pradesh", "south"], ["Jabalpur", "Madhya Pradesh", "central"], ["Gwalior", "Madhya Pradesh", "central"],
  ["Sagar", "Madhya Pradesh", "central"], ["Haridwar", "Uttarakhand", "north"], ["Rishikesh", "Uttarakhand", "north"], ["Haldwani", "Uttarakhand", "north"],
  ["Shimla", "Himachal Pradesh", "north"], ["Manali", "Himachal Pradesh", "north"], ["Dharamshala", "Himachal Pradesh", "north"], ["Dibrugarh", "Assam", "northeast"],
  ["Jorhat", "Assam", "northeast"], ["Tezpur", "Assam", "northeast"], ["Srinagar", "Jammu and Kashmir", "north"], ["Imphal", "Manipur", "northeast"],
  ["Shillong", "Meghalaya", "northeast"], ["Itanagar", "Arunachal Pradesh", "northeast"], ["Aizawl", "Mizoram", "northeast"], ["Kohima", "Nagaland", "northeast"],
  ["Agartala", "Tripura", "northeast"], ["Gangtok", "Sikkim", "east"], ["Ranchi", "Jharkhand", "east"], ["Jamshedpur", "Jharkhand", "east"],
  ["Cuttack", "Odisha", "east"], ["Puri", "Odisha", "east"], ["Kollam", "Kerala", "south"], ["Kannur", "Kerala", "south"],
  ["Tiruppur", "Tamil Nadu", "south"], ["Salem", "Tamil Nadu", "south"], ["Erode", "Tamil Nadu", "south"], ["Warangal", "Telangana", "south"],
  ["Karimnagar", "Telangana", "south"], ["Rajahmundry", "Andhra Pradesh", "south"], ["Tirupati", "Andhra Pradesh", "south"], ["Kakinada", "Andhra Pradesh", "south"],
  ["Akola", "Maharashtra", "west"], ["Amravati", "Maharashtra", "west"], ["Jalgaon", "Maharashtra", "west"], ["Navi Mumbai", "Maharashtra", "west"],
  ["Faridabad", "Haryana", "north"], ["Hisar", "Haryana", "north"], ["Rohtak", "Haryana", "north"], ["Ambala", "Haryana", "north"],
  ["Firozpur", "Punjab", "north"], ["Hoshiarpur", "Punjab", "north"], ["Sikar", "Rajasthan", "north"],
  ["Farrukhabad", "Uttar Pradesh", "north"], ["Jhansi", "Uttar Pradesh", "north"], ["Aligarh", "Uttar Pradesh", "north"], ["Rampur", "Uttar Pradesh", "north"],
  ["Bardhaman", "West Bengal", "east"], ["Kharagpur", "West Bengal", "east"], ["Berhampur", "Odisha", "east"], ["Sambalpur", "Odisha", "east"],
  ["Bilaspur", "Chhattisgarh", "central"], ["Durg", "Chhattisgarh", "central"], ["Gandhinagar", "Gujarat", "west"],
  ["Rajkot", "Gujarat", "west"], ["Bhavnagar", "Gujarat", "west"], ["Dwarka", "Gujarat", "west"], ["Panvel", "Maharashtra", "west"],
  ["Kullu", "Himachal Pradesh", "north"], ["Solan", "Himachal Pradesh", "north"], ["Nainital", "Uttarakhand", "north"], ["Mussoorie", "Uttarakhand", "north"]
];

const majorCities = new Set(["Mumbai", "Delhi", "Bangalore", "Hyderabad", "Chennai", "Kolkata", "Pune", "Ahmedabad", "Jaipur", "Lucknow", "Gurgaon", "Chandigarh"]);
const foodPhotoIds = [
  "photo-1565299624946-b28f40a0ae38", "photo-1603894584373-5ac82b2ae398", "photo-1563379091339-03246963d96c",
  "photo-1589301760014-d929f3979dbc", "photo-1546833999-b9f581a1996d", "photo-1488477181946-6428a0291777",
  "photo-1579751626657-72bc17010498", "photo-1528735602780-2552fd46c7af", "photo-1512621776951-a57141f2eefd",
  "photo-1606313564200-e75d5e30476c", "photo-1517701604599-bb29b565090c", "photo-1601050690597-df0568f70950"
];
const imageUrl = (id) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=1000&q=85`;

const prefixes = ["Saffron", "Copper", "Pepper", "Mango Leaf", "Clay Oven", "Curry Leaf", "Chilli", "Monsoon", "Tamarind", "Cardamom", "Coconut", "Cinnamon", "Mustard Seed", "Cumin", "Jasmine", "Banyan", "Lotus", "Juniper", "Lemongrass", "Red Brick", "Golden Ladle", "Velvet", "Smoky", "Wild Basil", "Roasted", "Green Chutney", "Silk Route", "Spice Loom", "Harvest", "Stone Pot", "Firefly", "Pomegranate", "Peppercorn", "Turmeric", "Cedar", "Mitti", "Nimbu", "Kesar", "Tandoor", "Dum" ];
const suffixes = ["Table", "Kitchen", "Social", "Canteen", "House", "Collective", "Courtyard", "Pantry", "Works", "Room", "Grill", "Supper Club", "Cafe", "Express", "Bistro", "Feast", "Masala Co.", "Oven", "Wok", "Diner", "Tiffin", "Thali Room", "Foodhall", "Eatery", "Curry Bar", "Street Kitchen", "Dining Co.", "Flame", "Leaf", "Ladle", "Plate", "Spoon", "Bowl", "Bazaar", "Rasoi", "Garden", "Parlour", "Kitchenette", "Roti Room", "Biryani Co.", "Dosa House", "Noodle Bar", "Chaat Corner", "Sweet Shop", "Seafood Kitchen", "Bakery", "Brew House", "Grain House", "Spice House", "Tandoori Room"];
const ownerFirstNames = ["Aarav", "Isha", "Kabir", "Sana", "Ananya", "Rohan", "Zoya", "Arjun", "Mihir", "Tara", "Karthik", "Meera", "Ishita", "Dev", "Nisha", "Parth", "Vikram", "Pooja", "Aditi", "Farhan", "Neha", "Rahul", "Simran", "Aman", "Riya", "Aditya", "Kavya", "Nikhil", "Priya", "Sameer"];
const ownerLastNames = ["Mehta", "Kulkarni", "Sethi", "Qureshi", "Rao", "Nair", "Reddy", "Shah", "Deshpande", "Iyer", "Krishnan", "Banerjee", "Mukherjee", "Patel", "Joshi", "Singh", "Rathore", "Das", "Khan", "Menon", "Kapoor", "Verma", "Chatterjee", "Pillai", "Ghosh", "Bhat", "Jain", "Saxena", "Bose", "Kaur"];
const localities = ["Central Market", "Station Road", "Lake View Road", "Market Square", "College Road", "Civil Lines", "Temple Street", "Garden Enclave", "Riverside Market", "Heritage Quarter", "Main Bazaar", "Park Avenue"];

const menuPools = {
  north: [
    ["Amritsari Chole Kulche", "North Indian", 185, "veg"], ["Paneer Lababdar", "North Indian", 285, "veg"], ["Dal Makhani", "North Indian", 245, "veg"], ["Butter Chicken", "North Indian", 345, "non veg"], ["Lahori Chicken Tikka", "North Indian", 310, "non veg"], ["Tandoori Roti", "North Indian", 35, "veg"], ["Garlic Naan", "North Indian", 65, "veg"], ["Rajma Chawal", "North Indian", 190, "veg"], ["Aloo Paratha", "North Indian", 125, "veg"], ["Kashmiri Dum Aloo", "North Indian", 260, "veg"], ["Chicken Seekh Kebab", "Snacks", 295, "non veg"], ["Gulab Jamun", "Desserts", 95, "veg"], ["Shahi Paneer", "North Indian", 280, "veg"], ["Mutton Rogan Josh", "North Indian", 390, "non veg"]
  ],
  south: [
    ["Masala Dosa", "South Indian", 155, "veg"], ["Ghee Podi Idli", "South Indian", 125, "veg"], ["Medu Vada", "South Indian", 95, "veg"], ["Rava Onion Dosa", "South Indian", 175, "veg"], ["Ven Pongal", "South Indian", 145, "veg"], ["Mini South Indian Meals", "South Indian", 235, "veg"], ["Chicken Chettinad", "South Indian", 325, "non veg"], ["Andhra Chilli Chicken", "South Indian", 295, "non veg"], ["Coconut Fish Curry", "South Indian", 360, "non veg"], ["Appam (2 pcs)", "South Indian", 95, "veg"], ["Lemon Rice", "South Indian", 145, "veg"], ["Filter Coffee", "Others", 65, "veg"], ["Mysore Masala Dosa", "South Indian", 185, "veg"], ["Payasam", "Desserts", 110, "veg"]
  ],
  west: [
    ["Kolhapuri Chicken Rassa", "Main Course", 330, "non veg"], ["Misal Pav", "Snacks", 150, "veg"], ["Pav Bhaji", "Fast Food", 175, "veg"], ["Gujarati Kadhi Khichdi", "Main Course", 220, "veg"], ["Khandvi", "Snacks", 115, "veg"], ["Puran Poli", "Desserts", 105, "veg"], ["Bombay Vada Pav", "Fast Food", 75, "veg"], ["Surti Locho", "Snacks", 135, "veg"], ["Malvani Fish Thali", "Main Course", 395, "non veg"], ["Paneer Tikka", "North Indian", 260, "veg"], ["Konkani Sol Kadhi", "Others", 90, "veg"], ["Sabudana Vada", "Snacks", 125, "veg"], ["Dabeli", "Fast Food", 75, "veg"], ["Shrikhand Puri", "Desserts", 160, "veg"]
  ],
  east: [
    ["Kosha Mangsho", "Main Course", 340, "non veg"], ["Shorshe Maach", "Main Course", 365, "non veg"], ["Luchi Alur Dom", "North Indian", 185, "veg"], ["Bengali Veg Thali", "Main Course", 245, "veg"], ["Chingri Malai Curry", "Main Course", 390, "non veg"], ["Momos (8 pcs)", "Snacks", 160, "non veg"], ["Thukpa", "Others", 190, "non veg"], ["Pakhala Bhata", "Main Course", 210, "veg"], ["Chhena Poda", "Desserts", 125, "veg"], ["Mishti Doi", "Desserts", 95, "veg"], ["Egg Chicken Roll", "Fast Food", 175, "non veg"], ["Aloo Posto", "Main Course", 220, "veg"], ["Bamboo Shoot Pork", "Main Course", 340, "non veg"], ["Assamese Masor Tenga", "Main Course", 320, "non veg"]
  ],
  central: [
    ["Indori Poha Jalebi", "Snacks", 115, "veg"], ["Dal Bafla", "North Indian", 245, "veg"], ["Bhutte Ka Kees", "Snacks", 145, "veg"], ["Bhopali Gosht Korma", "Main Course", 370, "non veg"], ["Sagar Masala Dosa", "South Indian", 165, "veg"], ["Paneer Tikka Masala", "North Indian", 285, "veg"], ["Chicken Biryani", "Main Course", 310, "non veg"], ["Veg Pulao", "Main Course", 190, "veg"], ["Sabudana Khichdi", "Snacks", 135, "veg"], ["Mawa Bati", "Desserts", 120, "veg"], ["Garadu Chaat", "Snacks", 155, "veg"], ["Tandoori Chicken", "North Indian", 335, "non veg"], ["Hara Bhara Kebab", "Snacks", 185, "veg"], ["Rabdi Malpua", "Desserts", 145, "veg"]
  ],
  northeast: [
    ["Assamese Thali", "Main Course", 265, "non veg"], ["Masor Tenga Rice", "Main Course", 315, "non veg"], ["Pork with Bamboo Shoot", "Main Course", 350, "non veg"], ["Smoked Chicken with Axone", "Main Course", 330, "non veg"], ["Veg Jadoh", "Main Course", 245, "veg"], ["Pitha Platter", "Desserts", 145, "veg"], ["Momos (8 pcs)", "Snacks", 155, "veg"], ["Thukpa Bowl", "Others", 185, "non veg"], ["Fish tenga curry", "Main Course", 320, "non veg"], ["Bamboo Rice Bowl", "Main Course", 210, "veg"], ["Aloo Pitika", "Snacks", 130, "veg"], ["Chilli Pork", "Chinese", 325, "non veg"], ["Black Rice Kheer", "Desserts", 155, "veg"], ["Chicken Thukpa", "Others", 225, "non veg"]
  ]
};
const generalMenu = [
  ["Classic Margherita Pizza", "Pizza", 275, "veg"], ["Farmhouse Pizza", "Pizza", 345, "veg"], ["Smoky BBQ Chicken Pizza", "Pizza", 395, "non veg"], ["Crispy Veg Burger", "Burgers", 165, "veg"], ["Double Chicken Burger", "Burgers", 245, "non veg"], ["Chilli Paneer", "Chinese", 245, "veg"], ["Veg Hakka Noodles", "Chinese", 195, "veg"], ["Chicken Fried Rice", "Chinese", 225, "non veg"], ["Chicken Dum Biryani", "Main Course", 315, "non veg"], ["Paneer Biryani", "Main Course", 255, "veg"], ["Veg Cheese Sandwich", "Sandwiches", 155, "veg"], ["Chocolate Brownie", "Desserts", 125, "veg"], ["Crispy Corn", "Snacks", 175, "veg"], ["Chicken Popcorn", "Fast Food", 210, "non veg"]
];

// Expose the fixture's original base-price definitions to backend tooling that
// must apply the same deterministic per-city/per-shop pricing formula.
export const demoFoodBasePriceDefinitions = Object.freeze(
  [...Object.values(menuPools).flat(), ...generalMenu].map(([name, category, basePrice, foodType]) => ({
    name,
    category,
    basePrice,
    foodType,
  }))
);

const nameFor = (index) => `${prefixes[Math.floor(index / suffixes.length) % prefixes.length]} ${suffixes[index % suffixes.length]}`;
const slug = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const demoRestaurants = cities.map(([city, state, region], cityIndex) => {
  const shopCount = majorCities.has(city) ? 8 : 5;
  const regionMenu = menuPools[region];
  const shops = Array.from({ length: shopCount }, (_, shopIndex) => {
    const shopNumber = cityIndex * 8 + shopIndex;
    const pool = shopIndex % 3 === 0 ? regionMenu : [...regionMenu, ...generalMenu];
    const itemCount = 8 + (shopIndex % 5); // Eight to twelve distinct items per outlet.
    const items = Array.from({ length: itemCount }, (_, itemIndex) => {
      const dish = pool[(shopIndex * 3 + itemIndex) % pool.length];
      const [name, category, basePrice, foodType] = dish;
      const price = Math.max(35, Math.round((basePrice * (1 + (cityIndex % 5) * 0.035 + shopIndex * 0.012)) / 5) * 5);
      return [name, category, price, foodType, imageUrl(foodPhotoIds[(shopNumber + itemIndex) % foodPhotoIds.length])];
    });
    const firstName = ownerFirstNames[shopNumber % ownerFirstNames.length];
    const lastName = ownerLastNames[Math.floor(shopNumber / ownerFirstNames.length) % ownerLastNames.length];
    return {
      name: nameFor(shopNumber),
      address: `${localities[(cityIndex + shopIndex) % localities.length]}, ${city}`,
      image: imageUrl(demoShopPhotoIds[shopNumber % demoShopPhotoIds.length]),
      owner: [`${firstName} ${lastName}`, `${slug(city)}-${String(shopIndex + 1).padStart(2, "0")}`],
      items
    };
  });
  return { city, state, shops };
});

export default demoRestaurants;
