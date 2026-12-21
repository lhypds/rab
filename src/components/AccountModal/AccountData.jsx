import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as api from "../../api.js";
import { showToast } from "../../ui/index.js";
import styles from "./account.module.css";

// The file a copy is saved as: the username and when it was made, in Unix
// time to the second.
const zipName = (username) => `${username}_${Math.floor(Date.now() / 1000)}.zip`;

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

function Progress({ label, share }) {
  const known = share != null;
  const percent = known ? Math.round(share * 100) : 0;
  return (
    <div className={styles.progress}>
      <div className={styles.progressText}>
        <span>{label}</span>
        {known && <span>{percent}%</span>}
      </div>
      <div className={styles.progressTrack} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={known ? percent : undefined}>
        <div className={known ? styles.progressBar : `${styles.progressBar} ${styles.progressBusy}`} style={known ? { width: `${percent}%` } : undefined} />
      </div>
    </div>
  );
}

// Everything the account has, as one zip: kept (export), and put back
// (import) — the whole of it in place of what is there now, which is asked
// once more before it is done. The page is loaded again afterwards, for
// everything on it to be what was put back. `onBusy` is told while a zip is on
// its way, for the sheet to refuse to close until it is done: closed, the
// download would be thrown away, and the upload would go on out of sight.
export default function AccountData({ isOpen, username, onBusy }) {
  const { t } = useTranslation();
  // { kind: "export" | "upload" | "import", share } while something is under way.
  const [work, setWork] = useState(null);
  // The zip picked to put back, waiting to be confirmed.
  const [picked, setPicked] = useState(null);
  const [error, setError] = useState("");
  const fileRef = useRef(null);
  const exporting = useRef(null);

  useEffect(() => {
    if (isOpen) return undefined;
    setPicked(null);
    setError("");
    return undefined;
  }, [isOpen]);

  // Closed while a download is coming: it is let go of. An upload is not —
  // once sent it is the server's to finish.
  useEffect(() => () => exporting.current?.abort(), []);

  const busy = Boolean(work);
  useEffect(() => {
    onBusy?.(busy);
  }, [busy]);

  // The page is not left while a zip is on its way either way.
  useEffect(() => {
    if (!work) return undefined;
    const stay = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [work]);

  const said = (failure, fallback) => {
    const known = {
      EXPORT_TOO_BIG: "account.dataTooBig",
      IMPORT_TOO_BIG: "account.dataTooBig",
      IMPORT_NOT_ZIP: "account.dataNotZip",
      IMPORT_EMPTY: "account.dataNotAccount",
      IMPORT_NOT_ACCOUNT: "account.dataNotAccount",
      IMPORT_OTHER_ACCOUNT: "account.dataOtherAccount",
      IMPORT_BROKEN: "account.dataBroken",
      IMPORT_BUSY: "account.dataBusy",
    }[failure.code];
    return t(known ?? fallback);
  };

  async function exportAll() {
    if (work) return;
    setError("");
    setPicked(null);
    const controller = new AbortController();
    exporting.current = controller;
    setWork({ kind: "export", share: 0 });
    try {
      const blob = await api.exportAccount((share) => setWork({ kind: "export", share }), { signal: controller.signal });
      saveBlob(blob, zipName(username));
      showToast(t("account.dataExported"), 2000);
    } catch (failure) {
      if (!controller.signal.aborted) setError(said(failure, "account.dataExportFailed"));
    } finally {
      exporting.current = null;
      setWork(null);
    }
  }

  function pick(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError("");
    if (!/\.zip$/i.test(file.name)) {
      setPicked(null);
      setError(t("account.dataNotZip"));
      return;
    }
    setPicked(file);
  }

  async function importAll() {
    if (work || !picked) return;
    setError("");
    setWork({ kind: "upload", share: 0 });
    try {
      await api.importAccount(picked, (share) => setWork(share >= 1 ? { kind: "import", share: null } : { kind: "upload", share }));
      setPicked(null);
      setWork(null);
      showToast(t("account.dataImported"), 2000);
      setTimeout(() => window.location.reload(), 800);
    } catch (failure) {
      setWork(null);
      setError(said(failure, "account.dataImportFailed"));
    }
  }

  const label = { export: t("account.dataExporting"), upload: t("account.dataUploading"), import: t("account.dataImporting") };

  return (
    <div className={styles.contacts}>
      <span className="field-label">{t("account.data")}</span>
      <div className={styles.contactRow}>
        <button type="button" className={`small-button ${styles.dataButton}`} onClick={exportAll} disabled={Boolean(work)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 3v12" />
            <path d="M7 10l5 5 5-5" />
            <path d="M5 21h14" />
          </svg>
          {t("account.dataExport")}
        </button>
        <button type="button" className={`small-button ${styles.dataButton}`} onClick={() => fileRef.current?.click()} disabled={Boolean(work)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 15V3" />
            <path d="M7 8l5-5 5 5" />
            <path d="M5 21h14" />
          </svg>
          {t("account.dataImport")}
        </button>
        <input ref={fileRef} type="file" accept=".zip,application/zip" hidden onChange={pick} />
      </div>
      {picked && !work && (
        <div className={styles.dataConfirm}>
          <span>{t("account.dataConfirm", { name: picked.name })}</span>
          <div className={styles.locationButtons}>
            <button type="button" className="small-button filled" onClick={importAll}>
              {t("account.dataImportConfirm")}
            </button>
            <button type="button" className="small-button" onClick={() => setPicked(null)}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}
      {work && <Progress label={label[work.kind]} share={work.share} />}
      <span className={styles.hint}>{t("account.dataHint")}</span>
      {error && <p className="form-message error">{error}</p>}
    </div>
  );
}
