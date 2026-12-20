import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Modal, showToast } from "../../ui/index.js";
import { qrModules, qrPath } from "../../utils/qr.js";
import styles from "./code.module.css";

// An item's number, large: to read out or write down, copied with a click, and
// as a QR code to scan off the screen.
export default function CodeModal({ isOpen, onClose, code }) {
  const { t } = useTranslation();
  const modules = useMemo(() => (isOpen && code ? qrModules(code) : null), [isOpen, code]);

  // Said where it was copied; shown to be copied by hand where the browser
  // would not let it be.
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      showToast(t("item.codeCopied"), 1800);
    } catch {
      showToast(code, 4000);
    }
  }

  return (
    <Modal isOpen={isOpen} title={t("item.codeTitle")} onClose={onClose} closeOnOverlay scroll={false}>
      <div className={styles.sheet}>
        <button type="button" className={styles.code} onClick={copy}>
          {code}
        </button>
        {modules && (
          <svg
            className={styles.qr}
            viewBox={`-2 -2 ${modules.length + 4} ${modules.length + 4}`}
            shapeRendering="crispEdges"
            role="img"
            aria-label={code}
          >
            <rect x="-2" y="-2" width={modules.length + 4} height={modules.length + 4} fill="#fff" />
            <path d={qrPath(modules)} fill="#000" />
          </svg>
        )}
      </div>
    </Modal>
  );
}
