import WebSocket from "ws";

const debugBase = process.env.CDP_URL || "http://localhost:9223";
const appUrl = process.env.APP_URL || "http://127.0.0.1:4173/home";
const targets = await (await fetch(`${debugBase}/json`)).json();
const page = targets.find((target) => target.type === "page");
if (!page) throw new Error("No Edge page is available for measurement.");

const socket = new WebSocket(page.webSocketDebuggerUrl, { origin: "http://localhost" });
await new Promise((resolve, reject) => {
  socket.once("open", resolve);
  socket.once("error", reject);
});

let nextId = 0;
const pending = new Map();
const requests = new Map();
const failed = [];
const eventTimes = {};
socket.on("message", (raw) => {
  const message = JSON.parse(raw.toString());
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
    return;
  }
  if (message.method === "Network.requestWillBeSent") {
    requests.set(message.params.requestId, { url: message.params.request.url, type: message.params.type, bytes: 0 });
  } else if (message.method === "Network.responseReceived") {
    const request = requests.get(message.params.requestId);
    if (request) request.status = message.params.response.status;
  } else if (message.method === "Network.loadingFinished") {
    const request = requests.get(message.params.requestId);
    if (request) request.bytes = message.params.encodedDataLength || 0;
  } else if (message.method === "Network.loadingFailed") failed.push({ url: requests.get(message.params.requestId)?.url, reason: message.params.errorText });
  else if (message.method === "Page.loadEventFired") eventTimes.loadEvent = performance.now();
});

const command = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, { resolve, reject });
  socket.send(JSON.stringify({ id, method, params }));
});
await command("Network.enable");
await command("Page.enable");
const city = process.env.CITY;
const routeUrl = process.env.APP_URL || `${appUrl}?perf=1`;
if (city) {
  await command("Page.navigate", { url: new URL(routeUrl).origin });
  await new Promise((resolve) => setTimeout(resolve, 500));
  await command("Runtime.evaluate", { expression: `localStorage.setItem('vingo_selected_city', ${JSON.stringify(city)}); localStorage.setItem('vingo_cached_city', ${JSON.stringify(city)});` });
}
requests.clear();
failed.length = 0;
delete eventTimes.loadEvent;
const started = performance.now();
await command("Page.navigate", { url: routeUrl });
await new Promise((resolve) => setTimeout(resolve, 7000));
const evaluated = await command("Runtime.evaluate", {
  expression: `JSON.stringify({timing: {load: performance.timing.loadEventEnd-performance.timing.navigationStart, domContentLoaded: performance.timing.domContentLoadedEventEnd-performance.timing.navigationStart}, paints: performance.getEntriesByType('paint').map(x=>({name:x.name,startTime:x.startTime})), resources: performance.getEntriesByType('resource').map(x=>({name:x.name,transferSize:x.transferSize,initiatorType:x.initiatorType}))})`,
  returnByValue: true,
});
const resourceData = JSON.parse(evaluated.result.value);
const initialRequestCount = requests.size;
const initialTransferBytes = [...requests.values()].reduce((sum, request) => sum + request.bytes, 0);
const initialImageRequests = [...requests.values()].filter((request) => request.type === "Image");
const imagesBeforeScroll = (await command("Runtime.evaluate", { expression: "JSON.stringify([...document.images].map(img=>({src:img.currentSrc||img.src,complete:img.complete,naturalWidth:img.naturalWidth})) )", returnByValue: true })).result.value;
await command("Runtime.evaluate", { expression: "window.scrollTo(0, document.body.scrollHeight)" });
await new Promise((resolve) => setTimeout(resolve, 2000));
const imagesAfterScroll = (await command("Runtime.evaluate", { expression: "JSON.stringify([...document.images].map(img=>({src:img.currentSrc||img.src,complete:img.complete,naturalWidth:img.naturalWidth})) )", returnByValue: true })).result.value;
const beforeImageState = JSON.parse(imagesBeforeScroll);
const afterImageState = JSON.parse(imagesAfterScroll);
const requestList = [...requests.values()];
let cartSmoke = null;
if (process.env.CART_TEST === "1") {
  const addResult = await command("Runtime.evaluate", {
    expression: `(() => { const heading = [...document.querySelectorAll('h3')].find((node) => node.textContent.trim()); const card = heading?.closest('.group'); const buttons = card?.querySelectorAll('button'); if (!buttons || buttons.length < 2) return { added: false }; buttons[1].click(); return { added: true, name: heading.textContent.trim(), cartStored: Boolean(localStorage.getItem('cartItem')) }; })()`,
    returnByValue: true,
  });
  await command("Page.navigate", { url: `${new URL(routeUrl).origin}/cart` });
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const cartState = await command("Runtime.evaluate", {
    expression: `JSON.stringify({ hasItem: document.body.innerText.includes(${JSON.stringify(addResult.result.value.name || "")}), hasCheckoutButton: document.body.innerText.includes('Proceed to CheckOut'), imageSources: [...document.images].map((image) => image.currentSrc || image.src) })`,
    returnByValue: true,
  });
  cartSmoke = { addResult: addResult.result.value, rendered: JSON.parse(cartState.result.value) };
}
console.log(JSON.stringify({
  elapsedToSampleMs: Number((performance.now() - started).toFixed(1)),
  loadEventMs: Number((eventTimes.loadEvent ? eventTimes.loadEvent - started : NaN).toFixed(1)),
  requestCount: requestList.length,
  apiRequestCount: requestList.filter((request) => /\/api\//.test(request.url)).length,
  imageRequestCount: requestList.filter((request) => request.type === "Image").length,
  imageRequestsNearInitialView: requestList.filter((request) => request.type === "Image").map(({ url, bytes, status }) => ({ url: url.split("/").pop(), bytes, status })),
  failedRequests: failed.length,
  failedRequestDetails: failed,
  initialRequestCount,
  initialTransferBytes,
  initialImageRequestCount: initialImageRequests.length,
  initialImageUrls: initialImageRequests.map((request) => ({ url: request.url.split("/").pop(), bytes: request.bytes, status: request.status })),
  imagesBeforeScroll: { elements: beforeImageState.length, loaded: beforeImageState.filter((image) => image.complete && image.naturalWidth > 0).length },
  imagesAfterScroll: { elements: afterImageState.length, loaded: afterImageState.filter((image) => image.complete && image.naturalWidth > 0).length },
  resourceBytes: requestList.reduce((sum, request) => sum + request.bytes, 0),
  browserTiming: resourceData.timing,
  finalLocation: (await command("Runtime.evaluate", { expression: "location.href", returnByValue: true })).result.value,
  paints: resourceData.paints,
  resourceTimingCount: resourceData.resources.length,
  resourceSummary: resourceData.resources.map((resource) => ({ name: resource.name.split("/").pop(), transferSize: resource.transferSize, initiatorType: resource.initiatorType })),
  transferBytes: resourceData.resources.reduce((sum, resource) => sum + resource.transferSize, 0),
  cartSmoke,
}, null, 2));
socket.close();
