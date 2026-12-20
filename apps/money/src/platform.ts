/** True in the macOS app (WKWebView) and in Safari: only for small differences such as example paths. */
export const isMac = typeof navigator !== "undefined" && /Macintosh|Mac OS X/.test(navigator.userAgent);
