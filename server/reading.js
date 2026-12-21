// How a name is put in order from A to Z: what it starts with that is not a
// letter — a mark, a number — is passed over, and a name in Japanese or
// Chinese is read aloud into Latin letters first: romaji for Japanese, pinyin
// for Chinese. Otherwise the marks and the numbers come before every letter,
// and kana and kanji after all of them in an order nobody reads them in.
//
// The dictionary Japanese is read with (kuromoji) takes some 380 MB once open:
// more than the rest of the server together, on a machine of 2 GB. So it is
// not held. It is opened in a thread of its own when a Japanese name comes
// that has not been read before, and the thread is let go — and the memory
// with it — once nothing has been asked of it for a minute. What it has read
// is kept, here and in data/cache/az-keys.json, so that a start does not open
// it again for names it has read before.
//
// Until a name has been read, it is put in order by its kana alone, the kanji
// left as they are (see azKey): the order it has from the next answer on.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { toRomaji } from "wanakana";
import { pinyin } from "pinyin-pro";
import { dataDir } from "./files.js";

const KANA = /[぀-ヿ]/;
const HAN = /\p{Script=Han}/u;

/* --------------------------------------------------------- what was read */

const keysFile = path.join(dataDir, "cache", "az-keys.json");

// "ja:<name>" or "zh:<name>" to its key.
const kept = new Map();
try {
  for (const [id, key] of Object.entries(JSON.parse(fs.readFileSync(keysFile, "utf8")))) {
    if (typeof key === "string") kept.set(id, key);
  }
} catch {
  // None yet, or not to be read: read again as asked for.
}

let saveTimer = null;
function keptChanged() {
  if (saveTimer) return;
  saveTimer = setTimeout(saveKept, 30 * 1000);
  saveTimer.unref();
}

function saveKept() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  try {
    fs.mkdirSync(path.dirname(keysFile), { recursive: true });
    const partial = `${keysFile}.${process.pid}.tmp`;
    fs.writeFileSync(partial, JSON.stringify(Object.fromEntries(kept)));
    fs.renameSync(partial, keysFile);
  } catch (error) {
    console.warn(`[reading] ${keysFile} was not written: ${error.message}`);
  }
}

// Written down as the server stops, too (see index.js).
export const saveReadings = () => {
  if (saveTimer) saveKept();
};

/* ------------------------------------------------------- the dictionary */

const READER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const kuromoji = require(workerData.kuromoji);
kuromoji.builder({ dicPath: workerData.dicPath }).build((error, tokenizer) => {
  if (error) {
    parentPort.postMessage({ error: error.message });
    return;
  }
  parentPort.on("message", (names) => {
    parentPort.postMessage({
      // Each name with how each of its words is said: as the dictionary
      // says it, and a word it does not know as it is written.
      read: names.map((name) => [
        name,
        tokenizer.tokenize(name).map((token) => (token.reading && token.reading !== "*" ? token.reading : token.surface_form)),
      ]),
    });
  });
  parentPort.postMessage({ ready: true });
});
`;

const IDLE_MS = 60 * 1000;
const kuromojiDir = (() => {
  try {
    return path.dirname(createRequire(import.meta.url).resolve("kuromoji/package.json"));
  } catch {
    return null;
  }
})();

let reader = null;
let readerReady = false;
let busy = false;
let idleTimer = null;
// Whether the dictionary could not be opened: not tried again until a start.
let noDictionary = !kuromojiDir;
// The Japanese names waiting to be read.
const waiting = new Set();

function startReader() {
  reader = new Worker(READER_SOURCE, {
    eval: true,
    execArgv: [],
    workerData: { kuromoji: path.join(kuromojiDir, "src", "kuromoji.js"), dicPath: path.join(kuromojiDir, "dict") },
  });
  readerReady = false;
  busy = false;
  reader.unref();
  reader.on("message", (message) => {
    if (message.error) {
      console.warn("[reading] no Japanese dictionary:", message.error);
      noDictionary = true;
      stopReader();
      return;
    }
    if (message.ready) readerReady = true;
    if (message.read) {
      busy = false;
      for (const [name, words] of message.read) {
        kept.set(`ja:${name}`, latinKey(words.map((word) => toRomaji(word)).join("")));
      }
      keptChanged();
    }
    sendWaiting();
  });
  reader.on("error", (error) => {
    console.warn("[reading] the Japanese reader stopped:", error.message);
    noDictionary = true;
    stopReader();
  });
}

function stopReader() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  const was = reader;
  reader = null;
  readerReady = false;
  busy = false;
  was?.terminate();
}

function sendWaiting() {
  if (!reader || !readerReady || busy) return;
  if (waiting.size === 0) {
    if (!idleTimer) {
      idleTimer = setTimeout(stopReader, IDLE_MS);
      idleTimer.unref();
    }
    return;
  }
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  const names = [...waiting].slice(0, 500);
  for (const name of names) waiting.delete(name);
  busy = true;
  reader.postMessage(names);
}

function readLater(name) {
  if (noDictionary) return;
  waiting.add(name);
  if (!reader) startReader();
  else sendWaiting();
}

/* ------------------------------------------------------------------ keys */

const latinKey = (text) => text.replace(/^[^\p{L}]+/u, "").toLowerCase();

// Whether somewhere is in Japan, near enough: its islands' box, which stops
// short of Taiwan, Shanghai and Korea's mainland to the west.
const inJapan = (item) =>
  item.located && item.latitude >= 24 && item.latitude <= 46 && item.longitude >= 127 && item.longitude <= 146;

// The key a listing's name is put in order by. Kanji alone do not say which
// language they are: Japanese where the name or the address has kana in it,
// or the place is in Japan, and Chinese otherwise.
export function azKey(item) {
  const title = String(item.title ?? "");
  // Past whatever it starts with that is not a letter; a name of nothing
  // else stays as it is.
  const name = title.replace(/^[^\p{L}]+/u, "") || title;
  if (!KANA.test(name) && !HAN.test(name)) return name.toLowerCase();
  const japanese = KANA.test(title) || KANA.test(item.place ?? "") || inJapan(item);
  const id = `${japanese ? "ja" : "zh"}:${name}`;
  const key = kept.get(id);
  if (key !== undefined) return key;
  if (!japanese) {
    const read = latinKey(pinyin(name, { toneType: "none", nonZh: "consecutive", v: true }));
    kept.set(id, read);
    keptChanged();
    return read;
  }
  // Read by the dictionary soon; its kana alone until then, which is not
  // kept: only what the dictionary reads is.
  readLater(name);
  return latinKey(toRomaji(name));
}
