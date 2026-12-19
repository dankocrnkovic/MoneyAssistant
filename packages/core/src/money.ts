/** Amounts are always integer cents. Never use floats for stored money. */
export type Cents = number;

/** Converts a decimal amount (e.g. 12.34) to integer cents, rounding half away from zero. */
export function toCents(value: number): Cents {
  const c = Math.round(Math.abs(value) * 100 + 1e-9);
  return value < 0 ? -c : c;
}

export function fromCents(cents: Cents): number {
  return cents / 100;
}

const formatters = new Map<string, Intl.NumberFormat>();

function formatter(currency: string | null): Intl.NumberFormat {
  const key = currency ?? "";
  let f = formatters.get(key);
  if (!f) {
    f = currency
      ? new Intl.NumberFormat("hr-HR", { style: "currency", currency, minimumFractionDigits: 2 })
      : new Intl.NumberFormat("hr-HR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    formatters.set(key, f);
  }
  return f;
}

/** Formats cents in Croatian style: 1.234,56 (or 1.234,56 € with a currency). */
export function formatMoney(cents: Cents, currency: string | null = null): string {
  // Intl uses U+2212 for minus in hr-HR; use ASCII "-" so values copy/paste cleanly.
  // `|| 0` turns -0 into 0 so zero never shows as "-0,00".
  return formatter(currency).format((cents || 0) / 100).replace("\u2212", "-");
}

/**
 * Parses user input into cents. Accepts "1.234,56", "1234,56", "1234.56", "-12,5", "12".
 * The last "," or "." followed by 1-2 digits is the decimal separator; other separators are grouping.
 * Returns null for anything that is not a number.
 */
export function parseMoney(input: string): Cents | null {
  let s = input.trim().replace(/\s|€/g, "");
  if (s === "") return null;
  let negative = false;
  if (s.startsWith("-")) {
    negative = true;
    s = s.slice(1);
  } else if (s.startsWith("+")) {
    s = s.slice(1);
  }
  const m = /^(.*?)(?:[.,](\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const intPart = m[1].replace(/[.,]/g, "");
  const frac = m[2] ?? "";
  if (!/^\d*$/.test(intPart) || (intPart === "" && frac === "")) return null;
  const cents = Number(intPart || "0") * 100 + Number(frac.padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(cents)) return null;
  return negative ? -cents : cents;
}

/** True when the text contains an arithmetic operator after its first character. */
export function isExpression(input: string): boolean {
  return /[+*/×÷x:]|.-/.test(input.trim().replace(/\s/g, ""));
}

/**
 * Evaluates a calculator expression typed into an amount field, e.g. "12,50+7,30",
 * "3*19,99", "100/3", "-5+2" (× ÷ x : are accepted too). Numbers use the same rules as
 * parseMoney (Croatian or plain format). Normal precedence, no parentheses.
 * The result is rounded to cents; null when the input is not a valid expression.
 */
export function evaluateAmount(input: string): Cents | null {
  const s = input.trim().replace(/\s|€/g, "").replace(/[×x]/g, "*").replace(/[÷:]/g, "/");
  if (!s) return null;
  const tokens = s.match(/\d[\d.,]*|[+\-*/]/g);
  if (!tokens || tokens.join("") !== s) return null;
  // Unary minus/plus are folded into the following number.
  const values: number[] = [];
  const ops: string[] = [];
  let expectNumber = true;
  let sign = 1;
  for (const t of tokens) {
    if (expectNumber) {
      if (t === "-" || t === "+") {
        if (t === "-") sign = -sign;
        continue;
      }
      const c = parseMoney(t);
      if (c === null || /[+\-*/]/.test(t)) return null;
      values.push((sign * c) / 100);
      sign = 1;
      expectNumber = false;
    } else {
      if (!/[+\-*/]/.test(t)) return null;
      ops.push(t);
      expectNumber = true;
    }
  }
  if (expectNumber) return null;
  // First pass * and /, second pass + and -.
  const v = [values[0]];
  const o: string[] = [];
  ops.forEach((op, i) => {
    const next = values[i + 1];
    if (op === "*") v[v.length - 1] *= next;
    else if (op === "/") v[v.length - 1] = next === 0 ? NaN : v[v.length - 1] / next;
    else {
      o.push(op);
      v.push(next);
    }
  });
  let result = v[0];
  o.forEach((op, i) => (result = op === "+" ? result + v[i + 1] : result - v[i + 1]));
  return Number.isFinite(result) ? toCents(result) : null;
}
