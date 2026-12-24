import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../i18n/index.ts";

/** Room above a section that was scrolled to, and how far below the top edge "being read" starts. */
const EDGE = 24;

/** The element that scrolls the list: the list itself, or the whole view on a phone (styles.css). */
function scrollerOf(list: HTMLElement): HTMLElement {
  return getComputedStyle(list).overflowY === "visible" ? list.closest<HTMLElement>(".view") ?? list : list;
}

/**
 * Follows which section of a long page is being read and scrolls to one. Sections are the
 * elements with `data-section` in the list.
 */
export function useSections(ids: readonly string[]) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [current, setCurrent] = useState(ids[0]);
  /** A chosen section stays marked, even when it cannot reach the top, until the user scrolls. */
  const chosen = useRef(false);

  useEffect(() => {
    const list = listRef.current;
    const view = list?.closest<HTMLElement>(".view");
    if (!list || !view) return;
    const follow = () => {
      if (chosen.current) return;
      const box = scrollerOf(list);
      const left = box.scrollHeight - box.clientHeight - box.scrollTop;
      // The line that decides is near the top. Over the last screenful it moves to the bottom, so
      // the short last sections get their turn too.
      const end = Math.max(0, 1 - left / box.clientHeight);
      const sections = [...list.querySelectorAll<HTMLElement>("[data-section]")];
      const nav = box === list ? 0 : view.querySelector(".settings-nav")?.clientHeight ?? 0;
      const from = nav + EDGE * 2;
      const line = box.getBoundingClientRect().top + from + (box.scrollTop > 0 ? end * (box.clientHeight - from) : 0);
      const at = sections.filter((s) => s.getBoundingClientRect().top <= line).at(-1) ?? sections[0];
      if (at?.dataset.section) setCurrent(at.dataset.section);
    };
    const release = () => {
      chosen.current = false;
    };
    // Scroll events do not bubble; captured, they come from whichever element scrolls.
    view.addEventListener("scroll", follow, { capture: true, passive: true });
    const byUser = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
    for (const e of byUser) list.addEventListener(e, release, { passive: true });
    return () => {
      view.removeEventListener("scroll", follow, { capture: true });
      for (const e of byUser) list.removeEventListener(e, release);
    };
  }, []);

  const go = useCallback((id: string) => {
    const section = listRef.current?.querySelector<HTMLElement>(`[data-section="${id}"]`);
    if (!section) return;
    chosen.current = true;
    setCurrent(id);
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    section.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
    // Near the end of the page the section may stop lower: its border shows which one it is.
    section.firstElementChild?.animate([{ borderColor: "var(--accent)" }, { borderColor: "var(--accent)" }, {}], 1600);
  }, []);

  return { listRef, current, go };
}

/** The sections of Settings: a menu on the left, or a row above the list when there is no room. */
export function SettingsNav({ sections, current, onGo }: {
  sections: readonly { id: string; label: string }[]; current: string; onGo: (id: string) => void;
}) {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    // In a row the marked section may be out of sight (scrollIntoView would move the page too).
    const el = nav.current;
    const on = el?.querySelector<HTMLElement>(".on");
    if (el && on && el.scrollWidth > el.clientWidth) {
      el.scrollTo({ left: on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2, behavior: "smooth" });
    }
  }, [current]);
  return (
    <nav className="settings-nav" ref={nav} aria-label={t("Sekcije postavki")}>
      {sections.map((s) => (
        <button key={s.id} className={s.id === current ? "on" : ""} aria-current={s.id === current ? "true" : undefined}
          onClick={() => onGo(s.id)}>
          {s.label}
        </button>
      ))}
    </nav>
  );
}
