/** What is new in a version (latest.json, written by scripts/release-notes.mjs): "- title" lines, in English. */
export function newsIn(notes: string | null): string[] {
  return (notes ?? "").split(/\r?\n/).filter((l) => l.startsWith("- ")).map((l) => l.slice(2).trim()).filter(Boolean);
}

export function ReleaseNotes({ news }: { news: readonly string[] }) {
  return (
    <ul className="release-notes" lang="en">
      {news.map((n) => <li key={n}>{n}</li>)}
    </ul>
  );
}
