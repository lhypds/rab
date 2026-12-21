import i18n from "./i18n/index.js";
import { track } from "./track.js";

const tokenKey = "rab:session-token";

// An item that says itself in several languages (the phone's scanner names a
// thing in English, Chinese and Japanese) comes with `translations` — { en,
// zh, ja }, each { title, what, description } — beside its own words, which
// are the default. Everything read from the server is put into the reader's
// language here, once, so that every row, pin and page shows it without
// knowing: the item's title, what and description become that language's
// where it has them, and stay its own where it has not. Nothing else about an
// item is translated.
let sawTranslations = false;

function inReadersLanguage(value, lang, depth = 0) {
  if (!value || typeof value !== "object" || depth > 6) return value;
  if (Array.isArray(value)) {
    for (const each of value) inReadersLanguage(each, lang, depth + 1);
    return value;
  }
  const words = value.translations && typeof value.translations === "object" && typeof value.title === "string" ? value.translations[lang] : null;
  if (value.translations && typeof value.title === "string") sawTranslations = true;
  if (words?.title) {
    value.title = words.title;
    value.what = words.what ?? "";
    value.description = words.description ?? "";
  }
  for (const key in value) {
    const child = value[key];
    if (child && typeof child === "object" && key !== "translations") inReadersLanguage(child, lang, depth + 1);
  }
  return value;
}

// The language items are read in: the page's, as one of the three.
export const itemLanguage = () => String(i18n.language ?? "en").slice(0, 2);

// What has been read is in the language it was read in. Another one chosen,
// the page is loaded again in it — but only where something on it was in
// more than one language: a page of things said once has nothing to change.
i18n.on("languageChanged", () => {
  if (sawTranslations) window.location.reload();
});

let sessionToken = "";
try {
  sessionToken = localStorage.getItem(tokenKey) || "";
} catch {
  // Storage is unavailable; the session lasts as long as the page does.
}

function keepSession(data) {
  if (!data?.token) return data;
  sessionToken = data.token;
  try {
    localStorage.setItem(tokenKey, sessionToken);
  } catch {
    // See above.
  }
  return data;
}

function dropSession() {
  sessionToken = "";
  try {
    localStorage.removeItem(tokenKey);
  } catch {
    // See above.
  }
}

export function authHeaders() {
  return sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {};
}

export function hasSession() {
  return Boolean(sessionToken);
}

const REQUEST_TIMEOUT_MS = 30 * 1000;

async function request(path, options = {}) {
  const { timeoutMs = REQUEST_TIMEOUT_MS, signal: sourceSignal, ...fetchOptions } = options;
  const headers = {
    ...(typeof fetchOptions.body === "string" ? { "Content-Type": "application/json" } : null),
    ...fetchOptions.headers,
    ...authHeaders(),
  };
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort(sourceSignal?.reason);
  if (sourceSignal?.aborted) abort();
  else sourceSignal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch(path, { credentials: "omit", ...fetchOptions, headers, signal: controller.signal });
    if (response.status === 204) return null;
    let data;
    try {
      data = await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw error;
      data = {};
    }
    if (!response.ok) {
      if (response.status === 401 && data.code === "LOGIN_REQUIRED") dropSession();
      const error = new Error(data.error || "Request failed");
      error.status = response.status;
      error.code = data.code;
      throw error;
    }
    return inReadersLanguage(data, itemLanguage());
  } catch (error) {
    if (!timedOut) throw error;
    const timeout = new Error("Request timed out");
    timeout.code = "REQUEST_TIMEOUT";
    throw timeout;
  } finally {
    clearTimeout(timer);
    sourceSignal?.removeEventListener("abort", abort);
  }
}

const send = (method, path, body, options) =>
  request(path, { method, ...(body === undefined ? null : { body: JSON.stringify(body) }), ...options });
const name = (username) => encodeURIComponent(username);
// Reports an action to usage tracking once its request has succeeded; the
// answer passes through untouched.
const tracked = (promise, action, info) =>
  promise.then((result) => {
    track(action, info);
    return result;
  });

/* ------------------------------------------------------------------ account */

export const getSession = () => request("/api/session");
export const checkUsername = (username) => send("POST", "/api/username", { username });
export const login = (username, password) => tracked(send("POST", "/api/login", { username, password }).then(keepSession), "login");
// What opening an account takes on this server: { email } — whether it asks
// for an address and a code mailed there.
export const signupRules = () => request("/api/signup");
// Opening an account, in two goes where it does: a code is mailed to the address, and the
// account is made when the code comes back with the rest.
export const sendSignupCode = (username, password, email, lang) =>
  send("POST", "/api/users/code", { username, password, email, lang });
export const createUser = (username, password, email, code) =>
  tracked(send("POST", "/api/users", { username, password, email, code }).then(keepSession), "signup");
export const logout = () => send("POST", "/api/logout").finally(dropSession);
export const getUser = (username) => request(`/api/users/${name(username)}`);
export const getMine = () => request("/api/mine");
// The spots somebody made of their items — shops, pages of spaces, pages of services: a
// collection of things, of spaces, of services. A spot is an item
// (made, read, changed and deleted as one, with `spot: true`); what is its
// own is which of the account's items are on it.
export const addToSpot = (id, itemId) => send("POST", `/api/spots/${name(id)}/items`, { itemId });
export const setSpotItems = (id, itemIds) => send("PUT", `/api/spots/${name(id)}/items`, { itemIds });
// The pages a new item can go on: the account's own, its default first — or,
// with `shared`, somebody else's (the public account's) found by `q`.
export const getSpotChoices = ({ shared = false, q = "" } = {}) =>
  request(`/api/spots/choices${shared ? `?shared=1&q=${encodeURIComponent(q)}` : ""}`);
// The account's own address — { email, verify } — apart from the ways it says
// it is reached: `verify` is whether a new one is proved by a code mailed to
// it, which is then asked for first and sent back with the address.
export const getAccount = () => request("/api/account");

// What went wrong with an answer that is not the one asked for, as request()
// says it.
function failure(status, data) {
  if (status === 401 && data?.code === "LOGIN_REQUIRED") dropSession();
  const error = new Error(data?.error || "Request failed");
  error.status = status;
  error.code = data?.code;
  return error;
}

// Everything the account has, as one zip (see server/backup.js). It is packed
// on the server, in the background: started, and asked after —
// { packing: { share } | null, latest: { name, size, createdAt } | null, failed }.
export const getExport = () => request("/api/account/export");
export const startExport = () => send("POST", "/api/account/export");

// The newest zip, downloaded: resolves to it as a Blob. `onProgress` is told
// the share of it that has come, 0 to 1, as it comes.
export async function downloadExport(onProgress, { signal } = {}) {
  const response = await fetch("/api/account/export/file", { credentials: "omit", headers: authHeaders(), signal });
  if (!response.ok) {
    let data = {};
    try {
      data = await response.json();
    } catch {
      // Said nothing that can be read.
    }
    throw failure(response.status, data);
  }
  const total = Number(response.headers.get("Content-Length")) || 0;
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    if (total) onProgress?.(Math.min(1, received / total));
  }
  if (total && received !== total) throw failure(0, { error: "The download was cut short", code: "EXPORT_CUT" });
  onProgress?.(1);
  return new Blob(chunks, { type: "application/zip" });
}

// Such a zip sent back, to take the place of everything the account has.
// Sent with XMLHttpRequest, the one way a browser says how much of what it is
// sending has gone: `onProgress` is told the share, 0 to 1. Resolves once the
// server has taken it in.
export function importAccount(file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/account/import");
    for (const [key, value] of Object.entries(authHeaders())) xhr.setRequestHeader(key, value);
    xhr.setRequestHeader("Content-Type", "application/zip");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded / event.total);
    };
    xhr.upload.onload = () => onProgress?.(1);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        // See above.
      }
      reject(failure(xhr.status, data));
    };
    xhr.onerror = () => reject(failure(0, { error: "The upload failed", code: "IMPORT_CUT" }));
    xhr.send(file);
  });
}
export const sendEmailCode = (email, lang) => send("POST", "/api/account/email/code", { email, lang });
export const setAccountEmail = (email, code) => send("PUT", "/api/account/email", { email, code });
export const setBirthdate = (birthdate) => send("PUT", "/api/account/birthdate", { birthdate });

/* ----------------------------------------------------------------- requests */

// What people are looking for ("I need"), rather than offering.
export const getRequests = (options) => request("/api/requests", options);
export const getRequest = (id, options) => request(`/api/requests/${name(id)}`, options);
export const createRequest = (wanted) => tracked(send("POST", "/api/requests", wanted), "create_request");
export const updateRequest = (id, wanted) => send("PUT", `/api/requests/${name(id)}`, wanted);
export const deleteRequest = (id) => send("DELETE", `/api/requests/${name(id)}`);

/* -------------------------------------------------------------------- items */

export const getItems = ({ south, north, west, east }, options) =>
  request(`/api/items?south=${south}&north=${north}&west=${west}&east=${east}`, options);
// `bbox` is the area the spot is in, as [west, south, east, north], where known.
export const getItemsAt = ({ latitude, longitude }, bbox, options) =>
  request(
    `/api/items/at?latitude=${latitude}&longitude=${longitude}${
      bbox ? `&west=${bbox[0]}&south=${bbox[1]}&east=${bbox[2]}&north=${bbox[3]}` : ""
    }`,
    options,
  );
export const searchItems = (query, options) => request(`/api/search?q=${encodeURIComponent(query)}`, options);
export const getItem = (id, options) => request(`/api/items/${name(id)}`, options);
export const createItem = (item) => tracked(send("POST", "/api/items", item), "create_item");
export const updateItem = (id, item) => send("PATCH", `/api/items/${name(id)}`, item);
export const deleteItem = (id) => tracked(send("DELETE", `/api/items/${name(id)}`), "delete_item");
// The items the signed-in account has kept to come back to, and one of them
// kept (`on`) or let go of.
export const getBookmarks = () => request("/api/bookmarks");
export const setBookmark = (id, on) => tracked(send("PUT", `/api/items/${name(id)}/bookmark`, { on }), "bookmark", { on: Boolean(on) });
// What is sent to the administrator about an item, each a message in the
// sender's conversation with them: asking for one listed for somebody else to
// be deleted, and saying what is wrong with one (`reason` is the kind).
export const reportRequest = (id, reason, note) => send("POST", `/api/requests/${name(id)}/report`, { reason, note });
export const reportItem = (id, reason, note) => send("POST", `/api/items/${name(id)}/report`, { reason, note });
// What a photograph is of, as a listing would say it: { category, title,
// description }, in the language asked for (see server/describe.js). The
// model takes its time, so this waits longer than most.
// Given several — a thing's first few photographs, the main one first, three
// at most — they go one after another in the one body, with how many bytes
// each is.
export const describePhoto = (blobs, lang) => {
  const list = [].concat(blobs).slice(0, 3);
  const sizes = list.map((blob) => blob.size).join(",");
  return request(`/api/describe?lang=${encodeURIComponent(lang)}&sizes=${sizes}`, {
    method: "POST",
    body: new Blob(list),
    headers: { "Content-Type": "application/octet-stream" },
    timeoutMs: 90 * 1000,
  });
};
// Which category a listing is in, from what it says and its main photo (the
// address of one this server stored): { category } (see server/describe.js).
export const classifyItem = ({ title, what, description, image }) =>
  send("POST", "/api/classify", { title, what, description, image }, { timeoutMs: 90 * 1000 });
// A request filled in from the words typed for what is wanted:
// { category, description }, in the language asked for.
export const describeRequest = (title, lang) => send("POST", "/api/describe-request", { title, lang }, { timeoutMs: 90 * 1000 });

// What to do next on this site, for what was typed into the bar's "Ask AI":
// { say, action, words } — a line to say, the control to press, and what to
// search or ask for where that is the step (see server/describe.js).
// `history` is the conversation before it, oldest first: each question with
// what was answered.
// `seen` is what is listed on the page as it is asked ({ items, narrowed,
// where } — where the reader stands, each item with how far it is from there),
// for one of them to be chosen: the answer's `item` is then its id.
export const ask = (question, lang, view, history, seen, options) =>
  tracked(
    send("POST", "/api/ask", { question, lang, view, history, seen: seen?.items ?? [], narrowed: Boolean(seen?.narrowed), where: seen?.where ?? null }, { timeoutMs: 60 * 1000, ...options }),
    "ask_ai",
  );
// The signed-in account's own places, to put an item at.
// `shared` asks for the public account's instead: the places somebody else's
// things are at, which anybody signed in may choose from and add to.
export const getLocations = ({ shared = false } = {}) => request(shared ? "/api/locations?shared=1" : "/api/locations");
export const saveLocation = (location) => send("POST", "/api/locations", location);
export const deleteLocation = (id) => send("DELETE", `/api/locations/${name(id)}`);
// How the signed-in account is reached, as it wrote it on its account's
// sheet: a phone number, an email address, an address.
export const getContacts = () => request("/api/contacts");
export const saveContacts = (contacts) => send("PUT", "/api/contacts", { contacts });
export const setDays = (id, change) => send("PUT", `/api/items/${name(id)}/days`, change);

/* ----------------------------------------------------------------- bookings */

export const requestBooking = (id, booking) => tracked(send("POST", `/api/items/${name(id)}/bookings`, booking), "request_booking");
export const setBookingStatus = (bookingId, status) =>
  tracked(send("PATCH", `/api/bookings/${bookingId}`, { status }), "set_booking_status", { status });
// What a confirmed booking actually came to, said by its owner — null to go
// back to the price it was made at.
export const setActualTotal = (bookingId, actualTotal) => send("PATCH", `/api/bookings/${bookingId}`, { actualTotal });
// Asking the owner to call a booking off, with a word about why — and, from
// the owner, the no to that.
export const askToCancel = (bookingId, note) => send("PATCH", `/api/bookings/${bookingId}`, { cancelRequest: true, note });
export const refuseCancel = (bookingId) => send("PATCH", `/api/bookings/${bookingId}`, { cancelRequest: false });
// The complete bookings the reader has not rated the other side of yet, and
// the rating itself: one to five stars and a word about it.
export const getPendingReviews = () => request("/api/reviews/pending");
// `itemRating` is the item's own stars, from whoever rented it.
export const reviewBooking = (bookingId, rating, comment, itemRating) =>
  send("POST", `/api/bookings/${bookingId}/review`, { rating, comment, itemRating });

/* ----------------------------------------------------------------- messages */

export const getUnread = () => request("/api/unread");
export const getMessages = () => request("/api/messages");
export const getConversation = (username, options) => request(`/api/messages/${name(username)}`, options);
// `requestId` is the request ("I need") the exchange was opened from, where
// it was: the server then says which, ahead of the first thing written.
export const sendMessage = (username, body, requestId = null) =>
  tracked(send("POST", `/api/messages/${name(username)}`, { body, ...(requestId ? { requestId } : null) }), "send_message");
export const deleteConversation = (username) => send("DELETE", `/api/messages/${name(username)}`);
