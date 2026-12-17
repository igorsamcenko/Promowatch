import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyDeal, colors as refinedColors } from "./classifier.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dataDir = join(root, "data");
const dealsPath = join(dataDir, "deals.json");
const MIN_DEALS_TOTAL = 300;
const MIN_PREVIOUS_TOTAL_RATIO = 0.6;
const SOURCE_ID = "atbmarket.com";
const ATB_BASE = "https://www.atbmarket.com";
const MAX_PAGES_PER_SOURCE = 60;
const PAGE_DELAY_MS = 700;

// ATB promo prices on its own site were checked against ATB Lviv listings (17.12.2026): same prices.
const sources = [
  { store: "АТБ", promo: "Економія", slug: "atb-economy", url: `${ATB_BASE}/catalog/economy` },
  { store: "АТБ", promo: "Акція 7 днів", slug: "atb-7-days", url: `${ATB_BASE}/catalog/388-aktsiya-7-dniv` },
  { store: "АТБ", promo: "Суперціна", slug: "atb-supertsina", url: `${ATB_BASE}/promo/sale_tovari` }
];

function decodeHtml(text = "") {
  return text
    .replace(/&quot;/g, "\"")
    .replace(/&#039;/g, "'")
    .replace(/&#8217;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function numberFrom(text = "") {
  const cleaned = decodeHtml(String(text).replace(/<[^>]*>/g, " "))
    .replace(/\u00a0/g, " ");
  const match = cleaned.match(/\d[\d\s.,]*/);
  if (!match) return null;

  let number = match[0].replace(/\s/g, "");
  const lastComma = number.lastIndexOf(",");
  const lastDot = number.lastIndexOf(".");

  if (lastComma >= 0 && lastDot >= 0) {
    const decimalSeparator = lastComma > lastDot ? "," : ".";
    const thousandsSeparator = decimalSeparator === "," ? "." : ",";
    number = number
      .replace(new RegExp(`\\${thousandsSeparator}`, "g"), "")
      .replace(decimalSeparator, ".");
  } else if (lastComma >= 0) {
    const decimals = number.length - lastComma - 1;
    number = decimals > 0 && decimals <= 2
      ? number.replace(",", ".")
      : number.replace(/,/g, "");
  } else if (lastDot >= 0) {
    const decimals = number.length - lastDot - 1;
    const groups = number.split(".");
    number = decimals > 0 && decimals <= 2 && groups.length === 2
      ? number
      : number.replace(/\./g, "");
  }

  const parsed = Number(number);
  return Number.isFinite(parsed) ? parsed : null;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function todayIso() {
  const parts = new Intl.DateTimeFormat("uk-UA", {
    timeZone: "Europe/Kyiv",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date()).reduce((acc, part) => {
    acc[part.type] = part.value;
    return acc;
  }, {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

async function readPreviousDealsTotal() {
  try {
    const previous = JSON.parse(await readFile(dealsPath, "utf8"));
    // Compare only with deals from the same source, so switching sources does not trip the drop guard.
    if (Array.isArray(previous?.deals)) {
      const sameSource = previous.deals.filter((deal) => deal?.source === SOURCE_ID).length;
      return sameSource > 0 ? sameSource : null;
    }
  } catch (error) {
    if (error?.code !== "ENOENT") {
      console.warn(`Could not read previous deals.json for import guard: ${error.message}`);
    }
  }
  return null;
}

function assertSafeImportTotal(previousTotal, newTotal) {
  if (newTotal < MIN_DEALS_TOTAL) {
    console.error(
      `Aborting import: new deals total is below absolute minimum. previous total: ${previousTotal ?? "none"}, new total: ${newTotal}, minimum: ${MIN_DEALS_TOTAL}.`
    );
    process.exit(1);
  }

  if (previousTotal !== null && newTotal < previousTotal * MIN_PREVIOUS_TOTAL_RATIO) {
    console.error(
      `Aborting import: new deals total dropped below ${Math.round(MIN_PREVIOUS_TOTAL_RATIO * 100)}% of previous total. previous total: ${previousTotal}, new total: ${newTotal}.`
    );
    process.exit(1);
  }
}

function parseSaleEnd(card, today = todayIso()) {
  const match = card.match(/custom-product-label__date">\s*до\s*(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?/i);
  if (!match) return null;
  const [, day, month, yearRaw] = match;
  let year = yearRaw ? Number(yearRaw.length === 2 ? `20${yearRaw}` : yearRaw) : Number(today.slice(0, 4));
  const mm = month.padStart(2, "0");
  const dd = day.padStart(2, "0");
  // "до 05.01" seen in December means January of the next year.
  if (!yearRaw && `${year}-${mm}-${dd}` < today && Number(today.slice(5, 7)) - Number(mm) >= 6) year += 1;
  return `${year}-${mm}-${dd}`;
}

function isExpired(end, today = todayIso()) {
  return Boolean(end && end < today);
}

function splitCards(html) {
  return html.split(/<article[^>]*\bcatalog-item\b/).slice(1).map((part) => part.split("</article>")[0]);
}

function normalizeMeasureUnit(unit) {
  const value = String(unit || "").toLowerCase();
  if (value === "г") return { unitLabel: "кг", factor: 1000, displayUnit: "г" };
  if (value === "мл") return { unitLabel: "л", factor: 1000, displayUnit: "мл" };
  if (value === "кг") return { unitLabel: "кг", factor: 1, displayUnit: "кг" };
  if (value === "л") return { unitLabel: "л", factor: 1, displayUnit: "л" };
  return null;
}

function parseDecimal(value) {
  const parsed = Number(String(value || "").replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

function inferSize(name) {
  const cleaned = name.replace(/\s+/g, " ").trim();
  const pack = cleaned.match(/(?:^|\s)(\d+)\s*(?:шт|штук|пак|табл|капс|ф\/?п|пакетик(?:и|ів)?|піпет(?:ки|ок))\s*(?:[xх×]|по)\s*(\d+(?:[.,]\d+)?)\s*(кг|г|л|мл)(?:\b|$)/i);
  if (pack) {
    const count = Number(pack[1]);
    const amount = parseDecimal(pack[2]);
    const unit = normalizeMeasureUnit(pack[3]);
    if (unit && count > 0 && amount > 0) {
      return {
        size: `${count} x ${pack[2]} ${unit.displayUnit}`,
        unitAmount: count * amount / unit.factor,
        unitLabel: unit.unitLabel
      };
    }
  }

  const matches = [...cleaned.matchAll(/(?:^|\s)(\d+(?:[.,]\d+)?)\s*(кг|г|л|мл|шт|пак|табл|капс)(?:\b|$)/gi)];
  if (!matches.length) return { size: "1 шт", unitAmount: 1, unitLabel: "шт" };

  const match = matches[matches.length - 1];
  const amount = parseDecimal(match[1]);
  const unit = normalizeMeasureUnit(match[2]);
  if (unit && amount > 0) return { size: `${match[1]} ${unit.displayUnit}`, unitAmount: amount / unit.factor, unitLabel: unit.unitLabel };
  const unitText = match[2].toLowerCase();
  if (amount > 0) return { size: `${match[1]} ${unitText}`, unitAmount: amount, unitLabel: "шт" };
  return { size: `${match[1]} ${unitText}`, unitAmount: 1, unitLabel: "шт" };
}

function parseCards(html, source) {
  const today = todayIso();
  return splitCards(html).map((card) => {
    const productId = card.match(/data-productid="(\d+)"/)?.[1];
    const name = decodeHtml(card.match(/catalog-item__title[^>]*>\s*<a[^>]*>([^<]+)/)?.[1] || "");
    const price = numberFrom(card.match(/<data value="([\d.]+)" class="product-price__top/)?.[1]);
    const old = numberFrom(card.match(/<data value="([\d.]+)" class="product-price__bottom/)?.[1]);
    if (!productId || !name || !old || !price || price >= old) return null;

    const classification = classifyDeal(name);
    const { category, subcategory } = classification;
    const end = parseSaleEnd(card, today);
    const oldRounded = round2(old);
    const priceRounded = round2(price);
    const productPath = card.match(/catalog-item__title[^>]*>\s*<a href="(\/product\/[^"]+)"/)?.[1] || "";
    return {
      externalId: `${SOURCE_ID}:${productId}`,
      name,
      ...inferSize(name),
      category,
      subcategory,
      store: source.store,
      city: "Львів",
      old: oldRounded,
      price: priceRounded,
      end,
      endStatus: end ? (isExpired(end, today) ? "expired" : "known") : "unknown",
      source: SOURCE_ID,
      sourceUrl: source.url,
      promo: source.promo,
      productUrl: productPath ? `${ATB_BASE}${decodeHtml(productPath)}` : "",
      image: decodeHtml(card.match(/<img[^>]+src="([^"]+)/)?.[1] || ""),
      color: refinedColors[category] || refinedColors["Інше"],
      importedVia: "atbmarket-html",
      discountPct: round2((1 - priceRounded / oldRounded) * 100)
    };
  }).filter(Boolean);
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 PromoWatch prototype",
      "Accept-Language": "uk-UA,uk;q=0.9"
    }
  });
  if (!response.ok) {
    const snippet = (await response.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200);
    throw new Error(`${response.status} ${response.statusText}${snippet ? ` | ${snippet}` : ""}`);
  }
  return response.text();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function lastPageFrom(html, url) {
  const path = new URL(url).pathname.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pages = [...html.matchAll(new RegExp(`href="${path}\\?page=(\\d+)"`, "g"))].map((m) => Number(m[1]));
  return pages.length ? Math.max(...pages) : 1;
}

async function importSource(source) {
  const unique = new Map();
  let pages = 0;
  let lastPage = 1;
  for (let page = 1; page <= Math.min(lastPage, MAX_PAGES_PER_SOURCE); page += 1) {
    if (page > 1) await sleep(PAGE_DELAY_MS);
    const html = await fetchText(page === 1 ? source.url : `${source.url}?page=${page}`);
    lastPage = Math.max(lastPage, lastPageFrom(html, source.url));
    const cards = parseCards(html, source);
    pages += 1;
    const before = unique.size;
    for (const item of cards) unique.set(item.externalId, item);
    if (!cards.length || unique.size === before) break;
  }

  const uniqueItems = [...unique.values()];
  const activeItems = uniqueItems.filter((item) => item.endStatus !== "expired");
  return {
    source,
    items: activeItems,
    pages,
    rawCount: uniqueItems.length,
    expiredCount: uniqueItems.length - activeItems.length,
    withoutEndDate: activeItems.filter((item) => !item.end).length
  };
}

await mkdir(dataDir, { recursive: true });

const results = [];
for (const source of sources) {
  try {
    results.push(await importSource(source));
  } catch (error) {
    results.push({ source, items: [], pages: 0, error: error.message });
  }
}

for (const result of results) {
  console.log(`${result.source.store} ${result.source.promo}: ${result.items.length} deals, ${result.pages} pages${result.error ? `, error: ${result.error}` : ""}`);
}

const dealsById = new Map();
for (const item of results.flatMap((result) => result.items)) {
  const existing = dealsById.get(item.externalId);
  if (!existing || item.price < existing.price) dealsById.set(item.externalId, item);
}

const deals = [...dealsById.values()]
  .sort((a, b) => a.store.localeCompare(b.store, "uk") || b.discountPct - a.discountPct || a.name.localeCompare(b.name, "uk"))
  .map((deal, index) => ({ id: index + 1, ...deal }));

const previousDealsTotal = await readPreviousDealsTotal();
assertSafeImportTotal(previousDealsTotal, deals.length);

const expiredSkipped = results.reduce((sum, result) => sum + (result.expiredCount || 0), 0);
const withoutEndDate = deals.filter((deal) => !deal.end).length;
const knownEndDate = deals.length - withoutEndDate;

const sourceHealth = results.map((result) => ({
  name: `${result.source.store} · ${result.source.promo}`,
  state: result.error ? "Помилка" : "Імпортовано",
  detail: result.error
    ? result.error
    : `${result.items.length} активних позицій, ${result.expiredCount || 0} прострочених прибрано, ${result.withoutEndDate || 0} без дати`,
  url: result.source.url
}));

await writeFile(dealsPath, JSON.stringify({
  meta: {
    city: "Львів",
    generatedAt: new Date().toISOString(),
    actualOn: todayIso(),
    timezone: "Europe/Kyiv",
    source: "atbmarket.com (сторінки акцій АТБ)",
    total: deals.length,
    knownEndDate,
    withoutEndDate,
    expiredSkipped
  },
  deals,
  sourceHealth
}, null, 2), "utf8");

await writeFile(join(dataDir, "source-report.json"), JSON.stringify(results.map((result) => ({
  source: result.source,
  count: result.items.length,
  pages: result.pages,
  error: result.error || null
})), null, 2), "utf8");

console.log(`Imported ${deals.length} promo items for Львів.`);
