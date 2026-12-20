/**
 * The Back button (Android, a mouse's back button) through the browser history: every screen the
 * user opens and every open dialog has an entry. Back closes the top dialog first, then returns
 * to the screens opened before; on the first screen it leaves the app as usual.
 *
 * Each entry records the screen and how many dialogs were open (`state.moneyNav`). A dialog
 * closed some other way (Esc, a button) only rewrites the current entry; the entry it leaves
 * below looks like the one under it and is skipped when Back reaches it.
 */

interface Entry {
  view: unknown;
  /** Dialogs open at this entry. */
  modals: number;
  /** Position in our entries (0 = the one the app started on). */
  i: number;
}

const KEY = "moneyNav";

let view: unknown = null;
let index = 0;
/** Close functions of the open dialogs, innermost last. */
const modals: (() => void)[] = [];
let onView: ((view: unknown) => void) | null = null;

/** Screens compare without their nonce (it only remounts a screen opened again). */
const keyOf = (v: unknown) => JSON.stringify(v, (k, x) => (k === "nonce" ? undefined : x));

function write(push: boolean) {
  const entry: Entry = { view, modals: modals.length, i: index };
  const state = { ...(history.state as object | null), [KEY]: entry };
  if (push) history.pushState(state, "");
  else history.replaceState(state, "");
}

/** The screen shown when the app (or a database) opens: it takes over the current entry. */
export function startViews(v: unknown): void {
  view = v;
  index = (history.state as { [KEY]?: Entry } | null)?.[KEY]?.i ?? 0;
  write(false);
}

/** The user opened a screen: a new entry, unless it is the screen already shown. */
export function pushView(v: unknown): void {
  const same = keyOf(v) === keyOf(view);
  view = v;
  if (!same) index++;
  write(!same);
}

/** Called with the screen Back (or Forward) returned to. Returns the unsubscribe function. */
export function onHistoryView(fn: (view: unknown) => void): () => void {
  onView = fn;
  return () => {
    if (onView === fn) onView = null;
  };
}

/** A dialog opened: an entry of its own. Returns the function to call when it closes. */
export function pushModal(close: () => void): () => void {
  modals.push(close);
  index++;
  write(true);
  return () => {
    const at = modals.indexOf(close);
    if (at < 0) return;
    modals.splice(at, 1);
    write(false);
  };
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", (e) => {
    const s = (e.state as { [KEY]?: Entry } | null)?.[KEY];
    if (!s) return;
    index = s.i;
    if (s.modals < modals.length) {
      // Back from a dialog's entry: the top dialog closes (its close rewrites this entry).
      modals[modals.length - 1]();
    } else if (keyOf(s.view) !== keyOf(view)) {
      view = s.view;
      onView?.(s.view);
    } else if (s.i > 0) {
      // Left behind by a dialog closed with a button: nothing to show, go on back.
      history.back();
    }
  });
}
