import * as api from "../../api.js";
import i18n from "../../i18n/index.js";
import { showToast } from "../../ui/index.js";

// What is under way with the account's zip, kept here rather than in the
// sheet that shows it (AccountData): the sheet can be closed and opened again
// and nothing stops — the packing goes on on the server, the download and the
// upload go on in the page — and opened again it shows where they have got.
//
//   status    what the server says: { packing: { share } | null, latest, failed }
//   download  the share of the newest zip downloaded so far, or null
//   upload    { kind: "upload" | "import", share } while a zip is being put back
//   error     the i18n key of what last went wrong, or ""

let state = { status: null, download: null, upload: null, error: "" };
const listeners = new Set();

function set(patch) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const getState = () => state;

const FAULTS = {
  EXPORT_NONE: "account.dataNone",
  IMPORT_TOO_BIG: "account.dataTooBig",
  IMPORT_NOT_ZIP: "account.dataNotZip",
  IMPORT_EMPTY: "account.dataNotAccount",
  IMPORT_NOT_ACCOUNT: "account.dataNotAccount",
  IMPORT_OTHER_ACCOUNT: "account.dataOtherAccount",
  IMPORT_BROKEN: "account.dataBroken",
  IMPORT_BUSY: "account.dataBusy",
};
const faultOf = (failure, fallback) => FAULTS[failure?.code] ?? fallback;

export const setError = (error) => set({ error });

// How often a zip being packed is asked after.
const POLL_MS = 700;
let polling = null;

function heard(status) {
  const was = state.status?.packing;
  set({ status });
  if (was && !status.packing) {
    if (status.failed) set({ error: "account.dataExportFailed" });
    else showToast(i18n.t("account.dataPacked"), 2000);
  }
  clearTimeout(polling);
  polling = status.packing ? setTimeout(refresh, POLL_MS) : null;
}

// What the server says now — asked when the sheet is opened, and over and
// over while a zip is being packed.
export async function refresh() {
  try {
    heard(await api.getExport());
  } catch {
    // Asked again the next time round, if a zip is being packed.
    if (state.status?.packing) polling = setTimeout(refresh, POLL_MS * 3);
  }
}

// A new zip, asked for.
export async function startPacking() {
  if (state.status?.packing) return;
  set({ error: "" });
  try {
    heard(await api.startExport());
  } catch (failure) {
    set({ error: faultOf(failure, "account.dataExportFailed") });
  }
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// The newest zip, downloaded and saved under the name it was made with.
export async function downloadLatest() {
  const latest = state.status?.latest;
  if (state.download !== null || !latest) return;
  set({ download: 0, error: "" });
  try {
    const blob = await api.downloadExport((share) => set({ download: share }));
    saveBlob(blob, latest.name);
  } catch (failure) {
    set({ error: faultOf(failure, "account.dataDownloadFailed") });
    refresh();
  } finally {
    set({ download: null });
  }
}

// A zip put back in place of everything the account has; the page is loaded
// again once it is, for everything on it to be what was put back.
export async function importZip(file) {
  if (state.upload) return;
  set({ upload: { kind: "upload", share: 0 }, error: "" });
  try {
    await api.importAccount(file, (share) => set({ upload: share >= 1 ? { kind: "import", share: null } : { kind: "upload", share } }));
    set({ upload: null });
    showToast(i18n.t("account.dataImported"), 2000);
    setTimeout(() => window.location.reload(), 800);
  } catch (failure) {
    set({ upload: null, error: faultOf(failure, "account.dataImportFailed") });
  }
}

// The page is not left while a zip is on its way from it or to it: leaving
// would end the download or the upload. (The packing is the server's, and
// goes on whatever the page does.)
window.addEventListener("beforeunload", (event) => {
  if (state.download === null && !state.upload) return;
  event.preventDefault();
  event.returnValue = "";
});
