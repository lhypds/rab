import { useEffect, useRef } from "react";
import ScrollArea from "../ScrollArea/index.js";
import styles from "./modal.module.css";

// The sheets that are open, innermost last. Sheets stack — a profile opens over
// a conversation and closes back onto it — so the page underneath has to stay
// locked until the last of them has gone, rather than being handed its scroll
// back by the one on top while another is still over it.
//
// A list rather than the count that used to be here, because Escape asks the
// other question about the same pile: not how many are open but which one is on
// top. The count is its length; the sheet Escape belongs to is its end.
const sheets = [];

// A sheet is over the page, not part of it, and the page should never hear about
// a gesture made inside one.
//
// It hears about them by default, and the reason is easy to miss: React sends an
// event from a portal up the *React* tree rather than the DOM one, so a drag
// inside a sheet is delivered to whatever rendered it — which on this dashboard
// is a card, inside the strip that turns the page when it is dragged sideways.
// Left alone, selecting a sentence in a sheet turned the page underneath it and
// selected nothing: the strip read the drag as a swipe and took the gesture for
// itself, preventing the default that would have drawn the selection.
//
// Every one the strip listens for is stopped here, at the overlay, which is
// after everything inside the sheet has had it and before anything outside does.
const swallow = (event) => event.stopPropagation();
const gestures = {
  onPointerDown: swallow,
  onPointerMove: swallow,
  onPointerUp: swallow,
  onPointerCancel: swallow,
  onTouchStart: swallow,
  onTouchMove: swallow,
  onTouchEnd: swallow,
  onTouchCancel: swallow,
  // The strip refuses both of these over the dashboard — a sideways drag there
  // is only ever a page turn, and a hold is a card being picked up. In a sheet
  // they are a reader dragging a link and asking for a menu, and both are theirs
  // to have.
  onDragStart: swallow,
  onContextMenu: swallow,
};

const Modal = ({
  isOpen,
  onClose,
  title,
  children,
  closeOnOverlay = false,
  wide = false,
  large = false,
  header,
  className,
  // For what scrolls under the bar, beside the scrollbar.
  contentClassName,
  // False for a sheet whose own parts scroll, each with a ScrollArea of its
  // own (the inbox: its people and the exchange): the sheet itself never does,
  // and a bar of its own would only ever be full.
  scroll = true,
}) => {
  // Read at the moment Escape is pressed rather than closed over when the sheet
  // opened: a sheet that spends part of its life refusing to close says so by
  // withholding onClose, and the composer does exactly that while it uploads.
  const close = useRef(onClose);
  close.current = onClose;
  // The layer this sheet is drawn on: as it opens, one over every sheet open
  // then, so the one opened last is over the rest wherever it stands in the
  // page — the inbox, mounted beside the top bar, opened from an item looked
  // at on a sheet further down, comes up over that sheet and not under it, as
  // it would where the order on the page decided. Counted from the sheets
  // open, not from every one ever opened, so it stays under what is drawn
  // over any sheet (the timetable's note, 1100).
  const layer = useRef(1);
  const wasOpen = useRef(false);
  if (isOpen && !wasOpen.current) layer.current = 1 + Math.max(0, ...sheets.map((each) => each.layer));
  wasOpen.current = isOpen;

  // Prevent touchmove on background
  // allow scroll on textarea/input/select but prevent on the rest of the background
  useEffect(() => {
    if (!isOpen) return;
    const isScrollable = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      const overflowY = style.overflowY;
      return (overflowY === "auto" || overflowY === "scroll") && el.scrollHeight > el.clientHeight;
    };
    const allowTags = ["TEXTAREA", "INPUT", "SELECT"];
    const handleTouchMove = (e) => {
      let el = e.target;
      while (el && el !== document.body) {
        if (allowTags.includes(el.tagName) || isScrollable(el)) {
          return; // allow scroll/touchmove on scrollable elements
        }
        el = el.parentElement;
      }
      e.preventDefault(); // prevent background scroll
    };
    // What Escape does to a sheet everywhere else, and the way out for anyone
    // whose hands are already on the keyboard — the close button is the only
    // other one, and it is a small cross in a far corner.
    //
    // Only the sheet on top hears it, so Escape over a profile opened from a
    // conversation gives the conversation back rather than clearing the pile.
    // And one press is not this sheet's to take at all: the one an input method
    // is still holding, which is a reader dismissing a candidate list — every
    // language here but English types through one, and the browser sends the
    // keydown anyway, so without this they lose the sheet along with the list.
    //
    // Listening on the document, below React's own root, is what leaves the
    // press to anything inside the sheet that has a better answer for it: a
    // field that empties itself first stops the event there and never reaches
    // this, the way the search field already does out on the pages.
    const sheet = { layer: layer.current };
    const handleKeyDown = (event) => {
      if (event.key !== "Escape") return;
      if (event.isComposing || event.keyCode === 229) return;
      if (sheets[sheets.length - 1] !== sheet) return;
      if (!close.current) return;
      event.stopPropagation();
      close.current();
    };

    sheets.push(sheet);
    document.addEventListener("touchmove", handleTouchMove, { passive: false });
    document.addEventListener("keydown", handleKeyDown);
    // The document's own scroller and nothing else. Locking <body> as well
    // would make it a scroll container of its own, and a page that has been
    // scrolled — an item's page usually has — would lose its sticky top bar
    // from under the sheet.
    document.documentElement.style.overflow = "hidden";

    return () => {
      document.removeEventListener("touchmove", handleTouchMove);
      document.removeEventListener("keydown", handleKeyDown);
      sheets.splice(sheets.indexOf(sheet), 1);
      if (sheets.length > 0) return;
      document.documentElement.style.overflow = "";
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleOverlayClick = (e) => {
    // A sheet withholding onClose is not closed from outside it either.
    if (closeOnOverlay && e.target === e.currentTarget) {
      onClose?.();
    }
  };

  const box = [styles.modal, wide ? styles.wide : "", large ? styles.large : "", className];
  return (
    <div className={styles.overlay} style={{ zIndex: 1000 + layer.current }} data-modal="" onClick={handleOverlayClick} {...gestures}>
      <div className={box.filter(Boolean).join(" ")}>
        <div className={styles.header}>
          {/* Kept, empty, while a title is still on its way where there is
              something else on the bar: it is what takes up the room, so
              without it the rest would sit mid-bar until the title came. */}
          {(title || header) && <span className={styles.title}>{title}</span>}
          {/* Whatever else belongs on the top bar of this particular sheet —
              the way through to the original, on the one that frames a page. It
              sits between the title and the close, which is where a reader
              looks for it and where it cannot be mistaken for the content. */}
          {header}
          <button className={styles.closeButton} onClick={onClose} disabled={!onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {/* The app's own scrollbar down the sheet's right edge (ScrollArea),
            there only while the sheet has more than it can show: a small
            one — a question, a confirmation — has none. The browser's is
            hidden everywhere. */}
        {scroll ? (
          <ScrollArea className={styles.scroller} contentClassName={[styles.content, contentClassName].filter(Boolean).join(" ")}>
            {children}
          </ScrollArea>
        ) : (
          <div className={[styles.content, contentClassName].filter(Boolean).join(" ")}>{children}</div>
        )}
      </div>
    </div>
  );
};

export default Modal;
