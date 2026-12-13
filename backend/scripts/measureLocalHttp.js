const base = process.env.API_BASE_URL || "http://localhost:8000";
const city = process.argv[2] || "Jaipur";
const get = async (url) => {
  const samples = [];
  let bytes = 0;
  let status = 0;
  let body = "";
  for (let index = 0; index < 5; index += 1) {
    const start = performance.now();
    const response = await fetch(url);
    body = await response.text();
    samples.push(performance.now() - start);
    bytes = Buffer.byteLength(body);
    status = response.status;
  }
  samples.sort((a, b) => a - b);
  let data;
  try { data = JSON.parse(body); } catch { data = null; }
  return { status, p50Ms: Number(samples[Math.floor(samples.length / 2)].toFixed(1)), responseBytes: bytes, data };
};

const shopsUrl = `${base}/api/v1/shops/all?city=${encodeURIComponent(city)}`;
const shopsResult = await get(shopsUrl);
const shops = shopsResult.data || [];
const shopId = shops[0]?._id;
const results = {
  shopsAll: shopsResult,
  cityHome: await get(`${base}/api/v1/shops/city-home?city=${encodeURIComponent(city)}`),
  catalogue: await get(`${base}/api/item/catalogue?city=${encodeURIComponent(city)}`),
  cityItems: await get(`${base}/api/item/city-items?city=${encodeURIComponent(city)}`),
};
if (shopId) results.singleShopMenu = await get(`${base}/api/v1/shops/${shopId}/menu?city=${encodeURIComponent(city)}`);
const homeCatalogue = results.cityHome.data?.catalogue || [];
const menu = results.singleShopMenu?.data?.items || [];
const checks = {
  shopsArePagedAndPublicProjection: shops.length <= 50 && shops.every((shop) => !("items" in shop) && !("owner" in shop)),
  homeReturns54AvailableDishes: homeCatalogue.length === 54 && homeCatalogue.every((item) => item.available === true),
  singleMenuReturns54Items: menu.length === 54 && menu.every((item) => String(item.shop) === shopId),
  cityItemsReturnsOnlyApprovedRows: results.cityItems.data?.length === shops.length * 54,
};
if (Object.values(checks).some((passed) => !passed)) process.exitCode = 1;
for (const value of Object.values(results)) if (value?.data) delete value.data;
console.log(JSON.stringify({ city, shopCount: shops.length, checks, results }, null, 2));
