/** Makes a small .xls file (Excel 97-2003) for the tests: one sheet with texts, numbers and dates. */

export type Cell = string | number | { date: string } | { formula: string } | null;

const u16 = (...n: number[]) => n.flatMap((x) => [x & 255, (x >> 8) & 255]);
const u32 = (...n: number[]) => n.flatMap((x) => [x & 255, (x >>> 8) & 255, (x >>> 16) & 255, (x >>> 24) & 255]);
const f64 = (n: number) => [...new Uint8Array(new Float64Array([n]).buffer)];
const wide = (s: string) => [...s].flatMap((c) => u16(c.charCodeAt(0)));
const record = (type: number, data: number[]) => [...u16(type, data.length), ...data];
const isLatin = (s: string) => [...s].every((c) => c.charCodeAt(0) < 256);
const text = (s: string) => [...u16(s.length), ...(isLatin(s) ? [0, ...[...s].map((c) => c.charCodeAt(0))] : [1, ...wide(s)])];

/** The workbook stream. `breakAt`: the shared texts go on in another record after this many bytes of letters of the first one. */
function workbook(rows: readonly (readonly Cell[])[], breakAt?: number): number[] {
  const texts = [...new Set(rows.flat().filter((c): c is string => typeof c === "string"))];
  const bof = (kind: number) => record(0x809, [...u16(0x600, kind, 0, 0), ...u32(0, 0)]);
  const head = u32(texts.length, texts.length);
  let sst = record(0xfc, [...head, ...texts.flatMap(text)]);
  if (breakAt !== undefined) {
    // Cut inside the letters of the first text: the next part starts with its flags, here with wide letters.
    const [first, ...others] = texts;
    sst = [
      ...record(0xfc, [...head, ...u16(first.length), 0, ...[...first.slice(0, breakAt)].map((c) => c.charCodeAt(0))]),
      ...record(0x3c, [1, ...wide(first.slice(breakAt)), ...others.flatMap(text)]),
    ];
  }
  const cells = rows.flatMap((row, r) => row.flatMap((c, col): number[] => {
    if (c === null) return record(0x201, u16(r, col, 0));
    if (typeof c === "string") return record(0xfd, [...u16(r, col, 0), ...u32(texts.indexOf(c))]);
    if (typeof c === "number") {
      return Number.isInteger(c) ? record(0x27e, [...u16(r, col, 0), ...u32((c << 2) | 2)]) : record(0x203, [...u16(r, col, 0), ...f64(c)]);
    }
    if ("formula" in c) return [...record(0x06, [...u16(r, col, 0, 0, 0, 0, 0xffff, 0), ...u32(0), ...u16(0)]), ...record(0x207, text(c.formula))];
    return record(0x203, [...u16(r, col, 1), ...f64(Date.parse(c.date.replace(" ", "T") + (c.date.length > 10 ? "Z" : "")) / 86_400_000 + 25_569)]);
  }));
  const format = record(0x41e, [...u16(164), ...text("dd\\.mm\\.yyyy;@")]);
  const xf = (id: number) => record(0xe0, [...u16(0, id), ...Array<number>(16).fill(0)]);
  return [...bof(5), ...format, ...xf(0), ...xf(164), ...sst, ...record(0x0a, []), ...bof(0x10), ...cells, ...record(0x0a, [])];
}

/** The file. A short workbook goes into the small sectors, one filled up to 4096 bytes into the ordinary ones. */
export function xlsFile(rows: readonly (readonly Cell[])[], opts: { small?: boolean; breakAt?: number } = {}): Uint8Array {
  const book = workbook(rows, opts.breakAt);
  const fill = (b: number[], size: number) => [...b, ...Array<number>((size - (b.length % size)) % size).fill(0)];
  const END = 0xfffffffe, FREE = 0xffffffff, FAT = 0xfffffffd;
  if (!opts.small) while (book.length < 4096) book.push(0);
  const data = fill(book, 512);
  const n = data.length / 512;
  // Sectors: 0 the table, 1 the directory, 2 the table of small sectors, then the stream.
  const chain = (from: number, count: number) => Array.from({ length: count }, (_, i) => (i === count - 1 ? END : from + i + 1));
  const pad = (list: number[], size: number) => [...list, ...Array<number>(size - list.length).fill(FREE)];
  const fat = pad([FAT, END, END, ...chain(3, n)], 128);
  const mini = pad(opts.small ? chain(0, Math.ceil(book.length / 64)) : [], 128);
  if (fat.length > 128 || mini.length > 128) throw new Error("too long for a test file");
  const entry = (name: string, type: number, start: number, size: number) => [
    ...fill(wide(name), 64).slice(0, 64), ...u16((name.length + 1) * 2), type, 1, ...u32(FREE, FREE, type === 5 ? 1 : FREE), ...Array<number>(36).fill(0), ...u32(start, size, 0)];
  const directory = fill([
    ...entry("Root Entry", 5, opts.small ? 3 : END, opts.small ? data.length : 0), ...entry("Workbook", 2, opts.small ? 0 : 3, book.length)], 512);
  const header = [
    0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...Array<number>(16).fill(0), ...u16(0x3e, 3, 0xfffe, 9, 6), ...Array<number>(6).fill(0),
    ...u32(0, 1, 1, 0, 4096, 2, 1, END, 0), ...pad([0], 109).flatMap((x) => u32(x))];
  return new Uint8Array([...header, ...u32(...fat), ...directory, ...u32(...mini), ...data]);
}
