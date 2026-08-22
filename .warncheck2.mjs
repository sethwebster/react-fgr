import puppeteer from "puppeteer";
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 800 });
const warnings = [];
page.on("console", (m) => { if (/Cannot update a component/.test(m.text())) warnings.push(m.text().slice(0, 250)); });
await page.goto("http://127.0.0.1:3000/", { waitUntil: "networkidle0", timeout: 120000 });
await new Promise((r) => setTimeout(r, 1200));
// Mobile menu toggle: lucide island presence swap inside compiled Nav.
const buttons = await page.$$eval("button", (bs) => bs.map((b) => b.getAttribute("aria-label") || b.textContent?.slice(0, 20)));
console.log("buttons:", JSON.stringify(buttons));
for (let i = 0; i < 3; i++) {
  await page.click("header button").catch(() => {});
  await new Promise((r) => setTimeout(r, 600));
}
console.log("after menu toggles:", warnings.length);
// Navigate with menu interactions mixed.
await page.click('a[href^="/letters"]').catch(() => {});
await new Promise((r) => setTimeout(r, 2000));
await page.click('a[href="/gallery"]').catch(() => {});
await new Promise((r) => setTimeout(r, 2500));
await page.click("img").catch(() => {});
await new Promise((r) => setTimeout(r, 1200));
// Lightbox arrows / close
await page.keyboard.press("ArrowRight");
await new Promise((r) => setTimeout(r, 800));
await page.keyboard.press("Escape");
await new Promise((r) => setTimeout(r, 800));
console.log("after full tour:", warnings.length);
if (warnings.length) console.log("WARNING:", warnings[0]);
await browser.close();
