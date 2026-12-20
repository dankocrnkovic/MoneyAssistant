import { useSyncExternalStore } from "react";

/**
 * Phone-sized screen (docs/07-android.md, phase 1). Keep in step with the
 * `@media (max-width: 700px)` blocks in styles.css: below it the app has a bottom navigation
 * bar, the register is a list of cards and dialogs fill the screen.
 */
export const NARROW_QUERY = "(max-width: 700px)";

const mq = typeof window !== "undefined" ? window.matchMedia(NARROW_QUERY) : null;

export function isNarrow(): boolean {
  return mq?.matches ?? false;
}

const subscribe = (onChange: () => void) => {
  mq?.addEventListener("change", onChange);
  return () => mq?.removeEventListener("change", onChange);
};

/** Whether the window is phone-sized; follows the window as it is resized. */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribe, isNarrow, () => false);
}

/**
 * On a phone the on-screen keyboard takes half the screen: the focused field is scrolled back
 * into view once the keyboard is up (the viewport has shrunk by then).
 */
export function keepFocusedFieldVisible(): void {
  const isField = (el: Element | null): el is HTMLElement =>
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
  const reveal = () => {
    const el = document.activeElement;
    if (isNarrow() && isField(el)) el.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  document.addEventListener("focusin", (e) => {
    if (isNarrow() && isField(e.target as Element)) setTimeout(reveal, 300);
  });
  window.visualViewport?.addEventListener("resize", reveal);
}
