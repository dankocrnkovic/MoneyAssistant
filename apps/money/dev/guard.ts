/**
 * The dev endpoints (dbServer.ts, fetchProxy.ts, fakeAi.ts) answer only the app's own page, opened
 * on this computer. Without this, any web page open in the developer's browser could send SQL to
 * the database behind /__dev_db, and with TAURI_DEV_HOST so could any device on the network.
 */
import type { IncomingMessage, ServerResponse } from "node:http";

/** Sent by the app with every request to a dev endpoint. A form or an image on another site cannot add it. */
export const DEV_HEADER = "x-money-dev";

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const OWN_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export function fromOwnPage(req: IncomingMessage): boolean {
  // From this computer, and asked for by its own name (another name that points here is refused).
  if (!LOOPBACK.has(req.socket.remoteAddress ?? "")) return false;
  const host = req.headers.host ?? "";
  if (!OWN_HOST.test(host)) return false;
  if (req.headers[DEV_HEADER] !== "1") return false;
  // The browser says where the request comes from: only this page.
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://${host}`) return false;
  const site = req.headers["sec-fetch-site"];
  return site === undefined || site === "same-origin";
}

/** Answers 403 and returns false when the request is not from the app's own page. */
export function allowed(req: IncomingMessage, res: ServerResponse): boolean {
  if (fromOwnPage(req)) return true;
  res.statusCode = 403;
  res.end("Only the app's own page on this computer may use the dev endpoints.");
  return false;
}
