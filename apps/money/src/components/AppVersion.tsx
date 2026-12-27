import { useEffect, useState } from "react";
import { appVersion } from "../updates.ts";

/** This app's version, as "V0.7.0"; nothing in the browser, where there is none. */
export function AppVersion({ className }: { className: string }) {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => { void appVersion().then(setVersion, () => {}); }, []);
  return version ? <span className={className}>V{version}</span> : null;
}
