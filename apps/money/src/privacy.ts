import { useEffect, useState } from "react";
import { loadSettings, saveSettings } from "./settings.ts";

/**
 * Private mode, for demos and screenshots: account balances, income and the portfolio are blurred
 * (CSS under `html.private`, see styles.css). Spending stays readable.
 */
const EVENT = "money-private-mode";

export function isPrivateMode(): boolean {
  return document.documentElement.classList.contains("private");
}

export function applyPrivateMode(on = loadSettings().privateMode): void {
  document.documentElement.classList.toggle("private", on);
  window.dispatchEvent(new Event(EVENT));
}

export function setPrivateMode(on: boolean): void {
  saveSettings({ privateMode: on });
  applyPrivateMode(on);
}

/** Whether private mode is on, for texts that are not drawn as blurred elements (tooltips). */
export function usePrivateMode(): boolean {
  const [on, setOn] = useState(isPrivateMode);
  useEffect(() => {
    const update = () => setOn(isPrivateMode());
    window.addEventListener(EVENT, update);
    return () => window.removeEventListener(EVENT, update);
  }, []);
  return on;
}
