// How a name is put in order from A to Z: what it starts with that is not a
// letter — a mark, a number — is passed over, and a name in Japanese or
// Chinese is read aloud into Latin letters first: romaji for Japanese, pinyin
// for Chinese. Otherwise the marks and the numbers come before every letter,
// and kana and kanji after all of them in an order nobody reads them in.
import path from "node:path";
import { createRequire } from "node:module";
import kuromoji from "kuromoji";
import { toRomaji } from "wanakana";
import { pinyin } from "pinyin-pro";

const require = createRequire(import.meta.url);

// The dictionary Japanese is read with: a second or so to open, once, as the
// server starts. Without it a name is still put in order, unread.
const tokenizer = await new Promise((resolve) => {
  kuromoji
    .builder({ dicPath: path.join(path.dirname(require.resolve("kuromoji/package.json")), "dict") })
    .build((error, built) => {
      if (error) console.warn("[reading] no Japanese dictionary:", error.message);
      resolve(error ? null : built);
    });
});

const KANA = /[぀-ヿ]/;
const HAN = /\p{Script=Han}/u;

// Japanese, read word by word: each as the dictionary says it, and a word it
// does not know as it is written.
function romaji(text) {
  if (!tokenizer) return toRomaji(text);
  return tokenizer
    .tokenize(text)
    .map((token) => toRomaji(token.reading && token.reading !== "*" ? token.reading : token.surface_form))
    .join("");
}

// Whether somewhere is in Japan, near enough: its islands' box, which stops
// short of Taiwan, Shanghai and Korea's mainland to the west.
const inJapan = (item) =>
  item.located && item.latitude >= 24 && item.latitude <= 46 && item.longitude >= 127 && item.longitude <= 146;

const kept = new Map();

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
  let key = kept.get(id);
  if (key === undefined) {
    key = (japanese ? romaji(name) : pinyin(name, { toneType: "none", nonZh: "consecutive", v: true }))
      .replace(/^[^\p{L}]+/u, "")
      .toLowerCase();
    kept.set(id, key);
  }
  return key;
}
