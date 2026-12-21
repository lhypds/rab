import crypto from "node:crypto";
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
// The zip is packed here, in the background, whether or not anybody is
// watching: asked for once, it goes on to the end, and what is asked
// meanwhile is how far it has got (exportStatus). Each account's newest zip is
// kept in data/exports/ — <id>.zip, with <id>.json saying what it is called,
// how big it is and when it was made — and may be downloaded as often as is
// wanted, until the next one is finished and takes its place. It holds the
// folder as <username>/…, each file stored as it is: the photographs are WebP
// and gain nothing from squeezing.

const IMPORTS_DIR = path.join(dataDir, "cache", "imports");
const EXPORTS_DIR = path.join(dataDir, "exports");
// A zip taken back is at most this big as sent, and unpacks to at most this
// much — a ceiling on a mistake, a photo library picked by accident.
export const IMPORT_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const UNPACKED_MAX_BYTES = 4 * 1024 * 1024 * 1024;
const ENTRIES_MAX = 0xffff;
// How much of a file is copied into a zip at a time.
const CHUNK_BYTES = 4 * 1024 * 1024;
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

// A zip half written when the server stopped is no zip: gone at the start.
try {
  for (const name of fs.readdirSync(EXPORTS_DIR)) {
    if (name.endsWith(".part")) fs.rmSync(path.join(EXPORTS_DIR, name), { force: true });
  }
} catch {
  // No exports yet.
}

const zipFile = (userId) => path.join(EXPORTS_DIR, `${userId}.zip`);
const aboutFile = (userId) => path.join(EXPORTS_DIR, `${userId}.json`);

// The zips being packed, by account: { done, total } in bytes of the files
// read so far and of all of them. And the accounts whose last one failed.
const packing = new Map();
const failed = new Set();

// The newest finished zip of an account — { name, size, createdAt } — or null.
function latestOf(userId) {
  try {
    const about = JSON.parse(fs.readFileSync(aboutFile(userId), "utf8"));
    if (!fs.existsSync(zipFile(userId))) return null;
    return { name: String(about.name), size: Number(about.size), createdAt: String(about.createdAt) };
  } catch {
    return null;
  }
}

// How things stand: the zip being packed and how far it has got (0 to 1), the
// newest one finished, and whether the last one asked for failed.
export function exportStatus(userId) {
  const job = packing.get(userId);
  return {
    packing: job ? { share: job.total > 0 ? Math.min(1, job.done / job.total) : 0 } : null,
    latest: latestOf(userId),
    failed: failed.has(userId),
  };
}

// The newest zip, to be sent: { path, name }, or null.
export function exportFile(userId) {
  const latest = latestOf(userId);
  return latest ? { path: zipFile(userId), name: latest.name } : null;
}

// A way to download the newest zip with the browser's own download, which
// cannot carry the session (it is a header the page adds, not a cookie): a
// ticket, put in the link — random, good for one download, and only for
// TICKET_MS. It says nothing of whose it is; what it is good for is kept here.
const TICKET_MS = 60 * 1000;
const tickets = new Map();

export function exportTicket(userId) {
  const now = Date.now();
  for (const [ticket, kept] of tickets) if (kept.expires <= now) tickets.delete(ticket);
  const ticket = crypto.randomBytes(24).toString("base64url");
  tickets.set(ticket, { userId, expires: now + TICKET_MS });
  return ticket;
}

// The account a ticket is for, and the ticket spent — or null for one that
// is not known, has been used, or is too old.
export function spendTicket(ticket) {
  const kept = tickets.get(String(ticket ?? ""));
  if (!kept) return null;
  tickets.delete(String(ticket));
  return kept.expires > Date.now() ? kept.userId : null;
}

// A new zip of the account, started — unless one is being packed already.
// Resolves at once; the packing goes on by itself.
export function startExport(userId) {
  if (packing.has(userId)) return;
  const job = { done: 0, total: 0 };
  packing.set(userId, job);
  failed.delete(userId);
  pack(userId, job)
    .catch((error) => {
      console.error(error);
      failed.add(userId);
    })
    .finally(() => packing.delete(userId));
}

async function pack(userId, job) {
  const dir = userDir(userId);
  const root = path.basename(dir);
  // Named after the account and the second it was asked for, in Unix time.
  const name = `${root}_${Math.floor(Date.now() / 1000)}.zip`;
  const files = (await filesUnder(dir)).map((file) => ({ ...file, entry: Buffer.from(`${root}/${file.name}`, "utf8") }));
  job.total = files.reduce((sum, file) => sum + file.size, 0);
  if (files.length > ENTRIES_MAX) throw new Error(`rab: too many files in ${dir} for one zip`);
  await fsp.mkdir(EXPORTS_DIR, { recursive: true });
  const partial = `${zipFile(userId)}.${process.pid}.${Date.now()}.part`;
  const out = await fsp.open(partial, "w");
  const central = [];
  let offset = 0;
  let count = 0;
  try {
    for (const file of files) {
      let input;
      try {
        input = await fsp.open(file.full, "r");
      } catch (error) {
        // Gone since the folder was read — a picture moved, a file rewritten
        // under another name: left out, as it is no longer there.
        if (error.code === "ENOENT") {
          job.done += file.size;
          continue;
        }
        throw error;
      }
      const start = offset;
      const { time, date } = dosTime(file.mtime);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6); // names in UTF-8
      local.writeUInt16LE(0, 8); // stored
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      local.writeUInt16LE(file.entry.length, 26);
      local.writeUInt16LE(0, 28);
      await out.write(Buffer.concat([local, file.entry]), 0, 30 + file.entry.length, offset);
      offset += 30 + file.entry.length;
      // Copied a piece at a time, so a big file is neither held whole nor
      // silent about how far it has got; its CRC and length, known only at
      // the end, are written into its header afterwards.
      let crc = 0;
      let length = 0;
      const chunk = Buffer.alloc(CHUNK_BYTES);
      try {
        for (;;) {
          const { bytesRead } = await input.read(chunk, 0, CHUNK_BYTES, null);
          if (bytesRead === 0) break;
          const piece = chunk.subarray(0, bytesRead);
          crc = zlib.crc32(piece, crc);
          await out.write(piece, 0, bytesRead, offset);
          offset += bytesRead;
          length += bytesRead;
          if (offset > 0xffffffff) throw new Error(`rab: ${dir} is too big for one zip`);
          job.done += bytesRead;
        }
      } finally {
        await input.close();
      }
      job.done += Math.max(0, file.size - length);
      const sizes = Buffer.alloc(12);
      sizes.writeUInt32LE(crc, 0);
      sizes.writeUInt32LE(length, 4);
      sizes.writeUInt32LE(length, 8);
      await out.write(sizes, 0, 12, start + 14);
      const header = Buffer.alloc(46);
      header.writeUInt32LE(0x02014b50, 0);
      header.writeUInt16LE(20, 4);
      header.writeUInt16LE(20, 6);
      header.writeUInt16LE(0x0800, 8);
      header.writeUInt16LE(0, 10);
      header.writeUInt16LE(time, 12);
      header.writeUInt16LE(date, 14);
      header.writeUInt32LE(crc, 16);
      header.writeUInt32LE(length, 20);
      header.writeUInt32LE(length, 24);
      header.writeUInt16LE(file.entry.length, 28);
      header.writeUInt32LE(start, 42);
      central.push(header, file.entry);
      count += 1;
    }
    const centralBytes = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(count, 8);
    end.writeUInt16LE(count, 10);
    end.writeUInt32LE(centralBytes.length, 12);
    end.writeUInt32LE(offset, 16);
    const tail = Buffer.concat([centralBytes, end]);
    await out.write(tail, 0, tail.length, offset);
    await out.close();
  } catch (error) {
    await out.close().catch(() => {});
    await fsp.rm(partial, { force: true });
    throw error;
  }
  const { size } = await fsp.stat(partial);
  // The new one takes the old one's place only now it is whole.
  await fsp.rename(partial, zipFile(userId));
  await fsp.writeFile(aboutFile(userId), `${JSON.stringify({ name, size, createdAt: new Date().toISOString() }, null, 2)}\n`);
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

// A zip made by startExport, sent back in `req`, put in the place of the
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
