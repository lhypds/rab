import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import * as data from "./dataStore.js";
import styles from "./account.module.css";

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

// A size as it is read: KB under a megabyte, MB from there.
function sizeOf(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function timeOf(iso, lang) {
  return new Date(iso).toLocaleString(lang, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

// Everything the account has, as one zip. Packed on the server, in the
// background: the sheet may be closed meanwhile and opened again to see how
// far it has got. The newest zip stays there to be downloaded as often as is
// wanted, until the next one is finished and takes its place. And a zip put
// back (import) — the whole of it in place of what is there now, which is
// asked once more before it is done. What is under way is kept outside the
// sheet (see dataStore.js), so closing it stops nothing.
export default function AccountData({ isOpen }) {
  const { t, i18n } = useTranslation();
  const { status, download, upload, error } = useSyncExternalStore(data.subscribe, data.getState);
  // The zip picked to put back, waiting to be confirmed.
  const [picked, setPicked] = useState(null);
  const fileRef = useRef(null);

  useEffect(() => {
    if (!isOpen) {
      setPicked(null);
      return;
    }
    data.setError("");
    data.refresh();
  }, [isOpen]);

  function pick(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) {
      setPicked(null);
      data.setError("account.dataNotZip");
      return;
    }
    data.setError("");
    setPicked(file);
  }

  function confirmImport() {
    const file = picked;
    setPicked(null);
    data.importZip(file);
  }

  const packing = status?.packing ?? null;
  const latest = status?.latest ?? null;
  const downloading = download !== null;

  return (
    <div className={styles.contacts}>
      <span className="field-label">{t("account.data")}</span>
      <div className={styles.contactRow}>
        <button type="button" className={`small-button ${styles.dataButton}`} onClick={data.startPacking} disabled={!status || Boolean(packing)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 3v12" />
            <path d="M7 10l5 5 5-5" />
            <path d="M5 21h14" />
          </svg>
          {t("account.dataExport")}
        </button>
        <button type="button" className={`small-button ${styles.dataButton}`} onClick={() => fileRef.current?.click()} disabled={Boolean(upload)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 15V3" />
            <path d="M7 8l5-5 5 5" />
            <path d="M5 21h14" />
          </svg>
          {t("account.dataImport")}
        </button>
        <input ref={fileRef} type="file" accept=".zip,application/zip" hidden onChange={pick} />
      </div>

      {packing && <Progress label={t("account.dataPacking")} share={packing.share} />}

      {/* The newest zip there is, to be downloaded until the next replaces it. */}
      {latest && (
        <div className={styles.dataLatest}>
          <div className={styles.locationText}>
            <span className={styles.locationName}>{latest.name}</span>
            <span className={styles.locationWhere}>
              {sizeOf(latest.size)} · {timeOf(latest.createdAt, i18n.language)}
            </span>
          </div>
          <button type="button" className="small-button" onClick={data.downloadLatest} disabled={downloading}>
            {t("account.dataDownload")}
          </button>
        </div>
      )}
      {downloading && <Progress label={t("account.dataDownloading")} share={download} />}

      {picked && !upload && (
        <div className={styles.dataConfirm}>
          <span>{t("account.dataConfirm", { name: picked.name })}</span>
          <div className={styles.locationButtons}>
            <button type="button" className="small-button filled" onClick={confirmImport}>
              {t("account.dataImportConfirm")}
            </button>
            <button type="button" className="small-button" onClick={() => setPicked(null)}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}
      {upload && <Progress label={t(upload.kind === "upload" ? "account.dataUploading" : "account.dataImporting")} share={upload.share} />}

      <span className={styles.hint}>{t("account.dataHint")}</span>
      {error && <p className="form-message error">{t(error)}</p>}
    </div>
  );
}
