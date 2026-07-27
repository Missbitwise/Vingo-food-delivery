// import dotenv from "dotenv";
// dotenv.config();
// import { v2 as cloudinary } from 'cloudinary';
// cloudinary.config({ 
//     cloud_name: process.env.CLOUDINARY_CLOUD_NAME, 
//     api_key: process.env.CLOUDINARY_API_KEY, 
//     api_secret: process.env.CLOUDINARY_API_SECRET
// });
// cloudinary.api.ping()
//     .then(result => console.log("✅ PING SUCCESS:", result))
//     .catch(error => console.error("❌ PING FAILED:", error));


import dotenv from "dotenv";
dotenv.config();
import crypto from "crypto";
import fs from "fs";
import https from "https";
import path from "path";

const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
const apiKey = process.env.CLOUDINARY_API_KEY;
const apiSecret = process.env.CLOUDINARY_API_SECRET;

const filePath = 'C:\\Users\\urmi\\AppData\\Local\\Temp\\uploads\\1782463748329-zoshua-colah-VIqcVqZ1uxM-unsplash.jpg';
const timestamp = Math.round(new Date().getTime() / 1000);

// Generate signature: SHA1 of "timestamp=<value><api_secret>"
const signatureString = `timestamp=${timestamp}${apiSecret}`;
const signature = crypto.createHash("sha1").update(signatureString).digest("hex");

// Construct multipart form data body manually
const boundary = "----NodeFormBoundary" + Math.random().toString(36).substring(2);
const fileBuffer = fs.readFileSync(filePath);
const fileName = path.basename(filePath);

const fields = [
  { name: "api_key", value: apiKey },
  { name: "timestamp", value: timestamp.toString() },
  { name: "signature", value: signature }
];

let body = Buffer.alloc(0);

for (const field of fields) {
  body = Buffer.concat([
    body,
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field.name}"\r\n\r\n${field.value}\r\n`)
  ]);
}

body = Buffer.concat([
  body,
  Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: image/jpeg\r\n\r\n`),
  fileBuffer,
  Buffer.from(`\r\n--${boundary}--\r\n`)
]);

const options = {
  hostname: "api.cloudinary.com",
  path: `/v1_1/${cloudName}/image/upload`,
  method: "POST",
  headers: {
    "Content-Type": `multipart/form-data; boundary=${boundary}`,
    "Content-Length": body.length
  }
};

console.log("Sending manual upload request to Cloudinary...");
const req = https.request(options, (res) => {
  let responseData = "";
  res.on("data", (chunk) => { responseData += chunk; });
  res.on("end", () => {
    console.log("\n--- CLOUDINARY API RESPONSE ---");
    console.log("Status Code:", res.statusCode);
    console.log("Error Header:", res.headers['x-cld-error']);
    console.log("Response Body:", responseData);
    console.log("-------------------------------\n");
  });
});

req.on("error", (e) => {
  console.error("Request Error:", e);
});

req.write(body);
req.end();
