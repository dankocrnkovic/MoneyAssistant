/**
 * iOS moves an app's own folder when the app is updated: the id in
 * …/Containers/Data/Application/<id>/… becomes another one. The paths this installation remembers
 * (the open database, its sync folder) then have to follow, or the database would look lost.
 */
const CONTAINER = /\/Containers\/Data\/Application\/[0-9A-Fa-f-]{36}(?=\/)/g;

/** `text` (a path, or JSON with paths) with the app's folder as it is in `appDir` now. */
export function inThisContainer(text: string, appDir: string): string {
  const now = appDir.match(CONTAINER)?.[0];
  return now ? text.replace(CONTAINER, now) : text;
}
