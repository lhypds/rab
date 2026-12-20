import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as api from "../../api.js";
import { ActionButton, Checkbox, Modal, Select, TextArea, showToast } from "../../ui/index.js";
import { addDays, daysBetween, formatDay, formatRange, today, weekdayNames } from "../../utils/days.js";
import { CURRENCIES, compactPrice, currencyDigits, durationName, forSale, formatPrice, isGift, currencySymbol, defaultCurrency, formatCoords, roundPrice, unitName, wholePrice } from "../../utils/format.js";
import { uploadPhoto } from "../../utils/image.js";
import PublishAsField from "../PublishAsField/index.js";
import SpotField from "../SpotField/index.js";
import { categoriesFor, isAdultCategory } from "../../utils/categories.js";
import { dialCodeOf } from "../../utils/dialing.js";
import { AREA_TYPES, MAPBOX_TOKEN, addressLanguage, areaAt, areaOf, areasAt, geocode, locate, locationPermission, postcodeOf, savedView } from "../../utils/mapbox.js";
import { cancelLine } from "../../utils/bookings.js";
import { openPreview, writePreview } from "../../utils/preview.js";
import { clockOf, fixedDurationOf, hourPrice, inquiryUnitOf, INQUIRY_UNITS, listPrice, minDurationOf, minutesOf, openByRule, priceUnitOf, STEP, unitOf, UNITS } from "../../utils/rates.js";
import { currentRegion, loadRegion, useRegion } from "../../utils/region.js";
import { useAuth } from "../AuthProvider/index.js";
import Calendar from "../Calendar/index.js";
import CategoryIcon from "../CategoryIcon/index.js";
import ContactFields, { FollowContacts, contactLines, keptContacts, noContacts } from "../ContactFields/index.js";
import LocationField, { PLACE_MAX } from "../LocationField/index.js";
import { WeekHours } from "../TimeTable/index.js";
import styles from "./item.module.css";

const TITLE_MAX = 80;
// A few words for what it is, apart from its name: kept short.
const WHAT_MAX = 40;
const HOMEPAGE_MAX = 500;
const LINKS_MAX = 10;
// A page's address as the item's page will link to it: "https://" in front of
// one written without (the server does the same when it is saved).
const homepageOf = (written) => {
  const address = written.trim();
  return !address || /^https?:\/\//i.test(address) ? address : `https://${address}`;
};
const DESCRIPTION_MAX = 2000;
const IMAGES_MAX = 100;
const AREA_SEARCH_MS = 350;
// How far ahead the calendar reaches, the same year the server keeps.
const CALENDAR_DAYS = 366;
// How many photographs go up at once: enough that a hundred of them is not a
// queue, few enough that a phone is not compressing a dozen at a time.
const UPLOADS_AT_ONCE = 3;

const MODES = ["day", "time", "inquiry"];
// How many areas an item can be offered in besides the first.
const MORE_REGIONS_MAX = 3;
const CANCEL_MODES = ["any", "none", "before"];
const CANCEL_UNITS = ["days", "hours"];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const HOUR_RULES_MAX = 12;
// Every half hour of the day, for the hours a price rule is for.
// The times of day hours can start and end on, `step` minutes apart, as the
// rows of the house dropdown — under a first row that is no time at all: a
// rule that has not been given its hours yet.
const timeOptions = (step) => [
  { value: "", label: "--:--" },
  ...Array.from({ length: (24 * 60) / step + 1 }, (_, index) => ({ value: clockOf(index * step), label: clockOf(index * step) })),
];

// The times the hours of an item booked by the date can start and end on:
// every half hour.
const DAY_TIME_OPTIONS = timeOptions(30);

let ruleSeed = 0;
const newRule = (fields) => ({ id: `r${++ruleSeed}`, price: "", days: [], dates: [], start: "", end: "", ...fields });

// How the form holds what an item costs, in layers, each over the last: one
// base price; a base price of their own for single dates, set on the calendar
// of dates; and, by the time, a price of its own for a stretch of one date,
// set on the week's timetable a cell at a time. Read out of the item's price rules as they are
// kept (see server/rates.js) — and a rule that is neither, from when rules
// were written freely or a stretch of hours could be priced, is kept as it is
// (`extraRates`) rather than lost.

// Several items changed at once (see `bulk`): the form's parts, each ticked to
// be applied or left alone, and what each one sends of an item. Nothing that
// is one item's alone — its name, its photographs — is among them. The dates
// are: what the calendar and the week's timetable say here is every one's.
const BULK_KEYS = {
  kind: ["service"],
  category: ["category"],
  region: ["region", "moreRegions"],
  location: ["latitude", "longitude", "place"],
  terms: ["rentable", "mode", "unit", "minDuration", "fixedDuration", "priceUnit", "rates", "hours", "hoursOff", "openDays", "dayHours", "currency", "deposit", "salePrice", "forSale", "gift", "closed", "opened"],
  cancel: ["cancel"],
  contacts: ["contacts", "followContacts"],
};

// The item such a form starts from — the first of the ones picked — without
// what it says of single dates: a date's own price, hours painted for a date.
// Those start empty, and are whatever is set on the calendar and timetable.
function forMany(item) {
  return {
    ...item,
    rates: (item.rates ?? []).slice(0, 1),
    hours: (item.hours ?? []).filter((range) => !range.dates),
    hoursOff: [],
  };
}

// One part of the form. Of one item it is only what is in it. Of several
// (`ctl`), the parts are named down the left of the sheet, and only the one
// pressed there is shown: this one, where it is that one.
function Part({ ctl, group, children }) {
  if (!ctl) return children;
  return ctl.active === group ? children : null;
}

function startingPricing(item, calendar) {
  const rates = item?.rates ?? [];
  const byTime = item?.mode === "time";
  // The rules for hours: the item's stretches that name no dates — "09:00 to
  // 18:00, Monday to Friday". None, for a new item: nothing can be booked
  // until hours are given, by a rule or painted on a date.
  const hourRules = byTime
    ? (item.hours ?? [])
        .filter((range) => !range.dates)
        // Hours for every day are shown with every day ticked, which is
        // what they are: nothing ticked is not a thing a rule can say.
        .map((range) => newRule({ days: range.days ?? EVERY_DAY, start: range.start, end: range.end }))
    : [];
  const datePrices = {};
  // The stretches of single dates with a price of their own, set on the
  // week's timetable a cell at a time: [{ day, start, end, price }].
  const slotPrices = [];
  const extraRates = [];
  for (const rate of rates.slice(1)) {
    if (rate.dates?.length && !rate.days && !rate.start) {
      for (const day of rate.dates) datePrices[day] = String(rate.price);
      continue;
    }
    if (byTime && rate.dates?.length && !rate.days && rate.start && rate.end) {
      for (const day of rate.dates) slotPrices.push({ day, start: rate.start, end: rate.end, price: String(rate.price) });
      continue;
    }
    extraRates.push(rate);
  }
  // A price once given to a date on the item's page is that date's base price
  // too, and is brought in here to be kept with the rest (see save).
  if (!byTime) {
    for (const day of calendar?.days ?? []) {
      if (day.available && day.price != null && !(day.day in datePrices)) datePrices[day.day] = String(day.price);
    }
  }
  return { basePrice: rates[0]?.price != null ? String(rates[0].price) : "", datePrices, slotPrices, extraRates, hourRules };
}

// The usual hours of an item booked by the date as the form holds them: the
// rules it keeps, or — kept once as one stretch, or as only the days of the
// week — one rule of the days it can be had and that stretch, if any.
function startingDayRules(item) {
  const kept = item?.dayHours;
  if (Array.isArray(kept) && kept.length > 0) {
    return kept.map((rule) => newRule({ days: rule.days ?? EVERY_DAY, start: rule.start ?? "", end: rule.end ?? "" }));
  }
  return [newRule({ days: item?.openDays ?? EVERY_DAY, start: kept?.start ?? "", end: kept?.end ?? "" })];
}

// The days of the week the usual hours of an item booked by the date tick:
// the days it can be had.
const dayOpenDays = (rules) => [...new Set(rules.flatMap((rule) => rule.days))].sort();

// The way the owner is reached that a form starts with, where the item says
// none: a message here on rab, however it is booked — the one way every
// account has. The ways the account has written down for itself (`own`) are
// not put in for it: they are there to be picked, under the fields (see
// ContactFields' `saved`). Somebody else's starts with an empty line: it has
// no account to send a message to.
function startingContacts(mode, shared, own) {
  if (shared) return noContacts();
  return messageOnly();
}

// That one way: a message here.
const messageOnly = () => [{ type: "message", value: "" }];

// By the time, every price is written in the form for one step of the clock
// it is booked in — the base price, a date's, a stretch's — and kept for the
// stretch the owner prices by (`priceUnit`, an hour say): brought onto the
// step here, and back onto the stretch as it is kept (see stepRate).
function startingFields(item, calendar, lang) {
  const fields = startingFieldsAsSaved(item, calendar, lang);
  if (fields.mode !== "time" || fields.priceUnit === fields.unit) return fields;
  const by = fields.unit / fields.priceUnit;
  const scale = (price) => (price === "" || price == null ? price : exactPrice(Number(price) * by));
  return {
    ...fields,
    basePrice: scale(fields.basePrice),
    datePrices: Object.fromEntries(Object.entries(fields.datePrices).map(([day, price]) => [day, scale(price)])),
    slotPrices: fields.slotPrices.map((slot) => ({ ...slot, price: scale(slot.price) })),
    extraRates: fields.extraRates.map((rate) => ({ ...rate, price: Number(scale(rate.price)) })),
  };
}

function startingFieldsAsSaved(item, calendar, lang) {
  return {
    // Whose it is: the account's own, or somebody else's that the account is
    // writing down — which anybody may then change or delete.
    shared: item?.shared === true,
    // Whether it is a spot — a collection of the account's items — rather
    // than one item (see PublishAsField). Everything else is asked the same.
    spot: item?.spot === true,
    category: item?.category ?? "",
    title: item?.title ?? "",
    what: item?.what ?? "",
    // How many of it there are: one, to start with.
    quantity: String(item?.quantity ?? 1),
    description: item?.description ?? "",
    // Its own pages somewhere else, as addresses: one empty line to start.
    links: item?.links?.length > 0 ? item.links : [""],
    // How it is booked: by the date, or by the date and the time — and, for
    // the second, the hours of the week it can be had.
    mode: item?.shared === true ? "inquiry" : MODES.includes(item?.mode) ? item.mode : "day",
    // How the owner is reached, where it is booked by asking: the first way,
    // then as many more as are added, each a kind and what is written for
    // it. One line to start with; a line left empty is not kept.
    // Whether it is reached the way its account is — the account's own
    // contacts, as they are on its sheet now and whenever they change —
    // rather than by ways written on the item: the tick over the contacts.
    // A new one is; one that has ways of its own written is not. Somebody
    // else's never is: it has no account behind it.
    followContacts: item?.shared === true ? false : item ? item.followContacts === true : true,
    contacts:
      item?.contacts?.length > 0
        ? contactLines(item.contacts)
        : // One with none written: a message here on rab, the way there
          // always is — except somebody else's, which has nobody to write to.
          item?.shared === true
          ? noContacts()
          : messageOnly(),
    // And what its price is for, which may be a whole day: kept apart from
    // the pricing unit of an item booked by the time, which may not.
    inquiryUnit: inquiryUnitOf(item),
    // The piece of the clock it is booked in, where it is booked by the time.
    unit: unitOf(item),
    // The shortest stretch one booking may be: a whole number of that unit.
    minDuration: minDurationOf(item),
    // Whether a booking is exactly that long, rather than that long at least.
    fixedDuration: fixedDurationOf(item),
    // And the stretch of the clock its prices are for, which is its own choice.
    priceUnit: priceUnitOf(item),
    // The hours it can be had, in two parts: the rules (`hourRules`), and what
    // was painted for particular dates in their place (`hourDates`, with
    // `hoursOff` for the dates wiped clean).
    // When a confirmed booking may still be called off by whoever made it:
    // any time, not at all, or up to so many days before it starts.
    // The last is said as a count and what it counts: days, or hours.
    cancelMode: ["days", "hours"].includes(item?.cancel?.mode) ? "before" : (item?.cancel?.mode ?? "any"),
    cancelUnit: item?.cancel?.mode === "hours" ? "hours" : "days",
    cancelCount: String(item?.cancel?.days ?? item?.cancel?.hours ?? 3),
    // Whether a deposit is asked for on top of the price, and how much — in
    // the item's currency.
    depositOn: item?.deposit != null,
    deposit: item?.deposit != null ? String(item.deposit) : "",
    // Whether it is for sale as well, and for how much — in its currency.
    // The sum may be written on one that is not for sale too.
    saleOn: item != null && forSale(item),
    // Or given away for nothing, in place of being sold.
    giftOn: item != null && isGift(item),
    // Whether it is lent out — for temporary use — at all: one that is not
    // is only for sale, and has none of what follows about booking it.
    rentOn: item?.rentable !== false,
    // Whether it is a service rather than a thing: only the words asked
    // with change, and what it is said to be where it is shown.
    service: item?.service === true,
    salePrice: item?.salePrice != null ? String(item.salePrice) : "",
    // What it costs — the base price, and the dates with one of their own —
    // and the rules for hours.
    ...startingPricing(item, calendar),
    hourDates: item?.mode === "time" ? (item.hours ?? []).filter((range) => range.dates) : [],
    hoursOff: item?.mode === "time" ? (item.hoursOff ?? []) : [],
    // The rule for days: the days of the week it can be had. Every day, until
    // some are unticked.
    openDays: item?.openDays ?? EVERY_DAY,
    // The usual hours, where it is booked by the date: rules of days of the
    // week and the hours it is handed over in on them, the whole day where
    // they are left empty. The days no rule ticks are the days it cannot be
    // had (see dayOpenDays).
    dayRules: startingDayRules(item),
    // Where the reader is, not what language they read in (see defaultCurrency).
    currency: item?.currency ?? defaultCurrency(currentRegion().country),
    images: item?.images ?? [],
    // No place until one is asked for: a service has no doorway, and not
    // everybody wants a pin on their street.
    located: item?.located ?? false,
    latitude: item?.latitude ?? null,
    longitude: item?.longitude ?? null,
    place: item?.place ?? "",
    // The area it is offered in: { name, detail, bbox }, or null until one is
    // picked — and one has to be.
    region: item?.region ?? null,
    // The areas added to it, for something that stands between two: each one
    // an area, or nothing yet where one has been added and not picked.
    moreRegions: (item?.moreRegions ?? []).slice(0, MORE_REGIONS_MAX),
    // What the calendar says of single dates, against the rule: the ones
    // closed, and the ones opened though the rule leaves their day out.
    closed: (calendar?.days ?? []).filter((day) => !day.available).map((day) => day.day),
    opened: (calendar?.days ?? []).filter((day) => day.available && day.price == null).map((day) => day.day),
  };
}

// Those rules as they would be saved: the ones whose hours are in order.
function cleanHourRules(rules) {
  return rules
    .filter((rule) => timed(rule) && rule.start < rule.end)
    .map((rule) => ({ start: rule.start, end: rule.end, days: rule.days.length === 0 || rule.days.length === 7 ? null : rule.days }));
}

// A price as typed, as a number — or null where it is not one.
// A step's price is kept to six places, not two: a third of 10 kept as 3.33
// would come back as 9.99 for the hour it is a third of. Two are shown.
const exactPrice = (number) => String(Math.round(number * 1e6) / 1e6);
// Two places, or as few as the currency has: none for the yen.
const shownPrice = (text, currency) => {
  if (text == null || text === "" || !Number.isFinite(Number(text))) return text;
  const digits = currencyDigits(currency);
  return new RegExp(`^\\d*${digits ? `\\.?\\d{0,${digits}}` : ""}$`).test(String(text)) ? text : String(roundPrice(text, currency));
};
// What may be typed for a price: figures, and a point where the currency has
// anything after one.
const priceText = (value, currency) => value.replace(currencyDigits(currency) ? /[^\d.]/g : /\D/g, "");

const priceOf = (text) => (String(text).trim() !== "" && Number.isFinite(Number(text)) ? Number(text) : null);

// What the form's layers come to as the rules that are kept, each one over
// the ones before it: the base price; whatever older rules it was handed; the
// dates with a base price of their own, the ones at one price together; and
// last, by the time, the stretches of single dates priced on their own.
function cleanRates(fields, byTime) {
  const base = priceOf(fields.basePrice);
  const byPrice = new Map();
  for (const [day, text] of Object.entries(fields.datePrices)) {
    const price = priceOf(text);
    if (price !== null) byPrice.set(price, [...(byPrice.get(price) ?? []), day]);
  }
  const own = [
    ...[...byPrice.entries()].map(([price, dates]) => ({ price, days: null, dates: dates.sort() })),
    ...(byTime ? slotRates(fields.slotPrices) : []),
  ];
  // No default price: nothing at all, where no date has a price of its own
  // either — and otherwise a first rule that says none, so the dates priced
  // are, and every other day is priced on request.
  if (base === null) return own.length === 0 ? [] : [{ price: null, days: null }, ...own];
  return [{ price: base, days: null }, ...fields.extraRates, ...own];
}

// The stretches of single dates priced on their own, as the fewest rules that
// say them: a date's stretches that touch and cost the same are one stretch,
// and the same stretch at the same price on several dates is one rule for
// those dates. Dates gone by are let go of.
function slotRates(slots) {
  const from = today();
  const byDay = new Map();
  for (const slot of slots) {
    if (slot.day < from || priceOf(slot.price) === null) continue;
    byDay.set(slot.day, [...(byDay.get(slot.day) ?? []), { ...slot, price: priceOf(slot.price) }]);
  }
  const byRule = new Map();
  for (const [day, list] of byDay) {
    list.sort((a, b) => a.start.localeCompare(b.start));
    const joined = [];
    for (const slot of list) {
      const last = joined[joined.length - 1];
      if (last && last.end === slot.start && last.price === slot.price) last.end = slot.end;
      else joined.push({ ...slot });
    }
    for (const slot of joined) {
      const key = `${slot.start}-${slot.end}-${slot.price}`;
      const rule = byRule.get(key) ?? { price: slot.price, days: null, dates: [], start: slot.start, end: slot.end };
      rule.dates.push(day);
      byRule.set(key, rule);
    }
  }
  return [...byRule.values()].map((rule) => ({ ...rule, dates: rule.dates.sort() }));
}

// One stretch of one date given a price — or, with no price, put back to what
// the date costs: whatever was said of any part of that stretch before is
// cut away first, the parts of it either side kept.
function withSlotPrice(slots, { day, start, end, price }) {
  const kept = [];
  for (const slot of slots) {
    if (slot.day !== day || slot.end <= start || slot.start >= end) {
      kept.push(slot);
      continue;
    }
    if (slot.start < start) kept.push({ ...slot, end: start });
    if (slot.end > end) kept.push({ ...slot, start: end });
  }
  return priceOf(price) === null ? kept : [...kept, { day, start, end, price }];
}

// A stretch in minutes brought onto whole steps of `unit`: the nearest
// number of them not shorter than it, one at least and a day at most.
const wholeSteps = (minutes, unit) =>
  Math.min(Math.floor(1440 / unit) * unit, Math.max(unit, Math.ceil((Number(minutes) || 0) / unit) * unit));

// The two arrows at the right edge of a number's box, one over the other: the
// app's own — the menu's chevron — not the browser's, which look like whatever
// system it runs on. `onTurn` is told 1 for the upper and -1 for the lower.
function NumberArrows({ onTurn }) {
  return (
    <span className={styles.countArrows}>
      {/* Not stops for the keyboard: its own arrow keys turn the box. */}
      <button type="button" tabIndex={-1} aria-label="+" onClick={() => onTurn(1)}>
        <svg viewBox="0 0 12 8" aria-hidden="true">
          <path d="M1 7l5-5 5 5" />
        </svg>
      </button>
      <button type="button" tabIndex={-1} aria-label="-" onClick={() => onTurn(-1)}>
        <svg viewBox="0 0 12 8" aria-hidden="true">
          <path d="M1 1l5 5 5-5" />
        </svg>
      </button>
    </span>
  );
}

// A number of minutes, turned a `step` at a time by its arrows, the arrow
// keys or the mouse wheel over it; `onDone` is told what it came to once it
// is left, which may be something typed between steps.
const WHEEL_PAUSE = 120; // milliseconds of quiet that end one turn of the wheel
const WHEEL_CLICK = 100; // pixels one click of a wheel scrolls
function MinutesInput({ value, step, max, onChange, onDone, label, suffix }) {
  const ref = useRef(null);
  // What is being typed, which may be nothing for a moment.
  const [text, setText] = useState(null);
  const turn = (steps) => {
    const by = steps * step;
    setText(null);
    onChange(Math.min(max, Math.max(step, Math.round((Number(value) || step) / step) * step + by)));
  };
  // The wheel is listened for directly: React's is passive, and the page
  // would scroll as well.
  const turnRef = useRef(turn);
  turnRef.current = turn;
  useEffect(() => {
    // Over the arrows as well as over the number.
    const input = ref.current;
    const box = input.parentElement;
    // One click of the wheel can come as a run of events — a smooth-scrolling
    // wheel or a trackpad sends dozens — so a step is taken for the first
    // event after a pause, and in a run that goes on, one more for each
    // click's worth of scrolling.
    let last = -Infinity;
    let run = 0;
    const wheel = (event) => {
      event.preventDefault();
      if (event.deltaY === 0) return;
      const pixels = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaMode === 2 ? event.deltaY * WHEEL_CLICK : event.deltaY;
      const fresh = event.timeStamp - last > WHEEL_PAUSE;
      last = event.timeStamp;
      let steps = 0;
      if (fresh) {
        run = 0;
        steps = Math.sign(pixels);
      } else {
        run += pixels;
        steps = Math.trunc(run / WHEEL_CLICK);
        run -= steps * WHEEL_CLICK;
      }
      if (steps === 0) return;
      // Turned, it is being worked on: leaving it then brings it onto steps.
      if (document.activeElement !== input) input.focus();
      turnRef.current(-steps);
    };
    box.addEventListener("wheel", wheel, { passive: false });
    return () => box.removeEventListener("wheel", wheel);
  }, []);
  return (
    <span className={styles.minutes}>
      <span className={`${styles.count} ${styles.countShort}`}>
      <input
        ref={ref}
        type="number"
        className="text-input mono"
        value={text ?? value}
        min={step}
        max={max}
        step={step}
        inputMode="numeric"
        aria-label={label}
        onChange={(event) => {
          const typed = event.target.value.replace(/\D/g, "");
          setText(typed);
          if (typed !== "") onChange(Number(typed));
        }}
        onBlur={() => {
          setText(null);
          onDone(value);
        }}
      />
        <NumberArrows onTurn={turn} />
      </span>
      <span>{suffix}</span>
    </span>
  );
}

// Whether a rule names hours, and whether the ones it names are in order.
const timed = (rule) => Boolean(rule.start && rule.end);

// A field for a price, with the mark of the currency it is in standing before
// the figure — ¥, $, € — so a number in it is read as money, and as which.
function PriceInput({ currency, className, ...field }) {
  return (
    <span className={className ? `${styles.priced} ${className}` : styles.priced}>
      <span aria-hidden="true">{currencySymbol(currency)}</span>
      <input className="text-input mono" {...field} />
    </span>
  );
}

// The days of the week a rule is for, as seven small boxes. None ticked is
// every day.
// With `allowed`, the days not among them are greyed and cannot be pressed.
function Weekdays({ value, onChange, names, label, allowed = null }) {
  // The day a press has just unticked. The pointer is still on it, and a day
  // under the pointer is turned over the way a ticked one is — which would
  // read as the press having done nothing. So it is drawn plain until the
  // pointer has left.
  const [quiet, setQuiet] = useState(null);
  return (
    <span className={styles.weekdays} role="group" aria-label={label}>
      {names.map((name, day) => {
        const on = value.includes(day);
        return (
          <button
            // The seven days in order; nothing else identifies them.
            // eslint-disable-next-line react/no-array-index-key
            key={day}
            type="button"
            className={[styles.weekday, on && styles.weekdayOn, day === quiet && styles.quiet].filter(Boolean).join(" ")}
            aria-pressed={on}
            disabled={Boolean(allowed) && !allowed.includes(day)}
            onClick={() => {
              if (on) setQuiet(day);
              onChange(on ? value.filter((each) => each !== day) : [...value, day].sort());
            }}
            onPointerLeave={() => day === quiet && setQuiet(null)}
          >
            {name}
          </button>
        );
      })}
    </span>
  );
}

// Whether two areas are the same one: the same name over the same ground, give
// or take the rounding an area is kept with.
function sameArea(a, b) {
  return Boolean(a && b) && a.name === b.name && a.bbox.every((edge, index) => Math.abs(edge - b.bbox[index]) < 1e-4);
}

// Whether one area is inside another: its ground within the other's, and the
// other named in what it is called or in the line saying where it is — 傘鉾町,
// "京都府京都市下京区", is inside 京都市. The ground alone does not say: the box
// round a big town has its neighbours in it too, and 向日市 is not in 京都市.
// (The same rule as the server's, in server/index.js.)
function areaWithin(inner, outer) {
  const edge = 0.002;
  const [west, south, east, north] = inner.bbox;
  const [outerWest, outerSouth, outerEast, outerNorth] = outer.bbox;
  if (west < outerWest - edge || south < outerSouth - edge || east > outerEast + edge || north > outerNorth + edge) return false;
  return inner.name.includes(outer.name) || (inner.detail ?? "").includes(outer.name);
}

// Whether two areas cannot both be an item's: the same one, or one inside the
// other.
function areasOverlap(a, b) {
  return Boolean(a && b) && (sameArea(a, b) || areaWithin(a, b) || areaWithin(b, a));
}

// Where the reader is: from where the browser says they are, or failing that
// from where the map is looking. Null where nothing says.
async function whereabouts() {
  let spot = null;
  const permission = await locationPermission();
  if (permission !== "denied" && permission !== "unsupported") spot = await locate();
  return spot ?? savedView() ?? currentRegion().center ?? null;
}

// The area an item is offered in: a search for a town, a ward or a prefecture,
// and once one is picked, its name — which is pressed to pick another, and
// opens the search again with the area left as it was until one is chosen.
// Not a <form> — it stands inside the item's.
//
// A postcode is searched for too, and answers with two areas to choose
// between: the town it is in, and the neighbourhood of that town it is. The
// same two are offered for where the reader is (`near`, where the form knows
// it already) as soon as the search is opened, before anything is typed: the
// town is what the form filled in, and the neighbourhood is under it.
//
// `taken` is the areas the item is offered in already, in its other fields:
// an area is said once, so those are left out of what is listed here — and
// with them whatever is inside one of them, or has one of them inside it.
// The most the list of answers under (or over) the field stands, and the
// room it keeps from the window's edge.
const AREA_LIST_MAX_H = 280;
const AREA_EDGE = 8;

// (Exported: the form for asking for something has the same field.)
export function AreaField({ value, onChange, near = null, taken = [] }) {
  const { t } = useTranslation();
  const { country } = useRegion();
  // Places are named in the language of the country the reader is in.
  const lang = addressLanguage(country);
  const [query, setQuery] = useState("");
  const [places, setPlaces] = useState(null);
  // Whether the search is open, and the areas round the reader that are
  // offered while it is.
  const [changing, setChanging] = useState(false);
  const [nearby, setNearby] = useState([]);

  useEffect(() => {
    if (!changing) return undefined;
    const controller = new AbortController();
    (async () => {
      const spot = near ?? (await whereabouts());
      if (!spot || controller.signal.aborted) return;
      areasAt(spot.latitude, spot.longitude, lang, controller.signal)
        .then((found) => setNearby(found.filter((place) => areaOf(place))))
        .catch(() => {});
    })();
    return () => controller.abort();
  }, [changing, near, lang]);

  useEffect(() => {
    const text = query.trim();
    if (text.length < 2) {
      setPlaces(null);
      return undefined;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      // Leant towards wherever the map was last looking, inside the reader's
      // country — the same search the map's own field makes, kept to places
      // big enough to be an area.
      const postcode = postcodeOf(text);
      const search = postcode
        ? // A postcode is a neighbourhood: the town it is in, and itself.
          // The neighbourhood is the one the postcode found, where it found
          // one — the middle of it may stand nearer the next one over.
          geocode(postcode, { lang, country, types: "postcode,locality", limit: 1, signal: controller.signal }).then(async ([hit]) => {
            if (!hit) return [];
            const around = await areasAt(hit.latitude, hit.longitude, lang, controller.signal);
            const town = around.find((place) => place.type === "place");
            const neighbourhood = hit.type === "locality" ? hit : around.find((place) => place.type === "locality");
            return [town, neighbourhood].filter(Boolean);
          })
        : geocode(text, { lang, country, near: savedView() ?? currentRegion().center, types: AREA_TYPES, signal: controller.signal });
      search
        .then((found) => setPlaces({ list: found.filter((place) => areaOf(place)) }))
        .catch((error) => {
          if (error?.name !== "AbortError") setPlaces({ error: t("map.searchFailed") });
        });
    }, AREA_SEARCH_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, lang, country, t]);

  function close() {
    setQuery("");
    setPlaces(null);
    setChanging(false);
  }

  function choose(place) {
    close();
    onChange(areaOf(place));
  }

  // What is listed under the field: what the search found, and before
  // anything is searched for, the areas round the reader.
  const listed = places ?? (changing && nearby.length > 0 ? { list: nearby } : null);
  // Without the areas the item has already, or any that overlaps one. Nothing is said about a list of
  // nearby areas that comes to none: only a search can find nothing.
  const free = listed?.list?.filter((place) => !taken.some((area) => areasOverlap(area, areaOf(place))));
  const offered = !listed || (!places && free.length === 0) ? null : listed.list ? { list: free } : listed;

  // The answers stand over the form, in front of it, rather than in it: the
  // fields under this one stay where they are while the list is open. Placed
  // from where the field stands, and again as the sheet scrolls or the window
  // is resized — downwards unless the room is plainly upstairs, as a menu's is
  // (see Select).
  const searchRef = useRef(null);
  const [box, setBox] = useState(null);
  const open = Boolean(offered);
  useLayoutEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const rect = searchRef.current?.querySelector("input")?.getBoundingClientRect();
      if (!rect) return;
      const below = window.innerHeight - rect.bottom - AREA_EDGE;
      const above = rect.top - AREA_EDGE;
      const up = below < Math.min(AREA_LIST_MAX_H, above);
      setBox({
        left: rect.left,
        width: rect.width,
        top: up ? undefined : rect.bottom - 1,
        bottom: up ? window.innerHeight - rect.top - 1 : undefined,
        maxHeight: Math.min(AREA_LIST_MAX_H, up ? above : below),
      });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open]);

  if (value && !changing) {
    return (
      <button type="button" className={styles.area} aria-haspopup="listbox" onClick={() => setChanging(true)}>
        <span className={styles.areaName}>
          <strong>{value.name}</strong>
          {value.detail && <span>{value.detail}</span>}
        </span>
      </button>
    );
  }

  return (
    <div
      ref={searchRef}
      className={styles.areaSearch}
      role="search"
      // Left without choosing, the search closes and the area is what it was.
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close();
      }}
    >
      <input
        className="text-input"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onFocus={() => setChanging(true)}
        // Opened by pressing the area, it is ready to be typed in.
        autoFocus={Boolean(value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape" && value) {
            event.stopPropagation();
            close();
            return;
          }
          if (event.key === "Enter") {
            // Enter picks the first answer; it must not publish the form.
            event.preventDefault();
            if (offered?.list?.[0]) choose(offered.list[0]);
          }
        }}
        placeholder={t("item.regionPlaceholder")}
        aria-label={t("item.region")}
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        disabled={!MAPBOX_TOKEN}
      />
      {offered && (
        <ul className={styles.areaResults} style={box ?? { visibility: "hidden" }}>
          {offered.error && <li className={styles.areaNote}>{offered.error}</li>}
          {offered.list?.length === 0 && <li className={styles.areaNote}>{t("map.searchEmpty")}</li>}
          {offered.list?.map((place) => (
            <li key={place.id}>
              <button
                type="button"
                className={styles.areaResult}
                // The field keeps the focus, so pressing an answer does not
                // close the list from under the press.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(place)}
              >
                <strong>{place.name}</strong>
                {place.detail && <span>{place.detail}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Putting something out for rent, and changing it afterwards: the item's page
// written as a form. What it is and what it looks like on the left; what it
// costs and when it can be had on the right; and a preview of the page all of
// that comes to before any of it is published.
//
// The form is in two parts on the one sheet, for a new item and for one that
// exists alike: what the item is — its category, its name, its photographs,
// where it is — down the left, and when it can be had and what it costs down
// the right; scrolled through, and saved or published from its foot.
// A list with the entry at `index` swapped with the one `by` (-1 or 1) from it.
function moved(list, index, by) {
  const to = index + by;
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

// `bulk`: the ids of several items changed at once, `item` being the first of
// them, which the form starts from. Each part is then ticked to be applied,
// and saving writes the parts ticked — and nothing else — over every one.
export default function ItemModal({ isOpen, item: given = null, bulk = null, calendar = null, onClose, onSaved }) {
  const { t, i18n } = useTranslation();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const item = useMemo(() => (bulk && given ? forMany(given) : given), [given, Boolean(bulk)]);
  // The parts ticked, where several are changed at once, and the one of them
  // shown at the right of the sheet. The two are apart: pressing a part's
  // name shows it, and its tick alone says whether it is applied.
  const [applied, setApplied] = useState([]);
  const [active, setActive] = useState(null);
  const tick = (group, on) =>
    setApplied((current) => (on ? [...current.filter((each) => each !== group), group] : current.filter((each) => each !== group)));
  const ctl = bulk ? { active } : null;
  const { user } = useAuth();
  const lang = i18n.language;
  const [fields, setFields] = useState(() => startingFields(item, calendar, lang));
  const [uploading, setUploading] = useState(0);
  // Whether the form is being filled in from the main photograph.
  const [generating, setGenerating] = useState(false);
  // Whether the category is being chosen by the model just now.
  const [classifying, setClassifying] = useState(false);
  const [saving, setSaving] = useState(false);
  // The rule whose particular dates are being picked, in the sheet that holds
  // a calendar for it — or null.
  // The date whose base price is being set, on a sheet over the form, and
  // what has been typed there so far.
  const [pricing, setPricing] = useState(null);
  // The default price as last typed for the stretch priced by (see
  // unitPriceShown), with the step's price it came to.
  const [unitPrice, setUnitPrice] = useState(null);
  const [error, setError] = useState("");
  // Whether the area was picked by hand. Until it is, it is the town the
  // reader is in — wherever the item's pin is put.
  const regionPicked = useRef(false);
  // Where the reader was found to be, for filling the area in: the area field
  // offers the neighbourhood of it too.
  const [here, setHere] = useState(null);
  // The account's own places, to put the item at one without finding the spot
  // again; and the name being given to the spot on the map, while it is being
  // saved as one of them.
  const [ownLocations, setLocations] = useState([]);
  // And the public account's: the places somebody else's things are at, which
  // is where somebody else's item is put. Everybody's to choose from and to
  // add to.
  const [publicLocations, setPublicLocations] = useState([]);
  // Counted up at each opening, so the location field starts afresh with it.
  const [opening, setOpening] = useState(0);
  // Whether the nearest public place may still be chosen for the item by
  // itself: until one has been, or the spot has been touched by hand.
  const autoPlace = useRef(true);
  // How the account is reached, as it wrote it on its account's sheet: what
  // an item of its own that is booked by asking starts with. Not somebody
  // else's, which is reached some other way.
  // The code a phone number is given until one is chosen — the reader's own
  // country's — and the codes there are to choose from.
  const { country } = useRegion();
  const dialCode = dialCodeOf(country);
  // The language a place found for the item is named in (see addressLanguage).
  const placeLang = addressLanguage(country);
  const [ownContacts, setOwnContacts] = useState([]);
  // Whether the ways the owner is reached have been written by hand. Until
  // they are, they are what the way it is booked starts with (see
  // startingContacts), and change with it.
  const contactsTouched = useRef(false);
  // Whether the currency was picked by hand. Until it is, a new item's is the
  // one paid where the reader is — which may only be known after the form
  // is open, the reader's country being asked once a page (see loadRegion).
  const currencyPicked = useRef(false);
  useEffect(() => {
    if (!isOpen || item) return;
    // Asked here too: the form may be opened from a page with no map on it.
    loadRegion();
    if (currencyPicked.current || !country) return;
    setFields((current) => ({ ...current, currency: defaultCurrency(country) }));
  }, [isOpen, item, country]);
  const fileRef = useRef(null);
  const editing = Boolean(item);
  const names = useMemo(() => weekdayNames(lang), [lang]);
  // The pages a new item goes on, ticked on the sheet: none ticked puts it on
  // the account's default page. Not asked of a page.
  const [spotChoices, setSpotChoices] = useState([]);

  useEffect(() => {
    if (!isOpen) return;
    const initial = startingFields(item, calendar, lang);
    setSpotChoices([]);
    setApplied([]);
    setActive(null);
    setFields(initial);
    currencyPicked.current = false;
    setError("");
    setPricing(null);
    setUploading(0);
    setOpening((count) => count + 1);
    regionPicked.current = Boolean(initial.region);
    setHoursDay(today());
    api
      .getLocations()
      .then((answer) => setLocations(answer.locations ?? []))
      .catch(() => setLocations([]));
    autoPlace.current = !item;
    contactsTouched.current = Boolean(item?.contacts?.length);
    api
      .getLocations({ shared: true })
      .then((answer) => setPublicLocations(answer.locations ?? []))
      .catch(() => setPublicLocations([]));
    api
      .getContacts()
      .then((answer) => {
        const lines = contactLines(answer.contacts ?? []);
        setOwnContacts(lines);
        // Filled in where nothing has been written by hand yet.
        if (contactsTouched.current) return;
        setFields((current) => ({ ...current, contacts: startingContacts(current.mode, current.shared, lines) }));
      })
      .catch(() => setOwnContacts([]));
    // Opened afresh each time; what it was opened with is what it starts from.
    // Keyed on which item it is, not on the item as handed in: the page behind
    // the form asks the server again every half minute and hands in a new copy
    // of the same item, and starting over at each of those would throw away
    // whatever had been typed since the last.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, item?.id]);

  const set = (name, value) => {
    setFields((current) => ({ ...current, [name]: value }));
    setError("");
  };


  // Every photograph is reduced in the browser before it is sent (see
  // utils/image.js), a few at a time, and lands in the order it was picked.
  async function addPhotos(event) {
    const room = IMAGES_MAX - fields.images.length;
    const files = [...event.target.files].slice(0, room);
    // The same file picked again is still a change.
    event.target.value = "";
    if (files.length === 0) return;
    setError("");
    setUploading(files.length);
    const done = new Array(files.length).fill(null);
    let next = 0;
    async function work() {
      while (next < files.length) {
        const index = next++;
        try {
          done[index] = await uploadPhoto(files[index]);
        } catch (uploadError) {
          setError(uploadError.message || t("item.photoFailed"));
        }
        setUploading((count) => count - 1);
      }
    }
    await Promise.all(Array.from({ length: Math.min(UPLOADS_AT_ONCE, files.length) }, work));
    setFields((current) => {
      const known = new Set(current.images.map((image) => image.src));
      const added = done.filter((photo) => photo && !known.has(photo.src) && known.add(photo.src));
      return { ...current, images: [...current.images, ...added].slice(0, IMAGES_MAX) };
    });
  }

  // The form filled in from its photographs, as the phone's is the moment
  // a photo is taken (see server/describe.js): its category, a name and a few
  // lines about it. The main photograph is looked at — the first — and the
  // two after it, however many there are. Asked for by a button, so what it answers is
  // written over whatever those three said before.
  async function generate() {
    const photo = fields.images[0];
    if (!photo || generating) return;
    setError("");
    setGenerating(true);
    try {
      // The main one has to be read; one after it that cannot be is left out.
      const read = await Promise.all(
        fields.images.slice(0, 3).map((each, index) =>
          fetch(each.src)
            .then((response) => {
              if (!response.ok) throw new Error("photo");
              return response.blob();
            })
            .catch((fault) => {
              if (index === 0) throw fault;
              return null;
            }),
        ),
      );
      const listing = await api.describePhoto(read.filter(Boolean), lang.slice(0, 2));
      setFields((current) => ({
        ...current,
        category: listing.category ?? "",
        title: (listing.title || current.title).slice(0, TITLE_MAX),
        what: (listing.what || current.what).slice(0, WHAT_MAX),
        description: (listing.description || current.description).slice(0, DESCRIPTION_MAX),
      }));
    } catch (describeError) {
      setError(t(describeError.code === "DESCRIBE_UNAVAILABLE" ? "item.generateUnavailable" : describeError.code === "DESCRIBE_BUSY" ? "item.generateBusy" : "item.generateFailed"));
    } finally {
      setGenerating(false);
    }
  }

  // The category chosen by the model from what the form says so far — its
  // name, its few words, its description — and its main photo. Only the
  // category changes.
  async function classify() {
    if (classifying) return;
    setError("");
    setClassifying(true);
    try {
      const answer = await api.classifyItem({
        title: fields.title.trim(),
        what: fields.what.trim(),
        description: fields.description.trim(),
        image: fields.images[0]?.thumb ?? fields.images[0]?.src ?? null,
      });
      if (answer.category) set("category", answer.category);
    } catch (classifyError) {
      setError(t(classifyError.code === "DESCRIBE_UNAVAILABLE" ? "item.generateUnavailable" : classifyError.code === "DESCRIBE_BUSY" ? "item.generateBusy" : "item.classifyFailed"));
    } finally {
      setClassifying(false);
    }
  }

  // The places to choose from: the account's own for its own item, the public
  // account's for somebody else's.
  const locations = fields.shared ? publicLocations : ownLocations;
  // Somebody else's new item is put at the public place nearest the reader,
  // by itself, as soon as it is known where the reader is: the likeliest of
  // them, there to be changed. Once only, and not over a spot put by hand.
  const { shared } = fields;
  useEffect(() => {
    if (!isOpen || !shared || !autoPlace.current || !here || publicLocations.length === 0) return;
    autoPlace.current = false;
    // Near enough for choosing between places: degrees, with the ones east
    // and west narrowed to what they are at this latitude.
    const squeeze = Math.cos((here.latitude * Math.PI) / 180);
    const far = (place) => Math.hypot(place.latitude - here.latitude, (place.longitude - here.longitude) * squeeze);
    const nearest = publicLocations.reduce((best, place) => (far(place) < far(best) ? place : best));
    setFields((current) =>
      current.located
        ? current
        : {
            ...current,
            located: true,
            latitude: nearest.latitude,
            longitude: nearest.longitude,
            place: (nearest.address || nearest.name).slice(0, PLACE_MAX),
          },
    );
  }, [isOpen, shared, here, publicLocations]);

  // Until somebody picks an area, the item is offered in the town the reader
  // is in: from where the browser says they are, or failing that from where
  // the map is looking. Where the item's pin is put has no say in it. The
  // answer most people would give, there to be changed; and never written
  // over one somebody has picked.
  useEffect(() => {
    if (!isOpen || !MAPBOX_TOKEN || regionPicked.current) return undefined;
    const controller = new AbortController();
    let cancelled = false;
    (async () => {
      const spot = await whereabouts();
      if (cancelled || !spot) return;
      setHere(spot);
      areaAt(spot.latitude, spot.longitude, placeLang, controller.signal)
        .then((area) => {
          const region = areaOf(area);
          if (region && !cancelled && !regionPicked.current) setFields((current) => ({ ...current, region }));
        })
        .catch(() => {});
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isOpen, placeLang]);

  // The day pressed on the calendar of an item booked by the time, and the week
  // it is in, Sunday first: the seven dates the timetable shows.
  const [hoursDay, setHoursDay] = useState(today);
  const hoursWeek = useMemo(() => {
    const sunday = addDays(hoursDay, -new Date(`${hoursDay}T00:00:00Z`).getUTCDay());
    return daysBetween(sunday, addDays(sunday, 6));
  }, [hoursDay]);

  // A press on a date of an item booked by the date goes against the rule for
  // days: a day the rule has is closed, and opened again; a day the rule leaves
  // out is opened, and left out again.
  function toggleDay(day) {
    const flip = (list) => (list.includes(day) ? list.filter((each) => each !== day) : [...list, day]);
    setFields((current) =>
      openByRule({ openDays: current.mode === "day" ? dayOpenDays(current.dayRules) : current.openDays }, day)
        ? { ...current, closed: flip(current.closed) }
        : { ...current, opened: flip(current.opened) },
    );
  }

  // The rule for days, ticked and unticked. The last day cannot be unticked: an
  // item that can be had on no day of the week is not a rule anybody means.
  function setOpenDays(days) {
    if (days.length === 0) return;
    set("openDays", days);
  }

  // How finely the hours it can be had are said: by the unit it is booked in
  // — an hour at a time where an hour is what is booked, ten minutes where
  // ten minutes is. The timetable's cells and the times in the usual hours'
  // dropdowns are both this, and change with it.
  const hourStep = fields.unit;
  const TIME_OPTIONS = useMemo(() => timeOptions(hourStep), [hourStep]);
  // The hours a price is for are said on the half hour, or by the unit it is
  // booked in where that is finer — every price is for one of those units.
  const priceStep = Math.min(STEP, fields.unit);
  const PRICE_TIME_OPTIONS = useMemo(() => timeOptions(priceStep), [priceStep]);
  // The prices are written a step each, but it is the default price for the
  // stretch priced by that is said first (see unitPriceShown): the step or the
  // stretch changed, every step's price is worked out afresh so what the
  // stretch costs stays as it was.
  const rescaled = (current, next) => {
    const by = (next.unit / current.unit) * (current.priceUnit / next.priceUnit);
    if (next.mode !== "time" || by === 1) return next;
    const scale = (price) => (price === "" || price == null ? price : exactPrice(Number(price) * by));
    return {
      ...next,
      basePrice: scale(next.basePrice),
      datePrices: Object.fromEntries(Object.entries(next.datePrices).map(([day, price]) => [day, scale(price)])),
      slotPrices: next.slotPrices.map((slot) => ({ ...slot, price: scale(slot.price) })),
      extraRates: next.extraRates.map((rate) => ({ ...rate, price: Number(scale(rate.price)) })),
    };
  };
  const setPriceUnit = (priceUnit) => {
    setFields((current) => rescaled(current, { ...current, priceUnit }));
    setError("");
  };
  // The unit changed, the hours already said are brought onto it: each
  // stretch widened to the nearest whole units round it, so none is lost.
  const setUnit = (unit) =>
    setFields((current) => {
      const snap = (range) =>
        range.start && range.end
          ? {
              ...range,
              start: clockOf(Math.floor(minutesOf(range.start) / unit) * unit),
              end: clockOf(Math.ceil(minutesOf(range.end) / unit) * unit),
            }
          : range;
      // The shortest booking stays a whole number of units: the nearest one
      // not shorter than it was.
      const minDuration = Math.max(unit, Math.ceil(current.minDuration / unit) * unit);
      return rescaled(current, { ...current, unit, minDuration, hourRules: current.hourRules.map(snap), hourDates: current.hourDates.map(snap) });
    });
  const hourRules = fields.hourRules;
  const setHourRules = (change) => setFields((current) => ({ ...current, hourRules: change(current.hourRules) }));
  const setHourRule = (id, patch) =>
    setHourRules((list) => list.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)));
  // The same for the usual hours of an item booked by the date.
  const dayRules = fields.dayRules;
  const setDayRules = (change) => setFields((current) => ({ ...current, dayRules: change(current.dayRules) }));
  const setDayRule = (id, patch) =>
    setDayRules((list) => list.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)));

  // What the form comes to, as the item its page would be drawn from: the
  // calendar in here and the preview are both this.
  // A page is a collection of items, each with its own prices: it has none.
  const priced = !fields.spot;
  // Whether it is lent out at all. One that is not — only for sale — is
  // settled by asking: no calendar, no rental price, no request.
  // A spot is asked the same as whether it has opening hours at all: one
  // that has none says no way it is booked, no hours and no calendar.
  const rentable = fields.rentOn;
  const mode = rentable ? fields.mode : "inquiry";
  // Given away — or, a service, done — for nothing: it then has no prices,
  // no currency and no deposit to ask for, and costs 0 where it is booked.
  const giftOn = priced && fields.giftOn;
  const charged = priced && !giftOn;
  // A service is asked about in a service's words (see the i18n keys).
  const service = priced && fields.service;
  const worded = (key) => (service ? `${key}Service` : key);
  const byTime = mode === "time";
  // Booked by asking: no calendar and no request, only how the owner is reached.
  const inquiry = mode === "inquiry";
  const byDay = !byTime && !inquiry;
  // The usual hours it is handed over in, as they are kept: each rule's days
  // (null for all seven) and both ends or neither — and nothing at all where
  // no rule says any hours, and any time will do.
  const keptDayHours =
    byDay && dayRules.some((rule) => rule.start && rule.end)
      ? dayRules.map((rule) => ({
          days: rule.days.length === 7 ? null : rule.days,
          start: rule.start && rule.end ? rule.start : null,
          end: rule.start && rule.end ? rule.end : null,
        }))
      : null;
  // A phone number is kept as its digits, with the code it is dialled with
  // from abroad beside it. A message here is not a way to reach somebody
  // else's.
  const contacts = keptContacts(fields.contacts, dialCode, { noMessage: fields.shared });
  // Reached the way the account is (see `followContacts`): never somebody else's.
  const following = fields.followContacts && !fields.shared;
  // The prices as written, one step's each by the time — and as kept, for
  // the stretch it is priced by: a step's price times the steps in it.
  const stepRates = !priced || !rentable ? [] : giftOn ? [{ price: 0, days: null }] : cleanRates(fields, byTime);
  const stepRate = byTime ? fields.priceUnit / fields.unit : 1;
  const toKept = (price) => Math.round(price * stepRate * 100) / 100;
  // (A first rule with no price — no default — stays without one.)
  const rates = stepRate === 1 ? stepRates : stepRates.map((rate) => (rate.price == null ? rate : { ...rate, price: toKept(rate.price) }));
  // The default price for the whole stretch priced by, worked out from the
  // step's and back. What was typed is kept on show while the step's price is
  // still the one it came to, so a third of a price is not rounded under the
  // pen.
  const typedUnitPrice = unitPrice && unitPrice.base === fields.basePrice;
  const unitPriceShown = typedUnitPrice
    ? unitPrice.text
    : fields.basePrice === "" || Number.isNaN(Number(fields.basePrice))
      ? ""
      : String(roundPrice(toKept(Number(fields.basePrice)), fields.currency));
  const setUnitPriceText = (value) => {
    const text = priceText(value, fields.currency);
    const number = Number(text);
    const base = text === "" || Number.isNaN(number) ? "" : exactPrice(number / stepRate);
    setUnitPrice({ text, base });
    set("basePrice", base);
  };
  // Every hour the item has: the rules, then what was painted for dates.
  const hours = byTime ? [...cleanHourRules(hourRules), ...fields.hourDates] : [];
  // By the date, the days it can be had are the days its usual hours tick.
  const ruledDays = byDay ? dayOpenDays(dayRules) : fields.openDays;
  const openDays = ruledDays.length === 7 ? null : ruledDays;
  // The rule for calling off as it would be kept: at least a day before,
  // where it is so many days before.
  const cancelCount = Math.max(1, Number(fields.cancelCount) || 1);
  const cancel =
    fields.cancelMode !== "before"
      ? { mode: fields.cancelMode }
      : fields.cancelUnit === "hours"
        ? { mode: "hours", hours: Math.min(999, cancelCount) }
        : { mode: "days", days: Math.min(365, cancelCount) };
  // The deposit as it would be kept: a sum where one is asked for and written,
  // or null.
  const depositSum = priceOf(fields.deposit);
  const deposit = charged && rentable && fields.depositOn && depositSum !== null && depositSum > 0 ? roundPrice(depositSum, fields.currency) : null;
  // What it is sold for, kept the same way: a sum where one is written, or
  // null — for sale or not. One for sale has to say it (see `fault`).
  const saleSum = priceOf(fields.salePrice);
  const salePrice = priced && saleSum !== null && saleSum > 0 ? roundPrice(saleSum, fields.currency) : null;
  const saleOn = priced && fields.saleOn && !giftOn;
  // What the calendar's single dates say, where it still goes against the
  // rule: a date closed that the rule has, one opened that it leaves out.
  const closed = fields.closed.filter((day) => openByRule({ openDays }, day));
  const opened = fields.opened.filter((day) => !openByRule({ openDays }, day));
  const draft = {
    id: item?.id ?? "preview",
    title: fields.title.trim() || t("item.titlePlaceholder"),
    quantity: Math.max(1, Math.floor(Number(fields.quantity)) || 1),
    description: fields.description.trim(),
    what: fields.what.trim(),
    links: fields.links.map(homepageOf).filter(Boolean),
    category: fields.category,
    shared: fields.shared,
    spot: fields.spot,
    mode,
    unit: fields.unit,
    minDuration: wholeSteps(fields.minDuration, fields.unit),
    fixedDuration: mode === "time" && fields.fixedDuration,
    priceUnit: inquiry ? fields.inquiryUnit : fields.priceUnit,
    cancel,
    deposit,
    salePrice,
    forSale: saleOn,
    gift: giftOn,
    service,
    rentable,
    contacts,
    followContacts: following,
    rates,
    hours,
    hoursOff: byTime ? fields.hoursOff : [],
    openDays,
    dayHours: keptDayHours,
    // It may be left without one: priced on request.
    price: rates.length === 0 || rates[0].price == null ? null : listPrice(mode, rates),
    currency: fields.currency,
    images: fields.images,
    thumb: fields.images[0]?.thumb ?? null,
    located: fields.located,
    latitude: fields.latitude,
    longitude: fields.longitude,
    place: fields.located ? fields.place.trim() : "",
    region: fields.region,
    moreRegions: fields.moreRegions.filter(Boolean),
    active: true,
    owner: fields.shared ? null : (user?.username ?? ""),
    mine: false,
    createdAt: item?.createdAt ?? null,
  };
  // The same, priced as written: one step's price a step. The timetable of
  // hours is drawn a step a cell, and says what a cell costs.
  const stepDraft = { ...draft, rates: stepRates, priceUnit: fields.unit };
  const draftCalendar = useMemo(
    () => ({
      from: today(),
      until: addDays(today(), CALENDAR_DAYS),
      // What the form decides about single days: which are closed, and which
      // are opened though the rule for days leaves them out. A price a date
      // was once given on the item's page is among the form's own dates now.
      days: [
        ...closed.map((day) => ({ day, available: false, price: null })),
        ...opened.map((day) => ({ day, available: true, price: null })),
      ],
      taken: calendar?.taken ?? [],
    }),
    // The two lists are made afresh each time; what they hold is what counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [calendar, closed.join(), opened.join()],
  );

  // The booking page this draft comes to, opened beside the form as the page it
  // will be (see pages/PreviewPage). Pressed again after a change, the same tab
  // comes forward holding the newer draft.
  function preview() {
    if (!writePreview({ item: draft, calendar: draftCalendar }) || !openPreview()) {
      showToast(t("item.previewBlocked"), 3000);
    }
  }

  // What is wrong with the first part, and with the whole of it.
  function itemFault() {
    if (!fields.title.trim()) return t("item.titleRequired");
    if (!fields.region) return t("item.regionRequired");
    return "";
  }

  function fault() {
    // Of several, only the parts ticked are held to account.
    const on = (group) => !bulk || applied.includes(group);
    if (bulk) {
      if (on("region") && !fields.region) return t("item.regionRequired");
    } else {
      const first = itemFault();
      if (first) return first;
    }
    // It need be offered neither way — not for temporary use, not for sale:
    // it is then only written down, and says no way to reach anybody.
    if (on("terms") && byTime && hourRules.some((rule) => !timed(rule) || rule.start >= rule.end)) return t("item.ruleTimesWrong");
    if (on("terms") && byDay && dayRules.some((rule) => (rule.start || rule.end) && !(rule.start && rule.end && rule.start < rule.end))) {
      return t("item.dayHoursWrong");
    }
    if (on("terms") && byTime && hours.length === 0) return t("item.hoursRequired");
    // Booked by asking, the first way to reach the owner has to be written.
    if (on("contacts") && inquiry && (rentable || saleOn || giftOn) && !following && contacts.length === 0) return t("item.contactRequired");
    // A deposit asked for has to say how much.
    if (on("terms") && charged && rentable && fields.depositOn && deposit === null) return t("item.depositRequired");
    // And one for sale, for how much.
    if (on("terms") && saleOn && salePrice === null) return t("item.saleRequired");
    return "";
  }

  async function save(event) {
    event.preventDefault();
    if (saving || uploading > 0) return;
    const problem = fault();
    if (problem) return setError(problem);
    setSaving(true);
    setError("");
    const body = {
      // The language the form's words are in: where the item says itself in
      // several, what is written here is this language's (see api.js).
      lang: api.itemLanguage(),
      title: fields.title.trim(),
      quantity: Math.max(1, Math.floor(Number(fields.quantity)) || 1),
      description: fields.description.trim(),
      what: fields.what.trim(),
      links: fields.links.map((link) => link.trim()).filter(Boolean),
      ...(!editing && !fields.spot && { spotIds: spotChoices }),
      category: fields.category,
      shared: fields.shared,
      // Said when it is made, and what it is from then on.
      ...(!editing && { spot: fields.spot }),
      mode,
      unit: fields.unit,
      minDuration: wholeSteps(fields.minDuration, fields.unit),
      fixedDuration: mode === "time" && fields.fixedDuration,
      priceUnit: inquiry ? fields.inquiryUnit : fields.priceUnit,
      cancel,
      deposit,
      salePrice,
      forSale: saleOn,
      gift: giftOn,
      service,
      rentable,
      contacts,
      followContacts: following,
      rates,
      hours,
      hoursOff: byTime ? fields.hoursOff : [],
      openDays,
      dayHours: keptDayHours,
      currency: fields.currency,
      images: fields.images,
      latitude: fields.located ? fields.latitude : null,
      longitude: fields.located ? fields.longitude : null,
      place: fields.located ? fields.place.trim() : "",
      region: fields.region,
      moreRegions: fields.moreRegions.filter(Boolean),
      // Saving the form does not publish anything: a new one is added
      // unpublished, and is published — and unpublished again, whenever — on
      // its own page (see ItemView). One that exists stays as it was.
      active: editing ? Boolean(item.active) : false,
      closed,
      opened,
    };
    const said = (requestError) =>
      requestError.code === "REGION_REQUIRED"
        ? t("item.regionRequired")
        : requestError.code === "OFFER_REQUIRED"
          ? t("item.offerRequired")
          : requestError.code === "HOURS_REQUIRED"
            ? t("item.hoursRequired")
            : requestError.code === "CONTACT_REQUIRED"
              ? t("item.contactRequired")
              : requestError.message;
    // Several at once: the parts ticked, written over each one after another.
    // Where one cannot be, the rest are left, and the form says how far it got.
    if (bulk) {
      const patch = Object.fromEntries(applied.flatMap((group) => BULK_KEYS[group]).map((key) => [key, body[key]]));
      let done = 0;
      try {
        for (const id of bulk) {
          await api.updateItem(id, patch);
          done += 1;
        }
        onSaved?.(done);
      } catch (requestError) {
        setError(t("mine.editFailed", { done, count: bulk.length, error: said(requestError) }));
      } finally {
        setSaving(false);
      }
      return;
    }
    try {
      const data = editing ? await api.updateItem(item.id, body) : await api.createItem(body);
      // A price a date was given on the item's page, from when that could be
      // done there, is kept with the item's own rules now (see
      // startingPricing): the calendar's copy is let go of, so the two cannot
      // come to say different things. Not a date the form has just closed.
      const stale = byTime
        ? []
        : (calendar?.days ?? []).filter((day) => day.available && day.price != null && !closed.includes(day.day)).map((day) => day.day);
      if (editing && stale.length > 0) await api.setDays(item.id, { days: stale, available: true, price: null });
      onSaved?.(data.item, data.spot);
    } catch (requestError) {
      setError(said(requestError));
    } finally {
      setSaving(false);
    }
  }

  const busy = saving || uploading > 0;

  // The arrow by the cross: the item is asked of the server again, and the
  // form starts over from what it says — what a phone changed of it while
  // the form was open, its photographs above all. What was typed here and
  // not saved is gone with it.
  const [refreshing, setRefreshing] = useState(false);
  async function refresh() {
    if (!item || busy || refreshing) return;
    setRefreshing(true);
    try {
      const data = await api.getItem(item.id);
      const fresh = startingFields(data.item, data.calendar, lang);
      setFields(fresh);
      setError("");
      setPricing(null);
      currencyPicked.current = false;
      regionPicked.current = Boolean(fresh.region);
      contactsTouched.current = Boolean(data.item?.contacts?.length);
    } catch (error) {
      showToast(error.message, 3000);
    } finally {
      setRefreshing(false);
    }
  }
  const withIcon = (slug, name) => (
    <span className={styles.category}>
      <CategoryIcon category={slug} />
      {name}
    </span>
  );
  const categories = [
    // Each row leads with the category's own mark — the one its pin will wear
    // on the map — so the list is recognised as well as read.
    { value: "", label: withIcon("", t("item.categoryNone")), text: t("item.categoryNone") },
    // `text` is what the dropdown's search reads: the name, and the slug too so
    // the English word finds a row whatever language the names are in.
    // A grown-up category only for an account old enough for it — or where
    // the item is in one already, so that editing it does not empty the box.
    ...categoriesFor(Boolean(user?.adult) || isAdultCategory(fields.category)).map((slug) => ({
      value: slug,
      label: withIcon(slug, t(`category.${slug}`)),
      text: `${t(`category.${slug}`)} ${slug}`,
    })),
  ];

  // The dates it can be had: the rule for days, and the calendar that rule
  // comes to. Stood in the left column of the second sheet, under the price,
  // however the item is booked by the calendar.
  const datesField = (
              <div className="field">
                <span className="field-label">
                  {t("item.availability")}
                  {!byTime && closed.length > 0 && (
                    <span className="field-count">{t("item.closedCount", { count: closed.length })}</span>
                  )}
                </span>
                {/* The rule for days: the days of the week it can be had. The
                    calendar under it is what the rule comes to, date by date. */}
                {/* By the date the days are the usual hours' (see above). */}
                {byTime && (
                  <div className={styles.dayRule}>
                    <span className={styles.everyDay}>{t("item.openDays")}</span>
                    <Weekdays value={fields.openDays} onChange={setOpenDays} names={names} label={t("item.openDays")} />
                  </div>
                )}
                {/* By the date, a press closes a day or opens it again. By the
                    time, a day can be had once it has hours, so a press picks
                    the day whose week the timetable below is showing. */}
                <Calendar
                  item={draft}
                  calendar={draftCalendar}
                  // By the time the calendar is only read: which week the
                  // timetable shows is turned to beside the timetable itself.
                  onToggle={byTime ? undefined : toggleDay}
                  // The pencil beside a date's price asks what its own base price is.
                  // By the time the calendar says each date's price for the
                  // stretch it is priced by, and the pencil asks it in the
                  // same: brought back onto one step as it is kept.
                  onOpen={
                    charged
                      ? (day) =>
                          setPricing({
                            day,
                            kept: stepRate !== 1,
                            price: fields.datePrices[day] ? String(roundPrice(toKept(Number(fields.datePrices[day])), fields.currency)) : "",
                          })
                      : undefined
                  }
                />
                <span className={styles.hint}>{t(byTime ? "item.availabilityHintTime" : "item.availabilityHint")}</span>
              </div>
  );

  // The base price: what it is for, and — in the field at the right — what
  // that costs. By the date it is a day, and stands with the currency, under
  // how it is booked; by the time it is one step of the clock it is booked
  // in, and stands under that step. A date's own base price is set on the
  // calendar of dates, and a price for some hours beside those hours.
  const basePriceRow = (
                <ul className={`${styles.rules} ${styles.plain}`}>
                  <li className={styles.rule}>
                    <div className={styles.ruleWhen}>
                      <span className={styles.everyDay}>{t(byTime ? "item.basePricingStep" : "item.basePricing")}</span>
                      {!byTime && !inquiry && <span className={styles.everyDay}>{t("item.aDay")}</span>}
                    </div>
                    <PriceInput
                      currency={fields.currency}
                      className={styles.rulePrice}
                      value={shownPrice(fields.basePrice, fields.currency)}
                      // By the time it is only worked out from the default
                      // price for the stretch priced by, in the left column.
                      readOnly={byTime}
                      tabIndex={byTime ? -1 : undefined}
                      onChange={(event) => {
                        set("basePrice", priceText(event.target.value, fields.currency));
                        setError("");
                      }}
                      inputMode="decimal"
                      placeholder={t("item.price")}
                      aria-label={t(byTime ? "item.basePricingStep" : "item.basePricing")}
                      maxLength={12}
                    />
                    {/* How it is worked out: the default price for the
                        stretch priced by, cut into steps. */}
                    {byTime && (
                      <span className={styles.formula}>
                        {t("item.stepFormula", {
                          price: unitPriceShown === "" ? t("item.basePricing") : formatPrice(unitPriceShown, fields.currency, lang),
                          // Both in minutes, so the figures are the sum: × 20 分钟 ÷ 60 分钟.
                          unit: t("item.unitMinutes", { count: fields.unit }),
                          per: t("item.unitMinutes", { count: fields.priceUnit }),
                        })}
                      </span>
                    )}
                  </li>
                </ul>
  );

  // The four blocks of the form. What the item is, in two: its photographs,
  // its name and its category —
  const whatLeft = (
            <div className={styles.column}>
              {/* First, whether this is one item or a spot of them. A spot
                  is asked everything an item is; it is only kept apart,
                  with the items on it. */}
              {!editing && (
                <PublishAsField
                  value={fields.spot ? "spot" : "item"}
                  onChange={(as) =>
                    setFields((current) => ({
                      ...current,
                      spot: as === "spot",
                    }))
                  }
                  disabled={busy}
                  hintClassName={styles.hint}
                />
              )}
              {/* Whether it is a thing or a service, over the pages it goes
                  on: the words the rest of the form asks with follow it. */}
              {!fields.spot && (
                <Part ctl={ctl} group="kind">
                <div className="field">
                  {/* The label, and the pair on the same line after it: two
                      buttons side by side with no gap, as the item and spot
                      pair above is — each its mark and then its name. */}
                  <div className="field-inline">
                    <span className="field-label">{t("item.kind")}</span>
                    <span className="button-pair" role="group" aria-label={t("item.kind")}>
                      <button type="button" className="pair-button" aria-pressed={!fields.service} onClick={() => set("service", false)} disabled={busy}>
                        {/* A box: a thing. */}
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M21 8 12 3 3 8v8l9 5 9-5z" />
                          <path d="m3 8 9 5 9-5" />
                          <path d="M12 13v8" />
                        </svg>
                        {t("item.kindOf.thing")}
                      </button>
                      <button type="button" className="pair-button" aria-pressed={fields.service} onClick={() => set("service", true)} disabled={busy}>
                        {/* A hand held out: help given, a service. */}
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M11 12h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 14" />
                          <path d="m7 18 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9" />
                          <path d="m2 13 6 6" />
                        </svg>
                        {t("item.kindOf.service")}
                      </button>
                    </span>
                  </div>
                </div>
                </Part>
              )}
              {/* And for an item, which pages it goes on. */}
              {!editing && !fields.spot && (
                <SpotField value={spotChoices} onChange={setSpotChoices} disabled={busy} hintClassName={styles.hint} />
              )}
              {/* Then the photographs: they are what is taken before anything
                  is written. */}
              {!bulk && (<>
              <div className="field">
                <span className="field-label">
                  {t("item.photos")}
                  <span className="field-count">
                    {fields.images.length}/{IMAGES_MAX}
                  </span>
                </span>
                <div className={styles.photos}>
                  {fields.images.map((image, index) => (
                    <span key={image.src} className={index === 0 ? `${styles.photo} ${styles.photoMain}` : styles.photo}>
                      {/* Pressing a photograph makes it the main one: the
                          first in the row, and the one a pin on the map wears. */}
                      <button
                        type="button"
                        className={styles.photoPick}
                        onClick={() =>
                          set("images", [image, ...fields.images.filter((each) => each.src !== image.src)])
                        }
                        disabled={index === 0}
                        aria-label={t("item.photoMakeMain")}
                        title={index === 0 ? t("item.photoMain") : t("item.photoMakeMain")}
                      >
                        <img src={image.thumb} alt="" loading="lazy" />
                      </button>
                      {index === 0 && <span className={styles.photoBadge}>{t("item.photoMain")}</span>}
                      <button
                        type="button"
                        className={styles.photoRemove}
                        onClick={() => set("images", fields.images.filter((each) => each.src !== image.src))}
                        aria-label={t("item.photoRemove")}
                        title={t("item.photoRemove")}
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M6 6l12 12M18 6 6 18" />
                        </svg>
                      </button>
                    </span>
                  ))}
                  {Array.from({ length: uploading }, (_, index) => (
                    // Placeholders for what is still going up; they have no identity.
                    // eslint-disable-next-line react/no-array-index-key
                    <span key={`up-${index}`} className={`${styles.photo} ${styles.photoWaiting}`} aria-hidden="true" />
                  ))}
                  {fields.images.length + uploading < IMAGES_MAX && (
                    <button
                      type="button"
                      className={styles.photoAdd}
                      onClick={() => fileRef.current?.click()}
                      aria-label={t("item.photoAdd")}
                      title={t("item.photoAdd")}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M12 5v14M5 12h14" />
                      </svg>
                    </button>
                  )}
                </div>
                <span className={styles.hint}>{t("item.photosHint")}</span>
                <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={addPhotos} />
              </div>

              {/* Under the photographs, a field of its own: the rest of what
                  the thing is — its category, its name and what is said about
                  it — made out
                  from the main one, with a line saying so. */}
              <div className={`field ${styles.aiStart}`}>
                <button
                  type="button"
                  className={`small-button ${styles.start}`}
                  onClick={generate}
                  disabled={fields.images.length === 0 || uploading > 0 || generating}
                >
                  {/* A brain before the word: the photograph is made out. */}
                  <svg className={styles.brain} viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" />
                    <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" />
                    <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" />
                    <path d="M17.599 6.5a3 3 0 0 0 .399-1.375" />
                    <path d="M6.003 5.125A3 3 0 0 0 6.401 6.5" />
                    <path d="M3.477 10.896a4 4 0 0 1 .585-.396" />
                    <path d="M19.938 10.5a4 4 0 0 1 .585.396" />
                    <path d="M6 18a4 4 0 0 1-1.967-.516" />
                    <path d="M19.967 17.484A4 4 0 0 1 18 18" />
                  </svg>
                  {t(generating ? "item.generating" : "item.generate")}
                </button>
                <span className={styles.hint}>{t("item.generateHint")}</span>
              </div>
              </>)}

              {/* What the brain fills in — the name, what it is, the category
                  and the description — in a dashed frame the line from its button
                  runs to. What it leaves alone comes after the frame. */}
              <div className={bulk ? styles.column : styles.aiFrame}>
                {!bulk && (<>
                <label className="field">
                  <span className="field-label">{t("item.title")}</span>
                  <input
                    className="text-input"
                    value={fields.title}
                    onChange={(event) => set("title", event.target.value)}
                    maxLength={TITLE_MAX}
                  />
                </label>

                {/* Under its name, a few words for what it is — "Film camera",
                    "Hair salon" — kept apart from the name. */}
                <label className="field">
                  <span className="field-label">
                    {t("item.what")}
                    <span className="field-count">
                      {fields.what.length}/{WHAT_MAX}
                    </span>
                  </span>
                  <input className="text-input" value={fields.what} onChange={(event) => set("what", event.target.value)} maxLength={WHAT_MAX} />
                  <span className={styles.hint}>{t("item.whatHint")}</span>
                </label>
                </>)}

                {/* Under them, its category — and beside it the button that
                    has it chosen from what is written above and the main
                    photo, as Recognize does from the photo alone. */}
                <Part ctl={ctl} group="category">
                <div className="field">
                  <span className="field-label">{t("item.category")}</span>
                  <div className={styles.categoryRow}>
                    <Select
                      sans
                      className={styles.categorySelect}
                      label={t("item.category")}
                      value={fields.category}
                      onChange={(value) => set("category", value)}
                      options={categories}
                      searchPlaceholder={t("item.categorySearch")}
                      emptyLabel={t("item.categoryNoMatch")}
                    />
                    {/* The brain, as liveboard's Generate button draws it. */}
                    {!bulk && <ActionButton
                      tooltip={t("item.classify")}
                      tooltipRight
                      onClick={classify}
                      disabled={classifying || uploading > 0 || (!fields.title.trim() && !fields.what.trim() && !fields.description.trim() && fields.images.length === 0)}
                      aria-busy={classifying}
                    >
                      <svg viewBox="0 0 24 24">
                        <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" />
                        <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" />
                        <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" />
                        <path d="M17.599 6.5a3 3 0 0 0 .399-1.375" />
                        <path d="M6.003 5.125A3 3 0 0 0 6.401 6.5" />
                        <path d="M3.477 10.896a4 4 0 0 1 .585-.396" />
                        <path d="M19.938 10.5a4 4 0 0 1 .585.396" />
                        <path d="M6 18a4 4 0 0 1-1.967-.516" />
                        <path d="M19.967 17.484A4 4 0 0 1 18 18" />
                      </svg>
                    </ActionButton>}
                  </div>
                  {/* An item is in one category; a page may hold items of
                      several, and so may be left in none. */}
                  {fields.spot && <span className={styles.hint}>{t("item.categorySpotHint")}</span>}
                  {/* A new listing's category may later be tidied by the site. */}
                  {!editing && <span className={styles.hint}>{t("item.categoryTidyHint")}</span>}
                </div>
                </Part>

                {!bulk && <label className="field">
                  <span className="field-label">
                    {t("item.description")}
                    <span className="field-count">
                      {fields.description.length}/{DESCRIPTION_MAX}
                    </span>
                  </span>
                  <TextArea
                    className="text-area"
                    value={fields.description}
                    onChange={(event) => set("description", event.target.value)}
                    placeholder={t("item.descriptionPlaceholder")}
                    maxLength={DESCRIPTION_MAX}
                    rows={5}
                    minHeight={110}
                  />
                </label>}
              </div>

            </div>
  );

  // — and its links, its area and where it is.
  const whatRight = (
            <div className={styles.column}>
              {/* Its own pages somewhere else, where it has any: shown on
                  its page over how its owner is reached. One line each, more
                  added with the button under them. */}
              {!bulk && <div className="field">
                <span className="field-label">{t("item.links")}</span>
                {fields.links.map((link, index) => (
                  <div key={index} className={styles.linkRow}>
                    <input
                      className="text-input"
                      type="url"
                      inputMode="url"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={link}
                      onChange={(event) => set("links", fields.links.map((each, at) => (at === index ? event.target.value : each)))}
                      placeholder="https://"
                      maxLength={HOMEPAGE_MAX}
                      aria-label={`${t("item.links")} ${index + 1}`}
                    />
                    {/* Up and down, to put the links in the order they are
                        shown in; only where there is more than one. */}
                    {fields.links.length > 1 && (
                      <>
                        <button
                          type="button"
                          className={styles.linkRemove}
                          onClick={() => set("links", moved(fields.links, index, -1))}
                          disabled={index === 0}
                          aria-label={t("item.linkUp")}
                          title={t("item.linkUp")}
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="m6 15 6-6 6 6" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className={styles.linkRemove}
                          onClick={() => set("links", moved(fields.links, index, 1))}
                          disabled={index === fields.links.length - 1}
                          aria-label={t("item.linkDown")}
                          title={t("item.linkDown")}
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="m6 9 6 6 6-6" />
                          </svg>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className={styles.linkRemove}
                      onClick={() => set("links", fields.links.length > 1 ? fields.links.filter((_, at) => at !== index) : [""])}
                      aria-label={t("item.linkRemove")}
                      title={t("item.linkRemove")}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M6 6l12 12M18 6 6 18" />
                      </svg>
                    </button>
                  </div>
                ))}
                {fields.links.length < LINKS_MAX && (
                  <button type="button" className={`small-button ${styles.start}`} onClick={() => set("links", [...fields.links, ""])}>
                    {t("item.linkAdd")}
                  </button>
                )}
              </div>}

              {/* The area it is offered in, which every item has to say: it is
                  what lists it for the people looking there, pin or no pin.
                  Filled in with the town the item is in; changing it, or
                  starting to, makes it the reader's own choice. */}
              <Part ctl={ctl} group="region">
              <div className="field">
                <span className="field-label">{t(worded("item.region"))}</span>
                <AreaField
                  value={fields.region}
                  near={here}
                  taken={fields.moreRegions}
                  onChange={(region) => {
                    regionPicked.current = true;
                    set("region", region);
                  }}
                />
                {/* More areas, for something that stands between two: each
                    picked the same way, and taken off again at its right. */}
                {fields.moreRegions.map((region, index) => (
                  <div key={index} className={styles.moreArea}>
                    <AreaField
                      value={region}
                      near={here}
                      taken={[fields.region, ...fields.moreRegions.filter((_, at) => at !== index)]}
                      onChange={(picked) =>
                        setFields((current) => ({
                          ...current,
                          moreRegions: current.moreRegions.map((each, at) => (at === index ? picked : each)),
                        }))
                      }
                    />
                    <button
                      type="button"
                      className="small-button"
                      onClick={() =>
                        setFields((current) => ({ ...current, moreRegions: current.moreRegions.filter((_, at) => at !== index) }))
                      }
                    >
                      {t("item.regionRemove")}
                    </button>
                  </div>
                ))}
                {fields.moreRegions.length < MORE_REGIONS_MAX && (
                  <button
                    type="button"
                    className={`small-button ${styles.start}`}
                    // One at a time: the last one added is picked first.
                    disabled={!fields.region || fields.moreRegions.some((region) => !region)}
                    onClick={() => setFields((current) => ({ ...current, moreRegions: [...current.moreRegions, null] }))}
                  >
                    {t("item.regionAdd")}
                  </button>
                )}
                <span className={styles.hint}>{t("item.regionHint")}</span>
              </div>
              </Part>

              {/* Where it is: a pin on a map, or one of the places — the
                  account's own for its own item; for somebody else's, the
                  public ones. */}
              <Part ctl={ctl} group="location">
              <LocationField
                key={opening}
                value={fields}
                onChange={(patch) => {
                  setFields((current) => ({ ...current, ...patch }));
                  setError("");
                }}
                locations={locations}
                shared={fields.shared}
                region={fields.region}
                onTouched={() => {
                  autoPlace.current = false;
                }}
                onSaved={(location) =>
                  (fields.shared ? setPublicLocations : setLocations)((current) => [
                    ...current.filter((each) => each.id !== location.id),
                    location,
                  ])
                }
                onError={setError}
              />
              </Part>
            </div>
  );

  // What it costs and when, in two: whether it is lent out, how it is booked,
  // its prices and its dates —
  const termsLeft = (
            <div className={styles.column}>
              <Part ctl={ctl} group="terms">
              {/* First of all, whether it is lent out — for temporary use — at
                  all: only then is there a way to book it, a price for it
                  and days it can be had, which is everything from here on. */}
              {(
              <div className="field">
                <span className="field-label">{t(fields.spot ? "item.hasHours" : worded("item.rent"))}</span>
                <div className={styles.modeRow}>
                  <Select
                    className={styles.currency}
                    label={t(fields.spot ? "item.hasHours" : worded("item.rent"))}
                    value={fields.rentOn ? "yes" : "no"}
                    onChange={(value) => {
                      const on = value === "yes";
                      // How the owner is reached starts over with the way it
                      // is booked — by asking, where it is only for sale —
                      // until it is written by hand.
                      setFields((current) => ({
                        ...current,
                        rentOn: on,
                        contacts: contactsTouched.current ? current.contacts : startingContacts(on ? current.mode : "inquiry", current.shared, ownContacts),
                      }));
                      setError("");
                    }}
                    options={["no", "yes"].map((each) => ({ value: each, label: t(`item.rentOn.${each}`) }))}
                  />
                </div>
                {fields.spot && <span className={styles.hint}>{t("item.hasHoursHint")}</span>}
              </div>
              )}

              {rentable && (
              <div className="field">
                <span className="field-label">{t("item.bookingType")}</span>
                {/* The ways it can be booked: by the date, priced by the
                    day; by the date and the time, priced by the hour; or by
                    asking its owner, who says how they are reached. The
                    rules under it are read as whichever is chosen. */}
                <div className="tabs" role="group">
                  {MODES.map((each) => (
                    <button
                      key={each}
                      type="button"
                      className={mode === each ? "tab active" : "tab"}
                      aria-pressed={mode === each}
                      // Somebody else's can only be booked by asking.
                      disabled={fields.shared && each !== "inquiry"}
                      // The usual hours are never none: turned to booking
                      // by the time without any, it starts with nine in the
                      // morning to nine at night, every day, there to be
                      // changed.
                      onClick={() =>
                        setFields((current) => ({
                          ...current,
                          mode: each,
                          // How the owner is reached starts over with the way
                          // it is booked, until it is written by hand.
                          contacts: contactsTouched.current ? current.contacts : startingContacts(each, current.shared, ownContacts),
                          hourRules:
                            each === "time" && current.hourRules.length === 0
                              ? [newRule({ days: EVERY_DAY, start: "09:00", end: "21:00" })]
                              : current.hourRules,
                        }))
                      }
                    >
                      {t(`item.mode.${each}`)}
                    </button>
                  ))}
                </div>
                {/* What each of the three is, all said whichever is picked,
                    each under its name — as the item and spot pair says its
                    two. Somebody else's has the one way, and says why. */}
                {fields.shared ? (
                  <span className={styles.hint}>{t("item.modeHintShared")}</span>
                ) : (
                  <div className="field-hints">
                    {MODES.map((each) => (
                      <span key={each} className={styles.hint}>
                        <strong>{t(`item.mode.${each}`)}</strong>{t("publish.colon")}{t(`item.modeHint.${each}`)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              )}

              {charged && rentable && (
              <div className="field">
                <span className="field-label">{t("item.pricing")}</span>
                <div className={styles.modeRow}>
                  <span className={styles.everyDay}>{t("item.currency")}</span>
                  <Select
                    className={styles.currency}
                    label={t("item.currency")}
                    value={fields.currency}
                    onChange={(value) => {
                      currencyPicked.current = true;
                      set("currency", value);
                    }}
                    options={CURRENCIES.map((code) => ({ value: code, label: code }))}
                  />
                </div>

                {/* Booked by asking, what the price is for, on a line of its
                    own — which here may be a whole day too. By the time it
                    is one step of the clock it is booked in, and not asked. */}
                {inquiry && (
                  <div className={styles.modeRow}>
                    <span className={styles.everyDay}>{t("item.priceUnit")}</span>
                    <Select
                      className={styles.currency}
                      label={t("item.priceUnit")}
                      value={fields.inquiryUnit}
                      onChange={(value) => set("inquiryUnit", value)}
                      options={INQUIRY_UNITS.map((each) => ({ value: each, label: unitName(each, t) }))}
                    />
                  </div>
                )}
                {/* By the time, the stretch of the clock the prices are for
                    (an hour, say, booked by the quarter) and the default price
                    for it; what one step of it comes to is beside the step. */}
                {byTime && (
                  <>
                    <div className={styles.modeRow}>
                      <span className={styles.everyDay}>{t("item.priceUnit")}</span>
                      <Select
                        className={styles.currency}
                        label={t("item.priceUnit")}
                        value={fields.priceUnit}
                        onChange={setPriceUnit}
                        options={UNITS.map((each) => ({ value: each, label: unitName(each, t) }))}
                      />
                    </div>
                    <div className={styles.modeRow}>
                      <span className={styles.everyDay}>{t("item.basePricing")}</span>
                      <PriceInput
                        currency={fields.currency}
                        className={styles.rulePrice}
                        value={unitPriceShown}
                        onChange={(event) => setUnitPriceText(event.target.value)}
                        inputMode="decimal"
                        placeholder={t("item.price")}
                        aria-label={t("item.basePricing")}
                        maxLength={12}
                      />
                    </div>
                  </>
                )}
                {!byTime && basePriceRow}
                {/* Rules from when prices were written freely, which are none
                    of the three layers: still in force, and said to be. */}
                {fields.extraRates.length > 0 && (
                  <span className={styles.hint}>
                    {t("item.extraRates", { count: fields.extraRates.length })}{" "}
                    <button type="button" className={styles.clear} onClick={() => set("extraRates", [])}>
                      {t("item.extraRatesClear")}
                    </button>
                  </span>
                )}
                {!byTime && <span className={styles.hint}>{t(`item.pricingHint.${mode}`)}</span>}
                {/* Whether a deposit is asked for on top of the price, and
                    then how much: handed over with the item and given back
                    with it, which the two sides settle themselves. */}
                <div className={styles.modeRow}>
                  <span className={styles.everyDay}>{t("item.deposit")}</span>
                  <Select
                    className={styles.currency}
                    label={t("item.deposit")}
                    value={fields.depositOn ? "yes" : "no"}
                    onChange={(value) => {
                      set("depositOn", value === "yes");
                      setError("");
                    }}
                    options={["no", "yes"].map((each) => ({ value: each, label: t(`item.depositOn.${each}`) }))}
                  />
                </div>
                {fields.depositOn && (
                  <div className={styles.modeRow}>
                    <span className={styles.everyDay}>{t("item.depositAmount")}</span>
                    <PriceInput
                      currency={fields.currency}
                      className={styles.rulePrice}
                      value={shownPrice(fields.deposit, fields.currency)}
                      onChange={(event) => {
                        set("deposit", priceText(event.target.value, fields.currency));
                        setError("");
                      }}
                      inputMode="decimal"
                      placeholder={t("item.price")}
                      aria-label={t("item.depositAmount")}
                      maxLength={12}
                    />
                  </div>
                )}
              </div>
              )}
              {/* By the date, the hours of the day it is handed over in — when
                  it can be picked up and brought back: under what it costs.
                  Left at --:--, any time will do. */}
              {/* The usual hours: these days of the week, handed over between
                  these times — as many rules as are added. A day no rule
                  ticks cannot be had; a rule left at --:-- is the whole day. */}
              {byDay && (
                <div className="field">
                  <span className="field-label">{t("item.usualHours")}</span>
                  <ul className={styles.rules}>
                    {dayRules.map((rule) => (
                      <li key={rule.id} className={styles.rule}>
                        <div className={styles.ruleWhen}>
                          <Weekdays
                            value={rule.days}
                            // The last day cannot be unticked: a rule for no
                            // day of the week is not a rule.
                            onChange={(days) => days.length > 0 && setDayRule(rule.id, { days })}
                            names={names}
                            label={t("item.ruleDays")}
                          />
                          <span className={styles.ruleTimes}>
                            {["start", "end"].map((edge) => (
                              <Select
                                key={edge}
                                className={styles.ruleTime}
                                label={t(`item.ruleTime.${edge}`)}
                                value={rule[edge]}
                                onChange={(value) => {
                                  setDayRule(rule.id, { [edge]: value });
                                  setError("");
                                }}
                                options={DAY_TIME_OPTIONS}
                              />
                            ))}
                          </span>
                        </div>
                        <button
                          type="button"
                          className={styles.ruleRemove}
                          onClick={() => setDayRules((list) => list.filter((each) => each.id !== rule.id))}
                          // The last of them cannot be taken off.
                          disabled={dayRules.length <= 1}
                          aria-label={t("item.ruleRemove")}
                          title={t("item.ruleRemove")}
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M6 6l12 12M18 6 6 18" />
                          </svg>
                        </button>
                      </li>
                    ))}
                  </ul>
                  {dayRules.length < HOUR_RULES_MAX && (
                    <button
                      type="button"
                      className={`small-button ${styles.start}`}
                      onClick={() => setDayRules((list) => [...list, newRule({ days: EVERY_DAY, start: "09:00", end: "18:00" })])}
                    >
                      {t("item.hourRuleAdd")}
                    </button>
                  )}
                  <span className={styles.hint}>{t("item.dayRulesHint")}</span>
                </div>
              )}

              {/* By the time, the piece of the clock it is booked in, the
                  shortest booking and what one step costs: here at the left,
                  under the price, so the column beside is the hours' alone. */}
              {byTime && (
                <div className="field">
                  <span className="field-label">
                    {t("item.hours")}
                  </span>
                  {/* First the piece of the clock it is asked for in: the
                      shortest stretch somebody can book, and the step a longer
                      one grows by — and the step the hours under it are said
                      in (see hourStep). */}
                  <div className={styles.dayRule}>
                    <span className={styles.everyDay}>{t("item.unit")}</span>
                    <div className="tabs" role="group" aria-label={t("item.unit")}>
                      {UNITS.map((each) => (
                        <button
                          key={each}
                          type="button"
                          className={fields.unit === each ? "tab active" : "tab"}
                          aria-pressed={fields.unit === each}
                          onClick={() => setUnit(each)}
                        >
                          {unitName(each, t)}
                        </button>
                      ))}
                    </div>
                  </div>
                  <span className={styles.hint}>{t("item.unitHint")}</span>
                  {/* The shortest stretch one booking may be, in minutes:
                      turned a step at a time, and brought onto whole steps
                      once the field is left. */}
                  <div className={styles.dayRule}>
                    <span className={styles.everyDay}>{t(fields.fixedDuration ? "item.fixedDuration" : "item.minDuration")}</span>
                    <MinutesInput
                      value={fields.minDuration}
                      step={fields.unit}
                      max={Math.floor(1440 / fields.unit) * fields.unit}
                      onChange={(value) => set("minDuration", value)}
                      onDone={(value) => set("minDuration", wholeSteps(value, fields.unit))}
                      label={t(fields.fixedDuration ? "item.fixedDuration" : "item.minDuration")}
                      suffix={t("item.unitMinutes", { count: "" }).trim()}
                    />
                    {/* Whether a booking is one length and no other: ticked,
                        the shortest stretch before it is the only one. */}
                    <Checkbox className={styles.everyDay} checked={fields.fixedDuration} onChange={(on) => set("fixedDuration", on)}>
                      {t("item.fixedDurationCheck")}
                    </Checkbox>
                  </div>
                  <span className={styles.hint}>{t(fields.fixedDuration ? "item.fixedDurationHint" : "item.minDurationHint")}</span>
                  {/* Under the step, what one step costs: worked out from the
                      default price above. */}
                  {charged && (
                    <>
                      {basePriceRow}
                      <span className={styles.hint}>{t("item.pricingHint.time")}</span>
                    </>
                  )}
                </div>
              )}

              {/* The dates stand here, under the price, however it is
                  booked; by the time the column beside is the hours'. */}
              {(byDay || byTime) && datesField}
              </Part>
            </div>
  );

  // — and its hours, the rule for calling off, whether it is for sale or
  // given away, and how its owner is reached.
  const termsRight = (
            <div className={styles.column}>
              {/* The hours it can be had, where it is booked by the time: under
                  the dates. First the usual hours — these hours, on these
                  days of the week — and then one week of what they come to,
                  the week turned to with the arrows over it, where a date can
                  be painted to have hours of its own. */}
              {byTime && (
                <Part ctl={ctl} group="terms">
                <div className="field">
                  {/* First the usual hours: these hours, on these days of the
                      week, and what they cost where that is not the base
                      price. */}
                  <span className="field-label">{t("item.usualHours")}</span>
                  <ul className={styles.rules}>
                    {hourRules.map((rule) => (
                      <li key={rule.id} className={styles.rule}>
                        <div className={styles.ruleWhen}>
                          <Weekdays
                            value={rule.days}
                            // The last day cannot be unticked: hours on no
                            // day of the week are not hours.
                            onChange={(days) => days.length > 0 && setHourRule(rule.id, { days })}
                            // A day the item cannot be had on at all — left
                            // unticked in the rule for days — is greyed here:
                            // hours on it would be hours nobody can book.
                            allowed={fields.openDays}
                            names={names}
                            label={t("item.ruleDays")}
                          />
                          <span className={styles.ruleTimes}>
                            {["start", "end"].map((edge) => (
                              <Select
                                key={edge}
                                className={styles.ruleTime}
                                label={t(`item.ruleTime.${edge}`)}
                                value={rule[edge]}
                                onChange={(value) => {
                                  setHourRule(rule.id, { [edge]: value });
                                  setError("");
                                }}
                                options={TIME_OPTIONS}
                              />
                            ))}
                          </span>
                        </div>
                        <button
                          type="button"
                          className={styles.ruleRemove}
                          onClick={() => setHourRules((list) => list.filter((each) => each.id !== rule.id))}
                          // The last of them cannot be taken off.
                          disabled={hourRules.length <= 1}
                          aria-label={t("item.ruleRemove")}
                          title={t("item.ruleRemove")}
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M6 6l12 12M18 6 6 18" />
                          </svg>
                        </button>
                      </li>
                    ))}
                  </ul>
                  {hourRules.length < HOUR_RULES_MAX && (
                    <button
                      type="button"
                      className={`small-button ${styles.start}`}
                      onClick={() => setHourRules((list) => [...list, newRule({ days: EVERY_DAY, start: "09:00", end: "18:00" })])}
                    >
                      {t("item.hourRuleAdd")}
                    </button>
                  )}
                  <span className={styles.hint}>{t("item.hourRulesHint")}</span>

                  {/* The week on show, between the ways to the one before it
                      and the one after: not back past this week, nor on past
                      the end of the calendar. */}
                  <div className={styles.weekNav}>
                    <button
                      type="button"
                      onClick={() => setHoursDay(addDays(hoursDay, -7))}
                      disabled={hoursWeek[0] <= today()}
                      aria-label={t("calendar.previous")}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="m15 18-6-6 6-6" />
                      </svg>
                    </button>
                    <strong>{formatRange(hoursWeek[0], hoursWeek[6], lang)}</strong>
                    <button
                      type="button"
                      onClick={() => setHoursDay(addDays(hoursDay, 7))}
                      disabled={addDays(hoursWeek[6], 1) > addDays(today(), CALENDAR_DAYS)}
                      aria-label={t("calendar.next")}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="m9 18 6-6-6-6" />
                      </svg>
                    </button>
                  </div>
                  <WeekHours
                    value={{ hours, hoursOff: fields.hoursOff, openDays }}
                    onChange={(painted) =>
                      setFields((current) => ({
                        ...current,
                        hourDates: painted.hours.filter((range) => range.dates),
                        hoursOff: painted.hoursOff,
                      }))
                    }
                    names={names}
                    dates={hoursWeek}
                    from={today()}
                    step={hourStep}
                    // The dates of this week whose hours were painted, each
                    // with the way back to the usual hours beside its name:
                    // what was painted for it — or its being wiped — let go
                    // of, and the other dates left as they are.
                    painted={hoursWeek.filter(
                      (day) => fields.hoursOff.includes(day) || fields.hourDates.some((range) => range.dates.includes(day)),
                    )}
                    onRevert={(day) =>
                      setFields((current) => ({
                        ...current,
                        hourDates: current.hourDates
                          .map((range) => ({ ...range, dates: range.dates.filter((each) => each !== day) }))
                          .filter((range) => range.dates.length > 0),
                        hoursOff: current.hoursOff.filter((each) => each !== day),
                      }))
                    }
                    revertLabel={t("item.hoursClear")}
                    // What each stretch costs, written on it: the price in
                    // force on that date when the stretch starts — the
                    // date's own base price where it has one.
                    priceAt={charged ? (day, time) => compactPrice(hourPrice(stepDraft, day, time), fields.currency, lang) : undefined}
                    // The same figure written out in full, for when the
                    // pointer asks about a stretch.
                    // Said under the pointer with what stretch of the clock
                    // it is for: "¥1,500 / 30 min".
                    fullPriceAt={
                      charged
                        ? (day, time) =>
                            t("item.perHour", {
                              price: wholePrice(hourPrice(stepDraft, day, time), fields.currency, lang),
                              unit: unitName(fields.unit, t),
                            })
                        : undefined
                    }
                    // The pencil after each of those prices asks what that
                    // one cell of that one date costs.
                    // one cell of that one date costs — and is answered for
                    // a stretch of the date, which starts out as that cell
                    // and can be drawn out as far as the stretch of hours the
                    // cell is in reaches (`from` to `until`), and no further.
                    onPrice={
                      charged
                        ? (day, start, end, run) => {
                            const own = fields.slotPrices.find((slot) => slot.day === day && slot.start <= start && slot.end >= end);
                            setPricing({ day, start, end, from: run.start, until: run.end, price: shownPrice(own?.price ?? "", fields.currency) });
                          }
                        : undefined
                    }
                    priceLabel={t("item.slotPriceEdit")}
                  />
                  <span className={styles.hint}>{t("item.hoursHint")}</span>
                </div>
                </Part>
              )}

              {/* The rule for calling a booking off, once the owner has said
                  yes to it: any time, never, or until so many days before it
                  starts — and for the last, how many. */}
              {/* A page is not booked itself: it has no such rule. */}
              {(bulk || !inquiry) && !fields.spot && (
              <Part ctl={ctl} group="cancel">
              <div className="field">
                <span className="field-label">{t("item.cancelRule")}</span>
                <div className="tabs" role="group" aria-label={t("item.cancelRule")}>
                  {CANCEL_MODES.map((each) => (
                    <button
                      key={each}
                      type="button"
                      className={fields.cancelMode === each ? "tab active" : "tab"}
                      aria-pressed={fields.cancelMode === each}
                      onClick={() => set("cancelMode", each)}
                    >
                      {t(`item.cancelMode.${each}`)}
                    </button>
                  ))}
                </div>
                {/* Before: how many, and then what is counted — days, or
                    hours. */}
                {fields.cancelMode === "before" && (
                  <div className={styles.before}>
                    <input
                      className={`text-input mono ${styles.days}`}
                      value={fields.cancelCount}
                      onChange={(event) => set("cancelCount", event.target.value.replace(/\D/g, "").slice(0, 3))}
                      inputMode="numeric"
                      aria-label={t("item.cancelCount")}
                    />
                    <Select
                      className={styles.currency}
                      label={t("item.cancelUnit")}
                      value={fields.cancelUnit}
                      onChange={(value) => set("cancelUnit", value)}
                      options={CANCEL_UNITS.map((each) => ({ value: each, label: t(`item.cancelUnits.${each}`) }))}
                    />
                  </div>
                )}
                <span className={styles.hint}>{cancelLine(cancel, t)}</span>
              </div>
              </Part>
              )}

              {/* After the rule for calling off, whether it is for sale as well —
                  sold, handed on or bought out — and then for how much:
                  which the two sides settle themselves, as they do a
                  deposit. */}
              {priced && (
              <Part ctl={ctl} group="terms">
              <div className="field">
                <span className="field-label">{t(worded("item.sale"))}</span>
                <div className={styles.modeRow}>
                  <Select
                    className={styles.currency}
                    label={t(worded("item.sale"))}
                    value={fields.giftOn ? "free" : fields.saleOn ? "yes" : "no"}
                    onChange={(value) => {
                      setFields((current) => ({ ...current, saleOn: value === "yes", giftOn: value === "free" }));
                      setError("");
                    }}
                    options={["no", "yes", "free"].map((each) => ({ value: each, label: t(`${worded("item.saleOn")}.${each}`) }))}
                  />
                </div>
                {/* The currency is asked for with the rental prices below;
                    with none of those, here — unless it is not for sale
                    or given away either, when there is no sum to be in it. */}
                {!rentable && saleOn && (
                  <div className={styles.modeRow}>
                    <span className={styles.everyDay}>{t("item.currency")}</span>
                    <Select
                      className={styles.currency}
                      label={t("item.currency")}
                      value={fields.currency}
                      onChange={(value) => {
                        currencyPicked.current = true;
                        set("currency", value);
                      }}
                      options={CURRENCIES.map((code) => ({ value: code, label: code }))}
                    />
                  </div>
                )}
                {/* The sum is asked for only of one for sale: on one that
                    is not, what was written is kept and not shown.
                    Given away, no sum is asked for at all — what was
                    written before is kept for when it is sold again. */}
                {saleOn && (
                  <div className={styles.modeRow}>
                    <span className={styles.everyDay}>{t("item.salePrice")}</span>
                    <PriceInput
                      currency={fields.currency}
                      className={styles.rulePrice}
                      value={shownPrice(fields.salePrice, fields.currency)}
                      onChange={(event) => {
                        set("salePrice", priceText(event.target.value, fields.currency));
                        setError("");
                      }}
                      inputMode="decimal"
                      placeholder={t("item.price")}
                      aria-label={t("item.salePrice")}
                      maxLength={12}
                    />
                  </div>
                )}
              </div>
              </Part>
              )}
              {/* How the owner is reached, whichever way it is booked: the
                  first way, the second, the third and so on, each a kind — a
                  phone number, an email address, an address, a message here
                  — and what is written for it. Booked by asking, the first
                  has to be given; the others are added with the + under them
                  and taken off with the cross beside them, and the ones
                  after move up a place. Last of all on the sheet, under the
                  rule for calling off. */}
              {/* Over them, for one's own item, the tick that has it reached
                  the way the account is: ticked, the account's own contacts
                  are shown — as they are on its sheet, to be changed there —
                  and the item writes none of its own. */}
              <Part ctl={ctl} group="contacts">
              {!fields.shared && (
                <FollowContacts
                  checked={fields.followContacts}
                  own={ownContacts}
                  onChange={(on) => {
                    setError("");
                    setFields((current) => ({
                      ...current,
                      followContacts: on,
                      // Unticked, it starts from the account's own, there to
                      // be written over.
                      contacts: !on && !contactsTouched.current && ownContacts.length > 0 ? ownContacts.map((line) => ({ ...line })) : current.contacts,
                    }));
                  }}
                />
              )}
              {!following && (
                <ContactFields
                  contacts={fields.contacts}
                  saved={ownContacts}
                  noMessage={fields.shared}
                  onChange={(next) => {
                    contactsTouched.current = true;
                    setFields((current) => ({ ...current, contacts: next }));
                  }}
                  onInput={() => setError("")}
                >
                  <span className={styles.hint}>{t("item.contactHint")}</span>
                </ContactFields>
              )}
              </Part>
            </div>
  );

  return (
    <>
      <Modal
        isOpen={isOpen}
        title={bulk ? t("mine.editPickedTitle", { count: bulk.length }) : !editing ? t("item.newTitle") : t(item.spot ? "spot.edit" : "item.editTitle")}
        // Withheld while something is on its way up, so a stray Escape does
        // not drop a form with a photograph half sent.
        onClose={busy ? undefined : onClose}
        large
        // The sheet lays its form out to its full height (see .sheet), so the
        // buttons at its foot are at the sheet's foot.
        className={bulk ? `${styles.sheet} ${styles.bulkSheet}` : styles.sheet}
        contentClassName={styles.sheetBody}
        // Of an item there is already: the arrow that asks for it again, to
        // the left of the cross.
        header={
          editing && !bulk ? (
            <button
              type="button"
              className={styles.refresh}
              onClick={refresh}
              disabled={busy || refreshing}
              aria-busy={refreshing}
              aria-label={t("item.refresh")}
              title={t("item.refresh")}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                {/* A ring open at the upper right, with an arrowhead where
                    it ends at the top, going clockwise: the phone's arrow. */}
                <path d="M20 12a8 8 0 1 1-8-8h2" />
                <path d="M11.5 1.5 14 4l-2.5 2.5" />
              </svg>
            </button>
          ) : null
        }
      >
        <form className={styles.form} onSubmit={save} autoComplete="off" data-save>
          {bulk ? (
            // Of several: the parts down the left, each a tick and its name,
            // and at the right the one pressed — or, until one is, what the
            // ticks are for.
            <div className={styles.bulk}>
              <nav className={styles.bulkNav}>
                {[
                  ["kind", t("item.kind")],
                  ["category", t("item.category")],
                  ["region", t(worded("item.region"))],
                  ["location", t("item.location")],
                  ["terms", t("mine.editTerms")],
                  ["cancel", t("item.cancelRule")],
                  ["contacts", t("item.contact")],
                ].map(([group, label]) => (
                  <div key={group} className={active === group ? `${styles.bulkRow} ${styles.bulkOn}` : styles.bulkRow}>
                    <Checkbox checked={applied.includes(group)} onChange={(on) => tick(group, on)} title={label} />
                    <button type="button" className={styles.bulkName} aria-current={active === group ? "true" : undefined} onClick={() => setActive(group)}>
                      {label}
                    </button>
                  </div>
                ))}
              </nav>
              <div className={styles.bulkPane}>
                {!active && <p className={styles.hint}>{t("mine.editPickedHint", { count: bulk.length })}</p>}
                {whatLeft}
                {whatRight}
                {termsLeft}
                {termsRight}
              </div>
            </div>
          ) : (
          <div className={styles.columns}>
            {/* Two sides where there is room: all of what it is down the
                left, and all of what it costs and when down the right. */}
            <div className={styles.side}>
              {whatLeft}
              {whatRight}
            </div>
            <div className={styles.side}>
              {termsLeft}
              {termsRight}
            </div>
          </div>
          )}

          <div className="modal-actions">
            {/* What is wrong with the form, said at the foot of the sheet: at
                the left of the line the buttons are at the right of. */}
            {error && <p className="form-message error">{error}</p>}
            <button type="button" className="outline-button" onClick={onClose} disabled={busy}>
              {t("common.cancel")}
            </button>
            {/* The page all of this comes to, before it is anybody's to see:
                opened as a page of its own, in its own tab. */}
            {!bulk && (
              <button type="button" className="outline-button" onClick={preview} disabled={uploading > 0}>
                {t("item.preview")}
              </button>
            )}
            <button type="submit" className="primary-button" disabled={busy || (bulk && applied.length === 0)}>
              {uploading > 0 ? t("item.uploading") : bulk ? t("mine.applyPicked", { count: bulk.length }) : editing ? t("common.save") : t("item.add")}
            </button>
          </div>
        </form>
      </Modal>

      {/* One date's own base price, asked for on a sheet over the form when
          the pencil beside it is pressed on the calendar of dates — or the
          price of one cell of one date, from the pencil on the week's
          timetable. Left empty, it costs what it would have anyway. */}
      <Modal
        isOpen={isOpen && Boolean(pricing)}
        title={
          !pricing
            ? ""
            : pricing.start
              ? t("item.slotPrice", { date: formatDay(pricing.day, lang) })
              : t("item.datePrice", { date: formatDay(pricing.day, lang) })
        }
        onClose={() => setPricing(null)}
        closeOnOverlay
      >
        {pricing && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setFields((current) => {
                // A stretch of the date, from the week's timetable — or the
                // whole date, from the calendar.
                if (pricing.start) {
                  const { day, start, end, price } = pricing;
                  return { ...current, slotPrices: withSlotPrice(current.slotPrices, { day, start, end, price }) };
                }
                const datePrices = { ...current.datePrices };
                const price = priceOf(pricing.price);
                if (price === null) delete datePrices[pricing.day];
                else datePrices[pricing.day] = pricing.kept ? exactPrice(price / stepRate) : pricing.price;
                return { ...current, datePrices };
              });
              setError("");
              setPricing(null);
            }}
          >
            {/* The stretch of the date the price is for: from when until when,
                each a time within the stretch of hours the cell pressed is
                in, and starting out as that one cell. */}
            {pricing.start && (
              <div className={`field ${styles.slotTimes}`}>
                {["start", "end"].map((edge) => (
                  <div key={edge}>
                    <span className="field-label">{t(`item.ruleTime.${edge}`)}</span>
                    <Select
                      label={t(`item.ruleTime.${edge}`)}
                      value={pricing[edge]}
                      onChange={(value) => setPricing({ ...pricing, [edge]: value })}
                      options={PRICE_TIME_OPTIONS.filter((option) => option.value >= pricing.from && option.value <= pricing.until)}
                    />
                  </div>
                ))}
              </div>
            )}
            <div className="field">
              <PriceInput
                currency={fields.currency}
                value={pricing.price}
                onChange={(event) => setPricing({ ...pricing, price: priceText(event.target.value, fields.currency) })}
                inputMode="decimal"
                placeholder={
                  (pricing.start && shownPrice(fields.datePrices[pricing.day], fields.currency)) ||
                  (pricing.kept && priceOf(fields.basePrice) !== null ? String(roundPrice(toKept(priceOf(fields.basePrice)), fields.currency)) : shownPrice(fields.basePrice, fields.currency)) ||
                  t("item.price")
                }
                aria-label={t("item.price")}
                maxLength={12}
                autoFocus
              />
              <span className={styles.hint}>{t(pricing.start ? "item.slotPriceHint" : "item.datePriceHint")}</span>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="outline-button modal-aside"
                onClick={() => setPricing({ ...pricing, price: "" })}
                disabled={pricing.price === ""}
              >
                {t("item.datePriceClear")}
              </button>
              {/* A stretch has to start before it ends. */}
              <button type="submit" className="primary-button" disabled={Boolean(pricing.start) && pricing.start >= pricing.end}>
                {t("item.datePriceDone")}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}
