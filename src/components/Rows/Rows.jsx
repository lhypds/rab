import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as api from "../../api.js";
import { ActionButton, Link, Modal, TextArea, showToast } from "../../ui/index.js";
import { bookingEnded, bookingWhen, canCancel, cancelLine } from "../../utils/bookings.js";
import { formatPrice, formatUsername, priceLine } from "../../utils/format.js";
import { iconParts, markOf } from "../../utils/categoryIcons.js";
import { sortLabel } from "../../utils/categories.js";
import { itemPath } from "../../utils/spots.js";
import { PIN_PATH } from "../../utils/mapbox.js";
import CategoryIcon from "../CategoryIcon/index.js";
import ReviewModal from "../ReviewModal/index.js";
import UserName, { dotted } from "../UserName/index.js";

// A press held still on a row or a card: what picks it, where a list lets
// several be picked (`onHold`). Half a second without the pointer moving off
// is a hold; the press that ends it is then not also a press on the link, and
// the menu a held finger would bring up over a link is not brought up.
// Nothing at all where there is no `onHold`.
const HOLD_MS = 500;
const HOLD_SLACK = 8;

function useHold(onHold) {
  const held = useRef({ timer: null, x: 0, y: 0, fired: false, touch: false });
  if (!onHold) return {};
  const drop = () => {
    clearTimeout(held.current.timer);
    held.current.timer = null;
  };
  return {
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      drop();
      held.current.fired = false;
      held.current.touch = event.pointerType !== "mouse";
      held.current.x = event.clientX;
      held.current.y = event.clientY;
      held.current.timer = setTimeout(() => {
        held.current.timer = null;
        held.current.fired = true;
        onHold();
      }, HOLD_MS);
    },
    onPointerMove: (event) => {
      if (held.current.timer && Math.hypot(event.clientX - held.current.x, event.clientY - held.current.y) > HOLD_SLACK) drop();
    },
    onPointerUp: drop,
    onPointerCancel: drop,
    onPointerLeave: drop,
    // The press a hold ends with is the hold's, not the link's.
    onClickCapture: (event) => {
      if (!held.current.fired) return;
      held.current.fired = false;
      event.preventDefault();
      event.stopPropagation();
    },
    onContextMenu: (event) => {
      if (held.current.touch && (held.current.timer || held.current.fired)) event.preventDefault();
    },
  };
}

// One item in a list: its picture, its name, what a day of it costs and where
// it is. The whole row is the way to its page. In the owner's own list the row
// also says, at the right, that the item is published; one that is not says
// nothing.
//
// Beside a map the row can be made to point at the item's pin first: `onPress`
// is asked before the row goes to the page, and keeps it from going by calling
// preventDefault; `onPoint` is told when the pointer comes onto the row (true)
// and leaves it (false); `chosen` marks the row whose pin is the one picked.
// Away from a map, `pin` has the row say that the item stands on one.
//
// With `onDrag` the row can be picked up and carried — to a category, in the
// lists (see MapView): it is told when the carrying starts, with the event,
// and when it ends, with nothing.
//
// Where several can be picked at once (the owner's own list), `onHold` is
// told of a press held on the row, and `picked` marks the row as one of them.
export function ItemRow({ item, showOwner = false, showPublished = false, onPress, onPoint, onDrag, chosen = false, pin = false, picked = false, onHold, current = false }) {
  const { t, i18n } = useTranslation();
  const hold = useHold(onHold);
  const meta = [
    priceLine(item, i18n.language, t),
    sortLabel(item, t),
    // Its rating, once somebody has rated it.
    item.rating?.count > 0 && `★ ${item.rating.average.toFixed(1)} (${item.rating.count})`,
    item.place || item.region?.name,
    showOwner && item.owner ? <UserName name={item.owner} inside /> : null,
  ];
  return (
    <li
      className={["row-item", chosen && "row-chosen", picked && "row-picked", current && "row-current", onHold && "holdable"].filter(Boolean).join(" ")}
      data-cursor={current || undefined}
      aria-selected={onHold ? picked : undefined}
      {...hold}
      onMouseEnter={onPoint && (() => onPoint(true))}
      onMouseLeave={onPoint && (() => onPoint(false))}
      draggable={onDrag ? true : undefined}
      onDragStart={onDrag}
      onDragEnd={onDrag && (() => onDrag(null))}
    >
      <div className="row">
        {/* `back`: the item's page was come to from a list, and its way back
            is to that list (see Header). */}
        <Link className="row-copy" to={itemPath(item)} state={{ back: true }} draggable={false} onClick={onPress}>
          {item.thumb && <img className="row-thumb" src={item.thumb} alt="" width="40" height="40" loading="lazy" draggable={false} />}
          <span className="row-lines">
            {/* A few words for what it is, where it says, after its name. */}
            <strong>
              {item.title}
              {item.what && <span className="row-what">{item.what}</span>}
            </strong>
            <span className="row-meta">{dotted(meta)}</span>
          </span>
        </Link>
        <span className="row-side">
          {/* A spot's count of items over its pin, the two in a column as
              wide as the wider of them and each centred in it. */}
          <span className="row-marker">
            {/* A spot says how many items are on it — nothing where there are none. */}
            {item.spot && item.count > 0 && <span className="row-count">{t("spot.count", { count: item.count })}</span>}
            {pin && item.located && (
              <svg className="row-pin" viewBox="0 0 24 21.6" role="img" aria-label={t("header.pinned")}>
                <path d={PIN_PATH} />
                {/* The category's mark in the pin's head, placed as it is in a
                    pin on the map (see pinElement in MapView). */}
                <g className="row-pin-glyph" transform="translate(12 10) scale(0.4) translate(-12 -12)">
                  {iconParts(markOf(item)).map((part, index) =>
                    typeof part === "string" ? (
                      // A drawing's parts are in a fixed order and have no other identity.
                      // eslint-disable-next-line react/no-array-index-key
                      <path key={index} d={part} />
                    ) : (
                      // eslint-disable-next-line react/no-array-index-key
                      <circle key={index} cx={part[0]} cy={part[1]} r={part[2]} />
                    ),
                  )}
                </g>
              </svg>
            )}
          </span>
          {showPublished && item.active && <span className="status">{t("item.published")}</span>}
          {item.pending > 0 && (
            <span className="status status-pending">{t("booking.waiting", { count: item.pending })}</span>
          )}
        </span>
      </div>
    </li>
  );
}

// One item as a card in a grid: its photograph over its name and what it
// costs, the whole card the way to its page. `showPublished` and `onPress` as
// on a row, and `picked` and `onHold` too. `whole` shows all of the
// photograph in a square: the room it leaves at its sides is the photograph
// again, blurred — or, for a cut-out on a colour of its own, that colour.
export function ItemCard({ item, showPublished = false, onPress, picked = false, onHold, current = false, whole = false }) {
  const { t, i18n } = useTranslation();
  const photo = item.images?.[0]?.thumb ?? item.thumb ?? null;
  const backdrop = item.images?.[0]?.backdrop ?? null;
  const hold = useHold(onHold);
  return (
    <li className={["item-card", picked && "item-card-picked", current && "item-card-current", onHold && "holdable"].filter(Boolean).join(" ")} data-cursor={current || undefined} aria-selected={onHold ? picked : undefined} {...hold}>
      <Link className="item-card-link" to={itemPath(item)} state={{ back: true }} onClick={onPress}>
        <span className={whole ? "item-card-photo item-card-photo-whole" : "item-card-photo"} style={whole && backdrop ? { background: backdrop } : undefined}>
          {photo && whole && !backdrop && <img className="item-card-photo-blur" src={photo} alt="" loading="lazy" aria-hidden="true" />}
          {photo ? <img src={photo} alt="" loading="lazy" /> : <CategoryIcon category={markOf(item)} />}
        </span>
        <span className="item-card-lines">
          <strong>{item.title}</strong>
          <span className="item-card-meta">{dotted([priceLine(item, i18n.language, t), sortLabel(item, t)])}</span>
          {showPublished && item.active && <span className="status">{t("item.published")}</span>}
        </span>
      </Link>
    </li>
  );
}

// One booking, and what can be done about it by whoever is reading the row:
// the owner answers a request, and either side can back out of one that is
// still standing.
//
// `about` says what the row leads with. In a list across items it is the item;
// on the item's own page that would be the same name on every row, so there it
// is the dates.
export function BookingRow({ booking, about = "item", editTotal = false, onChange, onMessage }) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  // The sheet for asking the owner to call the booking off, where its rule no
  // longer lets whoever made it do that themselves — and the word about why.
  const [asking, setAsking] = useState(false);
  const [why, setWhy] = useState("");
  // The sheet for rating the other side, once the booking is complete and
  // until the reader has: the same one that opens by itself (see ReviewPrompt),
  // here for whoever put it off.
  const [rating, setRating] = useState(false);
  const rateable = bookingEnded(booking) && !booking.reviewed;
  const dates = bookingWhen(booking, i18n.language);
  // The sheet for saying what it actually came to (`editTotal`, the owner's
  // list of what is booked), and the figure being typed into it.
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState("");
  // What it was priced at — struck through, where its owner has since said
  // it actually came to something else, which then stands after it.
  const priced = formatPrice(booking.total, booking.currency, i18n.language);
  const actual = booking.actualTotal != null && booking.actualTotal !== booking.total;
  const canEditTotal = editTotal && booking.owned && booking.status === "confirmed";
  const total =
    priced || actual || canEditTotal ? (
      <span className="row-total">
        {actual ? (
          <>
            {priced && <s>{priced}</s>}
            {priced && " "}
            {formatPrice(booking.actualTotal, booking.currency, i18n.language)}
          </>
        ) : (
          priced
        )}
        {canEditTotal && (
          <button
            type="button"
            className="row-edit"
            aria-label={t("booking.editTotal")}
            title={t("booking.editTotal")}
            onClick={() => {
              setAmount(String(booking.actualTotal ?? booking.total ?? ""));
              setEditing(true);
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 20l1-5L16 4l4 4L9 19z" />
              <path d="M14 6l4 4" />
            </svg>
          </button>
        )}
      </span>
    ) : null;
  // Who is at the other end of it, from where the reader stands.
  // A record, written down by the owner, has nobody at the other end.
  const other = booking.record ? null : booking.owned ? booking.renter : booking.owner;
  const open = booking.status === "pending" || booking.status === "confirmed";

  async function set(status) {
    if (busy) return;
    setBusy(true);
    try {
      const data = await api.setBookingStatus(booking.id, status);
      onChange?.(data.booking);
    } catch (error) {
      const said = { DAYS_UNAVAILABLE: t("booking.clash"), CANCEL_NOT_ALLOWED: t("cancel.none"), CANCEL_TOO_LATE: t("cancel.late") };
      showToast(said[error.code] ?? error.message, 2400);
    } finally {
      setBusy(false);
    }
  }

  // Whether the reader can call it off themselves: the owner always, and
  // whoever made it by the rule it was made under.
  const free = booking.owned || canCancel(booking);

  // What is done about a booking other than changing where it stands: asking
  // to be let out of it, and the owner's no to that.
  async function send(work) {
    if (busy) return;
    setBusy(true);
    try {
      const data = await work();
      onChange?.(data.booking);
      setAsking(false);
      setWhy("");
      setEditing(false);
    } catch (error) {
      showToast(error.message, 2400);
    } finally {
      setBusy(false);
    }
  }

  const title = about === "item" ? booking.itemTitle : dates;
  const Copy = about === "item" ? Link : "div";
  const meta =
    about === "item"
      ? [dates, total, other && <UserName name={other} inside />]
      : [total, booking.owned && other ? <UserName name={other} /> : null, booking.note];

  return (
    <li className="row-item">
      <div className="row">
        {/* A way to the item's page from a list across items; on that page
            itself the row has nowhere to lead and is only read. */}
        <Copy {...(about === "item" ? { className: "row-copy", to: `/i/${booking.itemId}`, state: { back: true }, draggable: false } : { className: "row-copy row-plain" })}>
          {about === "item" && booking.itemThumb && (
            <img className="row-thumb" src={booking.itemThumb} alt="" width="40" height="40" loading="lazy" draggable={false} />
          )}
          <span className="row-lines">
            <strong>{title}</strong>
            <span className="row-meta">{dotted(meta)}</span>
            {about === "item" && booking.note && <span className="row-meta">{booking.note}</span>}
          </span>
        </Copy>
        <span className="row-side">
          {/* Whoever made it has asked to be let out of it, and the owner has
              not answered yet: said on both sides' rows, on the one line with
              what the booking still is, and after it. */}
          <span className="row-statuses">
            <span className={`status status-${booking.status}`}>{t(`booking.status.${booking.status}`)}</span>
            {booking.record && <span className="status status-off">{t("booking.recordTag")}</span>}
            {booking.cancelRequested && <span className="status status-pending">{t("cancel.asked")}</span>}
          </span>
          <span className="row-actions">
            {booking.owned && booking.status === "pending" && (
              <>
                <ActionButton tooltip={t("booking.accept")} tooltipRight onClick={() => set("confirmed")} disabled={busy}>
                  <svg viewBox="0 0 24 24">
                    <path d="m5 12.5 4.5 4.5L19 7.5" />
                  </svg>
                </ActionButton>
                <ActionButton tooltip={t("booking.decline")} tooltipRight onClick={() => set("declined")} disabled={busy}>
                  <svg viewBox="0 0 24 24">
                    <path d="M6 6l12 12M18 6 6 18" />
                  </svg>
                </ActionButton>
              </>
            )}
            {/* The owner's no to being asked to call it off. Their yes is the
                cancel button beside it, which is theirs to press anyway. */}
            {booking.owned && booking.cancelRequested && (
              <ActionButton tooltip={t("cancel.refuse")} tooltipRight onClick={() => send(() => api.refuseCancel(booking.id))} disabled={busy}>
                <svg viewBox="0 0 24 24">
                  <path d="M4 12h16" />
                </svg>
              </ActionButton>
            )}
            {open && !(booking.owned && booking.status === "pending") && (
              // Whoever made the booking calls it off by its rule. Past what
              // the rule allows, the same button opens a sheet for asking the
              // owner instead — once: while an asking stands, it is off.
              <ActionButton
                tooltip={free ? (booking.owned && booking.cancelRequested ? t("cancel.agree") : t("booking.cancel")) : booking.cancelRequested ? t("cancel.asked") : t("cancel.ask")}
                tooltipRight
                onClick={() => (free ? set("cancelled") : setAsking(true))}
                disabled={busy || (!free && booking.cancelRequested)}
              >
                <svg viewBox="0 0 24 24">
                  <path d="M6 6l12 12M18 6 6 18" />
                </svg>
              </ActionButton>
            )}
            {rateable && other && (
              <ActionButton tooltip={t("review.rate", { name: formatUsername(other) })} tooltipRight onClick={() => setRating(true)}>
                <svg viewBox="0 0 24 24">
                  <path d="m12 4 2.5 5.2 5.5.8-4 4 1 5.6-5-2.7-5 2.7 1-5.6-4-4 5.5-.8z" />
                </svg>
              </ActionButton>
            )}
            {onMessage && other && (
              <ActionButton
                tooltip={t("messages.write", { name: formatUsername(other) })}
                tooltipRight
                onClick={() => onMessage(other)}
              >
                <svg viewBox="0 0 24 24">
                  <path d="M3 6h18v12H3z" />
                  <path d="m3 7 9 6 9-6" />
                </svg>
              </ActionButton>
            )}
          </span>
        </span>
      </div>
      {/* Past what its rule allows, a booking is not called off by whoever
          made it: they ask the owner to, here, with a word about why. The
          owner is told in their messages and answers on their own row. */}
      <Modal isOpen={asking} title={t("cancel.askTitle")} onClose={busy ? undefined : () => setAsking(false)} closeOnOverlay>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            send(() => api.askToCancel(booking.id, why.trim()));
          }}
        >
          <div className="field">
            <p className="part-note">{cancelLine(booking.cancel, t)}</p>
            <p className="part-note">{t("cancel.askExplain", { name: formatUsername(booking.owner) })}</p>
            <TextArea
              className="text-area"
              value={why}
              onChange={(event) => setWhy(event.target.value)}
              placeholder={t("cancel.askPlaceholder")}
              maxLength={500}
              rows={3}
              minHeight={72}
            />
          </div>
          <div className="modal-actions">
            <button type="button" className="outline-button" onClick={() => setAsking(false)} disabled={busy}>
              {t("common.cancel")}
            </button>
            <button type="submit" className="primary-button" disabled={busy}>
              {t("cancel.askSend")}
            </button>
          </div>
        </form>
      </Modal>
      {/* What it actually came to: a figure, or nothing to go back to what
          it was priced at. */}
      <Modal isOpen={editing} title={t("booking.editTotal")} onClose={busy ? undefined : () => setEditing(false)} closeOnOverlay>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const typed = amount.trim();
            send(() => api.setActualTotal(booking.id, typed === "" ? null : Number(typed)));
          }}
        >
          <div className="field">
            {priced && <p className="part-note">{t("booking.pricedAt", { price: priced })}</p>}
            <input
              type="number"
              className="text-input mono"
              value={amount}
              min={0}
              step="any"
              inputMode="decimal"
              aria-label={t("booking.actualTotal")}
              placeholder={t("booking.actualTotal")}
              onChange={(event) => setAmount(event.target.value)}
              autoFocus
            />
            <p className="part-note">{t("booking.actualTotalNote")}</p>
          </div>
          <div className="modal-actions">
            <button type="button" className="outline-button" onClick={() => setEditing(false)} disabled={busy}>
              {t("common.cancel")}
            </button>
            <button type="submit" className="primary-button" disabled={busy}>
              {t("common.save")}
            </button>
          </div>
        </form>
      </Modal>
      <ReviewModal
        booking={rating ? booking : null}
        onClose={() => setRating(false)}
        onDone={(rated) => {
          setRating(false);
          onChange?.(rated);
        }}
      />
    </li>
  );
}
