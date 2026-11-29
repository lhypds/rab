// The order the home page's list is in: the newest first ("new", the order it
// comes in), the most booked, by name, or by how far each row is from where
// the reader stands — each with the way it runs when first picked, which
// pressing it again turns round. Kept by the browser, as "name:asc".
export const SORTS = { new: "desc", popular: "desc", name: "asc", distance: "asc" };

const SORT_KEY = "rab:home-sort";
// Said when the order is changed from somewhere other than its own buttons:
// the bar's "Ask AI" puts the list in the order somebody asked for.
export const SORT_EVENT = "rab:sort";

export function keptSort() {
  try {
    const [by, way] = (localStorage.getItem(SORT_KEY) ?? "").split(":");
    if (by in SORTS && (way === "asc" || way === "desc")) return { by, way };
  } catch {
    // The newest first.
  }
  return { by: "new", way: SORTS.new };
}

// Kept, and told to the list where it is standing; one put up later reads it.
export function keepSort(next) {
  try {
    localStorage.setItem(SORT_KEY, `${next.by}:${next.way}`);
  } catch {
    // The newest first next time.
  }
  window.dispatchEvent(new CustomEvent(SORT_EVENT, { detail: next }));
}

// The orders as "Ask AI" names them, each one way round.
export const ASKED_SORTS = {
  newest: { by: "new", way: "desc" },
  oldest: { by: "new", way: "asc" },
  popular: { by: "popular", way: "desc" },
  name: { by: "name", way: "asc" },
  nearest: { by: "distance", way: "asc" },
  farthest: { by: "distance", way: "desc" },
};
