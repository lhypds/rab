import { DAY_UNIT, inquiryUnitOf, priceNow, priceUnitOf } from "./rates.js";

export function formatCoords(latitude, longitude) {
  const lat = `${Math.abs(latitude).toFixed(5)}°${latitude >= 0 ? "N" : "S"}`;
  const lon = `${Math.abs(longitude).toFixed(5)}°${longitude >= 0 ? "E" : "W"}`;
  return `${lat} ${lon}`;
}

export function formatUsername(username) {
  return `@${username}`;
}

// Who an exchange is with, from how it is addressed (see messageTarget in the
// server): a name; or, for one about a request asked without a name,
// "~<request>" — its maker, who has no name here — and "<name>~<request>",
// whoever answered it. Null for the nameless one.
export function threadName(handle) {
  const cut = String(handle ?? "").indexOf("~");
  if (cut === -1) return handle || null;
  return handle.slice(0, cut) || null;
}

// An item's number, for people to say and write down: made from its id — the
// second it was made, in Japan's time — and nothing else, so it is never kept
// and never changes. Eight letters: the year's last two digits; the month as a
// letter (J F M A Y U L G S O N D, from its English name, no two alike); then
// the second within that month, counted in letters, A for nought, five of them.
// "26DDSLUV" is 2026-12-20 14:54:33. Each second has one number of its own;
// the number of 2126 is that of 2026, a hundred years being as far as it goes.
const ITEM_CODE_MONTHS = "JFMAYULGSOND";
const JAPAN_MS = 9 * 3600 * 1000;

export function itemCode(id) {
  const stamp = Number(id);
  if (!Number.isFinite(stamp) || stamp <= 0) return null;
  const japan = new Date(stamp + JAPAN_MS);
  const year = japan.getUTCFullYear();
  const month = japan.getUTCMonth();
  let second = Math.floor((japan.getTime() - Date.UTC(year, month, 1)) / 1000);
  let letters = "";
  for (let place = 0; place < 5; place += 1) {
    letters = String.fromCharCode(65 + (second % 26)) + letters;
    second = Math.floor(second / 26);
  }
  return `${String(year % 100).padStart(2, "0")}${ITEM_CODE_MONTHS[month]}${letters}`;
}

// The other way: the second an item's number says, as an id is written (a
// millisecond, the first of that second), taking its year to be 2000–2099.
// Null for what is no item's number.
export function idFromItemCode(code) {
  const match = /^(\d\d)([A-Z])([A-Z]{5})$/.exec(String(code ?? "").trim().toUpperCase());
  if (!match) return null;
  const month = ITEM_CODE_MONTHS.indexOf(match[2]);
  if (month === -1) return null;
  let second = 0;
  for (const letter of match[3]) second = second * 26 + (letter.charCodeAt(0) - 65);
  const start = Date.UTC(2000 + Number(match[1]), month, 1);
  if (second * 1000 >= Date.UTC(2000 + Number(match[1]), month + 1, 1) - start) return null;
  return String(start - JAPAN_MS + second * 1000);
}

export const CURRENCIES = ["JPY", "CNY", "USD", "EUR"];

// The currency a new item starts in: the one paid where the reader is — yen
// in Japan, yuan in China, euros in the euro's countries — whatever language
// the page is read in, and one select away from being any of the others.
// Dollars anywhere else, and where nobody knows where the reader is.
const EURO = ["AT", "BE", "HR", "CY", "EE", "FI", "FR", "DE", "GR", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PT", "SK", "SI", "ES"];
export function defaultCurrency(country) {
  const code = String(country ?? "").toUpperCase();
  if (code === "JP") return "JPY";
  if (code === "CN") return "CNY";
  if (EURO.includes(code)) return "EUR";
  return "USD";
}

// The mark a currency is written with, on its own: ¥ for yen and for yuan, $,
// €. The code itself where the browser knows no mark for it.
export function currencySymbol(currency, locale) {
  try {
    const parts = new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0);
    return parts.find((part) => part.type === "currency")?.value ?? currency;
  } catch {
    return currency;
  }
}

// How many places after the point a currency is counted in: none for the yen,
// two for the dollar. Never more than two.
export function currencyDigits(currency) {
  try {
    return Math.min(2, new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits);
  } catch {
    return 2;
  }
}

// An amount brought to the smallest coin its currency has: ¥333.33 is ¥333.
export function roundPrice(amount, currency) {
  const scale = 10 ** currencyDigits(currency);
  return Math.round(Number(amount) * scale) / scale;
}

// A price as its own currency writes it. Whole amounts lose the decimals — a
// tent at ¥1,500 a day is not ¥1,500.00 — and anything with cents keeps both;
// the yen has none at all.
export function formatPrice(amount, currency, locale) {
  const value = Number(amount);
  if (amount == null || amount === "" || !Number.isFinite(value)) return "";
  const digits = currencyDigits(currency);
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: Number.isInteger(roundPrice(value, currency)) ? 0 : digits,
      maximumFractionDigits: digits,
    }).format(value);
  } catch {
    return `${value} ${currency}`;
  }
}

// The piece of the clock an item is booked and priced in, as words: "30 min",
// "1 hour".
export function unitName(unit, t) {
  if (unit === "visit") return t("item.unitVisit");
  if (unit === "month") return t("item.unitMonth");
  if (unit === DAY_UNIT) return t("item.unitDay");
  return unit === 60 ? t("item.unitHour") : t("item.unitMinutes", { count: unit });
}

// A length of time in minutes as words: "2 hours", "90 minutes".
export function durationName(minutes, t) {
  return minutes % 60 === 0 ? t("calendar.hours", { count: minutes / 60 }) : t("calendar.minutes", { count: minutes });
}

// Whether an item is for sale. What it would be sold for may be written on
// one that is not: `forSale` says which. One that does not say is, where it
// has a sum.
export function forSale(item) {
  return item.gift !== true && item.salePrice != null && item.forSale !== false;
}

// Whether an item is given away for nothing: whoever takes it keeps it.
export function isGift(item) {
  return item.gift === true;
}

// What an item costs, as one line: a day of it, or one stretch of its pricing unit —
// today's day and this time of it, where its price is not the same all the time.
export function priceLine(item, locale, t) {
  // A request says what its maker would pay, and when they need it.
  if (item.kind === "request") return requestLine(item, locale, t);
  // A page (a spot) has no price of its own: each item on it has its own.
  if (item.spot) return "";
  // One that is only for sale says what it is sold for.
  if (item.rentable === false && forSale(item)) {
    return t(item.service ? "item.saleLineService" : "item.saleLine", { price: formatPrice(item.salePrice, item.currency, locale) });
  }
  // One given away — or, a service, done — for nothing says so, booked or not.
  if (isGift(item)) return t(item.service ? "item.giftLineService" : "item.giftLine");
  // One offered no way — not lent out, not for sale, not given — has no price.
  if (item.rentable === false) return "";
  // One that says no price is asked about, however it is booked.
  const now = priceNow(item);
  if (now == null) return t("item.priceOnRequest");
  const price = formatPrice(now, item.currency, locale);
  // Booked by asking, the price is for whatever its owner said it is for.
  if (item.mode === "inquiry" && inquiryUnitOf(item) !== DAY_UNIT) {
    return t("item.perHour", { price, unit: unitName(inquiryUnitOf(item), t) });
  }
  return item.mode === "time" ? t("item.perHour", { price, unit: unitName(priceUnitOf(item), t) }) : t("item.perDay", { price });
}

// A price written out in full and to the whole unit — ¥12,500, never ¥1.3万
// and never ¥12,500.50: what is said of a price when it is asked about.
export function wholePrice(amount, currency, locale) {
  const value = Number(amount);
  if (amount == null || amount === "" || !Number.isFinite(value)) return "";
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(value);
  } catch {
    return String(Math.round(value));
  }
}

// The same price small enough for a pin or a calendar square: ¥1.5K.
export function compactPrice(amount, currency, locale) {
  const value = Number(amount);
  if (amount == null || amount === "" || !Number.isFinite(value)) return "";
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      notation: value >= 10000 ? "compact" : "standard",
      minimumFractionDigits: 0,
      maximumFractionDigits: value >= 10000 ? 1 : Number.isInteger(value) ? 0 : 2,
    }).format(value);
  } catch {
    return String(value);
  }
}

export function relativeTime(iso, locale, t) {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "";
  const seconds = Math.round((Date.now() - time) / 1000);
  if (seconds < 60) return t("time.justNow");
  const units = [
    ["minute", 60],
    ["hour", 3600],
    ["day", 86400],
  ];
  let chosen = units[0];
  for (const unit of units) {
    if (seconds >= unit[1]) chosen = unit;
  }
  if (seconds >= 604800) return new Date(time).toLocaleDateString(locale);
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  return formatter.format(-Math.floor(seconds / chosen[1]), chosen[0]);
}

export function formatDate(iso, locale) {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "";
  return new Date(time).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
}

// A phone number as it is typed, kept and shown: its digits and nothing
// between them — a + at the front, where there is one, and no hyphens, spaces
// or brackets. Where a number's groups are differs from country to country,
// so none are marked.
export function barePhone(value) {
  const typed = String(value ?? "").trim();
  return (typed.startsWith("+") ? "+" : "") + typed.replace(/\D/g, "");
}

// What a request ("I need") says under its name: what its maker would pay —
// or that it is open — and the dates it is needed between, where it says.
export const requestBudget = (item, locale, t) =>
  item.budget != null ? t("request.budgetLine", { price: wholePrice(item.budget, item.currency, locale) }) : t("request.budgetOpen");

export function requestLine(item, locale, t) {
  const budget = requestBudget(item, locale, t);
  const dates = requestDates(item, locale);
  return dates ? `${budget} · ${dates}` : budget;
}

export function requestDates(item, locale) {
  const day = (value) => {
    try {
      return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(new Date(`${value}T00:00:00`));
    } catch {
      return value;
    }
  };
  if (item.start && item.end && item.start !== item.end) return `${day(item.start)}–${day(item.end)}`;
  if (item.start || item.end) return day(item.start || item.end);
  return "";
}
