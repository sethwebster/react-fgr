import puppeteer from "puppeteer";
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage();
const warnings = [];
page.on("console", (m) => { if (/Cannot update a component/.test(m.text())) warnings.push(m.text().slice(0, 200)); });
await page.goto("http://127.0.0.1:3000/gallery", { waitUntil: "networkidle0", timeout: 120000 });
await new Promise((r) => setTimeout(r, 1500));
console.log("after load:", warnings.length);
// Open the lightbox (PortalIsland mounts with the Lightbox island).
await page.click("img");
await new Promise((r) => setTimeout(r, 1500));
console.log("after lightbox open:", warnings.length);
// Navigate away and back through adapter Links.
await page.click('a[href="/"]').catch(() => {});
await new Promise((r) => setTimeout(r, 2000));
console.log("after navigation:", warnings.length);
if (warnings.length) console.log("WARNING:", warnings[0]);
await browser.close();
