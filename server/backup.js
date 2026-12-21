import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { Unzip, UnzipInflate } from "fflate";
import { dataDir, userDir } from "./files.js";

// An account's whole folder, data/users/<username>/ (see files.js), as one zip
// to keep — and such a zip put back in its place. Everything the account has
// is in that folder, so the copy is the folder and nothing else.
//
// The zip holds the folder as <username>/…, each file stored as it is: the
// photographs are WebP and gain nothing from squeezing, and a zip of stored
// files is a size known before the first byte is written, which is what lets
// the browser say how far along the download is.

const IMPORTS_DIR = path.join(dataDir, "cache", "imports");
// A zip taken back is at most this big as sent, and unpacks to at most this
// much — a ceiling on a mistake, a photo library picked by accident.
export const IMPORT_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const UNPACKED_MAX_BYTES = 4 * 1024 * 1024 * 1024;
const ENTRIES_MAX = 0xffff;
const USER_FILE = "user.json";

// Every file under `dir`, as [relative path with "/", full path, size, mtime].
async function filesUnder(dir) {
  const found = [];
  async function walk(at, prefix) {
    for (const entry of await fsp.readdir(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(full, name);
      else if (entry.isFile()) {
        const stat = await fsp.stat(full);
        found.push({ name, full, size: stat.size, mtime: stat.mtime });
      }
    }
  }
  await walk(dir, "");
  return found.sort((a, b) => (a.name < b.name ? -1 : 1));
}

function dosTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

// The account's folder, written to `res` as a zip as it is read. The length
// is said first (Content-Length), so the browser can show its progress.
export async function sendAccountZip(userId, res) {
  const dir = userDir(userId);
  const root = path.basename(dir);
  const files = (await filesUnder(dir)).map((file) => ({ ...file, entry: Buffer.from(`${root}/${file.name}`, "utf8") }));
  let total = 22;
  for (const file of files) total += 30 + 46 + file.entry.length * 2 + file.size;
  if (files.length > ENTRIES_MAX || total > 0xffffffff) {
    return res.status(413).json({ error: "Too much to put in one zip", code: "EXPORT_TOO_BIG" });
  }
  res.status(200);
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Length", String(total));
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(root)}.zip`);

  const write = (bytes) =>
    new Promise((resolve, reject) => {
      if (res.destroyed) return reject(new Error("closed"));
      if (res.write(bytes)) return resolve();
      const done = () => {
        res.off("close", closed);
        resolve();
      };
      const closed = () => {
        res.off("drain", done);
        reject(new Error("closed"));
      };
      res.once("drain", done);
      res.once("close", closed);
    });

  const central = [];
  let offset = 0;
  try {
    for (const file of files) {
      const data = await fsp.readFile(file.full);
      // Changed since it was measured: the length said would be a lie, so the
      // download is cut short rather than handed over broken.
      if (data.length !== file.size) throw new Error(`${file.full} changed while it was being sent`);
      const crc = zlib.crc32(data);
      const { time, date } = dosTime(file.mtime);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6); // names in UTF-8
      local.writeUInt16LE(0, 8); // stored
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(data.length, 18);
      local.writeUInt32LE(data.length, 22);
      local.writeUInt16LE(file.entry.length, 26);
      local.writeUInt16LE(0, 28);
      const header = Buffer.alloc(46);
      header.writeUInt32LE(0x02014b50, 0);
      header.writeUInt16LE(20, 4);
      header.writeUInt16LE(20, 6);
      header.writeUInt16LE(0x0800, 8);
      header.writeUInt16LE(0, 10);
      header.writeUInt16LE(time, 12);
      header.writeUInt16LE(date, 14);
      header.writeUInt32LE(crc, 16);
      header.writeUInt32LE(data.length, 20);
      header.writeUInt32LE(data.length, 24);
      header.writeUInt16LE(file.entry.length, 28);
      header.writeUInt32LE(offset, 42);
      central.push(header, file.entry);
      await write(Buffer.concat([local, file.entry]));
      await write(data);
      offset += 30 + file.entry.length + data.length;
    }
    const centralBytes = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(centralBytes.length, 12);
    end.writeUInt32LE(offset, 16);
    await write(Buffer.concat([centralBytes, end]));
    res.end();
  } catch (error) {
    if (error.message !== "closed") console.error(error);
    res.destroy();
  }
}

// A name in the zip as the pieces of a path inside the folder, or null for
// one that is passed over: a folder's own entry, the Finder's leavings, and
// anything that would reach outside.
function piecesOf(name) {
  if (!name || name.endsWith("/") || /[\\\0]/.test(name)) return null;
  const pieces = name.split("/");
  if (pieces.some((piece) => piece === "" || piece === "." || piece === "..")) return null;
  if (pieces.some((piece) => piece === "__MACOSX" || piece === ".DS_Store" || piece.startsWith("._"))) return null;
  return pieces;
}

function fault(status, error, code) {
  return Object.assign(new Error(error), { status, code });
}

// A zip sent in `req`, unpacked as it arrives into a folder of its own under
// data/cache/imports/. Resolves to that folder, or rejects with what was wrong.
function unpack(req, into) {
  return new Promise((resolve, reject) => {
    let failed = null;
    let sent = 0;
    let unpacked = 0;
    let entries = 0;
    const open = new Set();
    const fail = (error) => {
      if (failed) return;
      failed = error;
      for (const fd of open) fs.closeSync(fd);
      open.clear();
    };
    const unzip = new Unzip();
    unzip.register(UnzipInflate);
    unzip.onfile = (file) => {
      if (failed) return;
      const pieces = piecesOf(file.name);
      if (!pieces) return;
      entries += 1;
      if (entries > ENTRIES_MAX) return fail(fault(413, "Too many files in the zip", "IMPORT_TOO_BIG"));
      const target = path.join(into, ...pieces);
      let fd = null;
      file.ondata = (error, chunk, final) => {
        if (failed) return;
        try {
          if (error) throw fault(400, "The zip could not be read", "IMPORT_NOT_ZIP");
          if (fd === null) {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fd = fs.openSync(target, "w");
            open.add(fd);
          }
          unpacked += chunk.length;
          if (unpacked > UNPACKED_MAX_BYTES) throw fault(413, "The zip is too big", "IMPORT_TOO_BIG");
          if (chunk.length) fs.writeSync(fd, chunk);
          if (final) {
            fs.closeSync(fd);
            open.delete(fd);
          }
        } catch (caught) {
          fail(caught.status ? caught : fault(400, "The zip could not be read", "IMPORT_NOT_ZIP"));
        }
      };
      try {
        file.start();
      } catch {
        fail(fault(400, "The zip uses a kind of compression that cannot be read", "IMPORT_NOT_ZIP"));
      }
    };
    req.on("data", (chunk) => {
      if (failed) return;
      sent += chunk.length;
      if (sent > IMPORT_MAX_BYTES) return fail(fault(413, "The zip is too big", "IMPORT_TOO_BIG"));
      try {
        unzip.push(chunk);
      } catch {
        fail(fault(400, "The zip could not be read", "IMPORT_NOT_ZIP"));
      }
    });
    let ended = false;
    req.on("end", () => {
      ended = true;
      if (!failed) {
        try {
          unzip.push(new Uint8Array(0), true);
        } catch {
          fail(fault(400, "The zip could not be read", "IMPORT_NOT_ZIP"));
        }
      }
      for (const fd of open) fs.closeSync(fd);
      if (failed) reject(failed);
      else if (entries === 0) reject(fault(400, "The zip is empty", "IMPORT_EMPTY"));
      else resolve();
    });
    // Cut off before the end: nothing more is coming.
    req.on("close", () => {
      if (ended) return;
      fail(fault(400, "The upload was cut short", "IMPORT_CUT"));
      reject(failed);
    });
  });
}

// Where in what was unpacked the account's folder is: at the top, or in the
// one folder there (as the zip this server makes has it, <username>/).
async function accountRoot(dir) {
  if (fs.existsSync(path.join(dir, USER_FILE))) return dir;
  const top = (await fsp.readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory());
  if (top.length === 1 && fs.existsSync(path.join(dir, top[0].name, USER_FILE))) return path.join(dir, top[0].name);
  throw fault(400, "That zip is not a copy of an account", "IMPORT_NOT_ACCOUNT");
}

// The item folders in a copy whose items are somebody else's by now — given
// away, or made everybody's since the copy was made — are left out of it:
// the item is where it went, not taken back.
function dropOthers(root, userId, ownerOf) {
  for (const where of [["items"], ["spots"], ["deleted", "items"], ["deleted", "spots"]]) {
    const dir = path.join(root, ...where);
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const owner = ownerOf(name);
      if (owner !== null && owner !== userId) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    }
  }
}

const importing = new Set();

// A zip made by sendAccountZip, sent back in `req`, put in the place of the
// account's folder as it is now. It has to be a copy of this same account —
// its user.json says the same id — and the account keeps the password and the
// address it has now. Everything the server holds of the account is read
// again from the folder (`reload`); should that fail, the folder that was
// there is put back.
export async function receiveAccountZip(userId, req, { ownerOf, reload }) {
  if (importing.has(userId)) throw fault(409, "A zip is already being taken in", "IMPORT_BUSY");
  importing.add(userId);
  const stamp = `${userId}-${Date.now()}`;
  const unpacked = path.join(IMPORTS_DIR, `${stamp}-new`);
  const kept = path.join(IMPORTS_DIR, `${stamp}-old`);
  try {
    await fsp.mkdir(unpacked, { recursive: true });
    await unpack(req, unpacked);
    const root = await accountRoot(unpacked);
    let record;
    try {
      record = JSON.parse(await fsp.readFile(path.join(root, USER_FILE), "utf8"));
    } catch {
      throw fault(400, "That zip is not a copy of an account", "IMPORT_NOT_ACCOUNT");
    }
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw fault(400, "That zip is not a copy of an account", "IMPORT_NOT_ACCOUNT");
    }
    if (Number(record.id) !== userId) throw fault(400, "That zip is a copy of another account", "IMPORT_OTHER_ACCOUNT");
    const dir = userDir(userId);
    const now = JSON.parse(await fsp.readFile(path.join(dir, USER_FILE), "utf8"));
    const merged = { ...record, id: userId };
    for (const key of ["password", "email"]) {
      if (now[key] === undefined) delete merged[key];
      else merged[key] = now[key];
    }
    await fsp.writeFile(path.join(root, USER_FILE), `${JSON.stringify(merged, null, 2)}\n`);
    dropOthers(root, userId, ownerOf);

    await fsp.rename(dir, kept);
    try {
      await fsp.rename(root, dir);
      reload(userId);
    } catch (error) {
      // The folder that was there, put back — and only then is anything let go of.
      console.error(error);
      await fsp.rm(dir, { recursive: true, force: true });
      await fsp.rename(kept, dir);
      reload(userId);
      throw fault(400, "What is in that zip could not be read", "IMPORT_BROKEN");
    }
    await fsp.rm(kept, { recursive: true, force: true }).catch(() => {});
  } finally {
    importing.delete(userId);
    await fsp.rm(unpacked, { recursive: true, force: true }).catch(() => {});
  }
}
