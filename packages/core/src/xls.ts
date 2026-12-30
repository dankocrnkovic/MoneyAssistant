/**
 * Reading the cells of an old Excel file (.xls, Excel 97 to 2003), which some banks export
 * statements in: the container (Compound File Binary), then the records of the workbook (BIFF8).
 * Only values are read: texts, numbers and dates, as text. No formulas are calculated; the value
 * saved with one is taken.
 */

export interface SheetRow {
  /** Row of the sheet, from 1. */
  line: number;
  /** A date is "2026-12-01", or with the time when it has one; a number has a dot for decimals. */
  fields: string[];
}

export class XlsError extends Error {}

/** Whether the bytes start as an Excel 97-2003 file (or another file of the same container). */
export const isXls = (bytes: Uint8Array): boolean => [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((b, i) => bytes[i] === b);

const MAX_COLUMNS = 256;

const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

// ---------- the container ----------

const END = 0xfffffffa;

/** The stream "Workbook" of the file. Throws a RangeError when the file is cut short. */
function workbookStream(bytes: Uint8Array): Uint8Array {
  const v = viewOf(bytes);
  const size = 1 << v.getUint16(0x1e, true);
  const miniSize = 1 << v.getUint16(0x20, true);
  if (size < 512 || size > 4096 || miniSize !== 64) throw new XlsError("sector size");
  const perSector = size / 4;
  const sector = (n: number) => bytes.subarray((n + 1) * size, (n + 2) * size);
  const numbers = (n: number) => {
    const s = viewOf(sector(n));
    return Array.from({ length: perSector }, (_, i) => s.getUint32(i * 4, true));
  };
  const limit = Math.ceil(bytes.length / miniSize) + 1;

  const fatSectors = Array.from({ length: 109 }, (_, i) => v.getUint32(0x4c + i * 4, true));
  for (let n = v.getUint32(0x44, true), i = 0; n < END; i++) {
    if (i > limit) throw new XlsError("loop");
    const list = numbers(n);
    n = list.pop()!;
    fatSectors.push(...list);
  }
  const fat = fatSectors.filter((n) => n < END).flatMap(numbers);
  const chain = (start: number, table: readonly number[]) => {
    const out: number[] = [];
    for (let n = start; n < END; n = table[n] ?? END) {
      if (out.length > limit) throw new XlsError("loop");
      out.push(n);
    }
    return out;
  };
  const join = (parts: Uint8Array[], length?: number) => {
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    // A part of the file is missing: better nothing than only some of the rows.
    if (length !== undefined && out.length < length) throw new XlsError("cut short");
    return length === undefined ? out : out.subarray(0, length);
  };
  const read = (start: number, length?: number) => join(chain(start, fat).map(sector), length);

  const directory = read(v.getUint32(0x30, true));
  const d = viewOf(directory);
  const entries = Array.from({ length: Math.floor(directory.length / 128) }, (_, i) => {
    const at = i * 128;
    const letters = Math.max(0, Math.min(32, d.getUint16(at + 64, true) / 2) - 1);
    return {
      name: String.fromCharCode(...Array.from({ length: letters }, (_, j) => d.getUint16(at + j * 2, true))),
      type: directory[at + 66], start: d.getUint32(at + 116, true), length: d.getUint32(at + 120, true),
    };
  });
  const book = entries.find((e) => e.type === 2 && e.name.toLowerCase() === "workbook");
  const root = entries.find((e) => e.type === 5);
  if (!book || !root) throw new XlsError("no workbook");
  if (book.length >= v.getUint32(0x38, true)) return read(book.start, book.length);
  // A small stream is kept in small sectors inside the root's stream.
  const mini = read(root.start);
  const table = chain(v.getUint32(0x3c, true), fat).flatMap(numbers);
  return join(chain(book.start, table).map((n) => mini.subarray(n * miniSize, (n + 1) * miniSize)), book.length);
}

// ---------- the records ----------

interface BiffRecord {
  type: number;
  /** Place in the stream. */
  at: number;
  /** Its bytes, and those of the records that continue it. */
  parts: Uint8Array[];
}

const CONTINUE = 0x3c;

function records(stream: Uint8Array): BiffRecord[] {
  const v = viewOf(stream);
  const out: BiffRecord[] = [];
  for (let at = 0; at + 4 <= stream.length;) {
    const [type, length] = [v.getUint16(at, true), v.getUint16(at + 2, true)];
    const data = stream.subarray(at + 4, at + 4 + length);
    if (type === CONTINUE && out.length) out[out.length - 1].parts.push(data);
    // Zeros fill the rest of the last sector.
    else if (type || length) out.push({ type, at, parts: [data] });
    at += 4 + length;
  }
  return out;
}

/** Reads values that go on in the next part of a record. */
class PartsReader {
  private part = 0;
  private at = 0;
  private readonly parts: readonly Uint8Array[];
  constructor(parts: readonly Uint8Array[]) {
    this.parts = parts;
  }
  private byte(): number {
    while (this.at >= (this.parts[this.part]?.length ?? Infinity)) {
      this.part++;
      this.at = 0;
    }
    const b = this.parts[this.part]?.[this.at++];
    if (b === undefined) throw new XlsError("cut short");
    return b;
  }
  u16(): number {
    return this.byte() | (this.byte() << 8);
  }
  u32(): number {
    return this.u16() + this.u16() * 0x10000;
  }
  skip(n: number): void {
    for (let i = 0; i < n; i++) this.byte();
  }
  /** A text: its length (in one byte or two), flags, letters in one byte or two each, formatting. */
  text(shortLength = false): string {
    const length = shortLength ? this.byte() : this.u16();
    let flags = this.byte();
    const runs = flags & 8 ? this.u16() : 0;
    const extra = flags & 4 ? this.u32() : 0;
    let out = "";
    for (let i = 0; i < length; i++) {
      // Letters that go on in the next part have the flags again, which may differ.
      if (this.at >= this.parts[this.part].length) flags = (flags & ~1) | (this.byte() & 1);
      out += String.fromCharCode(flags & 1 ? this.u16() : this.byte());
    }
    this.skip(runs * 4 + extra);
    return out;
  }
}

/** Built-in number formats that are dates or times. */
const isDateId = (id: number) => (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58);
/** A format written out ("dd.mm.yyyy"), without its quoted texts, colours and escaped letters. */
const isDateFormat = (format: string) => {
  const codes = format.replace(/"[^"]*"|\[[^\]]*\]|\\.|_./g, "").replace(/\.0+$/, "");
  return /[dmyh]/i.test(codes) && !/general|[0#]/i.test(codes);
};

const pad = (n: number) => String(n).padStart(2, "0");

/** Days since the end of 1899 (or of 1903), as Excel counts them, with 29 February 1900 that never was. */
function dateText(days: number, from1904: boolean): string {
  const total = Math.round((days + (from1904 ? 1462 : 0)) * 86_400);
  const d = new Date(Date.UTC(1899, 11, 30) + total * 1000);
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return total % 86_400 ? `${date} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}` : date;
}

/** A number as text; what is a cent off only because of the way numbers are kept is whole cents. */
function numberText(n: number): string {
  const cents = Math.round(n * 100) / 100;
  return Number.isInteger(n) ? String(n) : Math.abs(n - cents) < 1e-6 ? cents.toFixed(2) : String(n);
}

/** A number kept in 30 bits: an integer or the start of a double, maybe times 100. */
function rkNumber(rk: number): number {
  let n: number;
  if (rk & 2) n = rk >> 2;
  else {
    const v = new DataView(new ArrayBuffer(8));
    v.setUint32(4, rk & ~3, true);
    n = v.getFloat64(0, true);
  }
  return rk & 1 ? n / 100 : n;
}

/** The rows of every sheet, without the empty ones. Throws XlsError when the file cannot be read. */
export function readXls(bytes: Uint8Array): SheetRow[][] {
  try {
    return readSheets(records(workbookStream(bytes)));
  } catch (e) {
    if (e instanceof RangeError || e instanceof TypeError) throw new XlsError("damaged");
    throw e;
  }
}

function readSheets(all: readonly BiffRecord[]): SheetRow[][] {
  const strings: string[] = [];
  const formats = new Map<number, string>();
  /** The number format of each cell format. */
  const cellFormats: number[] = [];
  let from1904 = false;
  const sheets: Map<number, string[]>[] = [];
  /** Cells are only in worksheets: not in the part before them, and not in charts. */
  let sheet: Map<number, string[]> | null = null;
  /** Where the text result of a formula goes. */
  let formula: { row: number; column: number } | null = null;

  const set = (row: number, column: number, text: string) => {
    if (!sheet || column >= MAX_COLUMNS) return;
    const fields = sheet.get(row) ?? [];
    while (fields.length <= column) fields.push("");
    fields[column] = text;
    sheet.set(row, fields);
  };
  const setNumber = (row: number, column: number, xf: number, n: number) => {
    const id = cellFormats[xf] ?? 0;
    const format = formats.get(id);
    const isDate = n > 0 && n < 2_958_466 && (format === undefined ? isDateId(id) : isDateFormat(format));
    set(row, column, isDate ? dateText(n, from1904) : numberText(n));
  };

  for (const r of all) {
    const data = r.parts[0];
    const v = viewOf(data);
    const u16 = (at: number) => v.getUint16(at, true);
    switch (r.type) {
      case 0x809: // BOF
        if (u16(0) !== 0x600) throw new XlsError("older than Excel 97");
        sheet = u16(2) === 0x10 ? new Map() : null;
        if (sheet) sheets.push(sheet);
        break;
      case 0x0a: sheet = null; break; // EOF
      case 0x2f: throw new XlsError("password"); // FILEPASS
      case 0x22: from1904 = u16(0) === 1; break; // DATEMODE
      case 0x41e: { // FORMAT
        const reader = new PartsReader(r.parts);
        const id = reader.u16();
        formats.set(id, reader.text());
        break;
      }
      case 0xe0: cellFormats.push(u16(2)); break; // XF
      case 0xfc: { // SST
        const reader = new PartsReader(r.parts);
        reader.skip(4);
        for (let n = reader.u32(); n > 0; n--) strings.push(reader.text());
        break;
      }
      case 0xfd: set(u16(0), u16(2), strings[v.getUint32(6, true)] ?? ""); break; // LABELSST
      case 0x204: case 0xd6: { // LABEL, RSTRING
        const reader = new PartsReader(r.parts);
        reader.skip(6);
        set(u16(0), u16(2), reader.text());
        break;
      }
      case 0x203: setNumber(u16(0), u16(2), u16(4), v.getFloat64(6, true)); break; // NUMBER
      case 0x27e: setNumber(u16(0), u16(2), u16(4), rkNumber(v.getInt32(6, true))); break; // RK
      case 0xbd: // MULRK
        for (let at = 4, column = u16(2); at + 6 < data.length; at += 6, column++) setNumber(u16(0), column, u16(at), rkNumber(v.getInt32(at + 2, true)));
        break;
      case 0x06: // FORMULA
        if (u16(12) !== 0xffff) setNumber(u16(0), u16(2), u16(4), v.getFloat64(6, true));
        else if (data[6] === 0) formula = { row: u16(0), column: u16(2) };
        break;
      case 0x207: // STRING
        if (formula) set(formula.row, formula.column, new PartsReader(r.parts).text());
        formula = null;
        break;
    }
  }
  return sheets.map((s) => [...s].filter(([, fields]) => fields.some((f) => f.trim()))
    .sort((a, b) => a[0] - b[0]).map(([row, fields]) => ({ line: row + 1, fields })));
}
