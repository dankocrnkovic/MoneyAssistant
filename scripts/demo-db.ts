/**
 * Builds a demo database with made-up data, for screenshots and trying the app out:
 *   node scripts/demo-db.ts [data/demo.db]
 * Next to it go three made-up statements of the Checking account, to try the import: demo-statement.csv
 * as Revolut makes it, demo-statement-zaba.xls as Zagrebačka banka does and demo-statement-pbz.xls as PBZ does.
 * Everything in it is invented (names, payees, IBANs, amounts) and generated from a fixed seed,
 * so the same day gives the same database. Any existing file at the path is replaced.
 */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { addDays, addMonths, todayIso, type IsoDate } from "../packages/core/src/index.ts";
import { xlsFile } from "../packages/core/test/xlsFile.ts";
import { NodeDb } from "../packages/db/src/node.ts";
import {
  addInboxBill, linkBill, migrate, newId, saveHolding, saveHoldingTxn, savePrices, saveRecurring, saveTransaction,
  seedNewDatabase, setSetting, type RecurringInput, type TransactionInput,
} from "../packages/db/src/index.ts";

const path = process.argv[2] ?? "data/demo.db";
for (const f of [path, `${path}-journal`]) if (existsSync(f)) rmSync(f);
const db = new NodeDb(path);
await migrate(db);

// ---------- categories (the app's English starter set) ----------
await seedNewDatabase(db, { income: "INCOME", expense: "EXPENSE" }, [
  { kind: "expense", name: "Food", children: ["Groceries", "Dining out"] },
  { kind: "expense", name: "Housing", children: ["Rent", "Electricity", "Gas", "Water", "Maintenance"] },
  { kind: "expense", name: "Bills & subscriptions", children: ["Internet", "Mobile phone", "TV & streaming"] },
  { kind: "expense", name: "Transportation", children: ["Fuel", "Car maintenance", "Public transport", "Parking"] },
  { kind: "expense", name: "Health" },
  { kind: "expense", name: "Insurance" },
  { kind: "expense", name: "Clothing" },
  { kind: "expense", name: "Leisure", children: ["Travel", "Hobbies"] },
  { kind: "expense", name: "Gifts" },
  { kind: "expense", name: "Bank charges" },
  { kind: "expense", name: "Other expenses" },
  { kind: "income", name: "Salary" },
  { kind: "income", name: "Interest" },
  { kind: "income", name: "Gifts received" },
  { kind: "income", name: "Other income" },
]);
const cats = new Map((await db.select<{ id: string; name: string }>("SELECT id, name FROM category")).map((c) => [c.name, c.id]));
const cat = (name: string) => {
  const id = cats.get(name);
  if (!id) throw new Error(`No category ${name}`);
  return id;
};

// ---------- accounts ----------
const START: IsoDate = "2024-01-01";
const TODAY = todayIso();
async function account(name: string, type: string, opening: number, closed = 0): Promise<string> {
  const id = newId();
  await db.execute(
    `INSERT INTO account (id, name, type, currency, opening_balance, closed, sort_order)
     VALUES (?, ?, ?, 'EUR', ?, ?, (SELECT coalesce(max(sort_order), 0) + 1 FROM account))`,
    [id, name, type, opening, closed]);
  return id;
}
const checking = await account("Checking", "bank", 240000);
const card = await account("Visa card", "credit", 0);
const oldSavings = await account("Old savings", "savings", 180000);

// ---------- a seeded random generator, so runs on the same day agree ----------
let seed = 20240101;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (min: number, max: number) => Math.round((min + rnd() * (max - min)) * 100);
const pick = <T>(list: T[]) => list[Math.floor(rnd() * list.length)];

const base = (over: Partial<TransactionInput>): TransactionInput => ({
  accountId: checking, date: START, amount: 0, payeeId: null, payeeName: null, categoryId: null,
  transferAccountId: null, memo: null, number: null, splits: [], ...over,
});
const txns: TransactionInput[] = [];
const spend = (date: IsoDate, payee: string, category: string, cents: number, over: Partial<TransactionInput> = {}) => {
  if (date <= TODAY) txns.push(base({ date, payeeName: payee, categoryId: cat(category), amount: -cents, ...over }));
};
const day = (month: IsoDate, d: number) => addDays(month, d - 1);

// ---------- three years of everyday money ----------
const groceries = ["Fresh Market", "City Grocer", "Green Basket", "Fresh Market", "Corner Bakery"];
const dining = ["Trattoria Sole", "Blue Lagoon Café", "Harbor Grill", "Noodle Bar", "Blue Lagoon Café"];
for (let m: IsoDate = START; m <= TODAY; m = addMonths(m, 1)) {
  const month = Number(m.slice(5, 7));
  const year = Number(m.slice(0, 4));
  const winter = month <= 3 || month >= 11;
  const isNow = m.slice(0, 7) === TODAY.slice(0, 7);
  // Prices go up a little every year.
  const up = 1 + (year - 2024) * 0.06;
  const cost = (min: number, max: number) => Math.round(between(min, max) * up);

  const salary = year === 2024 ? 265000 : year === 2025 ? 280000 : 295000;
  if (day(m, 1) <= TODAY) {
    txns.push(base({ date: day(m, 1), payeeName: "Northwind Systems", categoryId: cat("Salary"), amount: salary, memo: "Salary" }));
  }
  if (month === 12 && day(m, 15) <= TODAY) {
    txns.push(base({ date: day(m, 15), payeeName: "Northwind Systems", categoryId: cat("Salary"), amount: Math.round(salary * 0.5), memo: "Christmas bonus" }));
  }
  spend(day(m, 3), "Oak Street Apartments", "Rent", year === 2024 ? 62000 : 65000, { memo: "Rent" });
  // This month's electricity and water bills are not paid yet (see Bills).
  if (!isNow) spend(day(m, 18), "City Power", "Electricity", between(winter ? 68 : 42, winter ? 92 : 58));
  if (winter) spend(day(m, 18), "Metro Gas", "Gas", between(55, 95));
  if (!isNow) spend(day(m, 15), "City Water", "Water", between(21, 29));
  spend(day(m, 8), "Skyline Telecom", "Internet", 2999, { memo: "Fiber 300" });
  spend(day(m, 8), "Skyline Telecom", "Mobile phone", between(15, 24));
  spend(day(m, 12), "StreamBox", "TV & streaming", 1399);
  spend(day(m, 20), "SafeHome Insurance", "Insurance", 3450);
  spend(day(m, 28), "Demo Bank", "Bank charges", 450, { memo: "Account fee" });

  for (const d of [2, 6, 9, 13, 16, 20, 23, 27]) spend(day(m, d), pick(groceries), "Groceries", cost(18, 95));
  for (const d of month === 8 ? [5] : [5, 14, 22]) spend(day(m, d), "Fuel Stop", "Fuel", cost(48, 72));
  const outings = (month === 12 || month === 6 ? 5 : 1) + Math.floor(rnd() * 4);
  for (let i = 0; i < outings; i++) spend(day(m, 4 + Math.floor(rnd() * 24)), pick(dining), "Dining out", cost(14, 58), { accountId: card });
  if (rnd() < 0.6) spend(day(m, 10 + Math.floor(rnd() * 15)), "City Parking", "Parking", between(3, 12));
  if (rnd() < 0.35) spend(day(m, 7 + Math.floor(rnd() * 18)), "Green Cross Pharmacy", "Health", between(9, 46));
  if (rnd() < 0.3) spend(day(m, 9 + Math.floor(rnd() * 15)), pick(["Urban Wear", "Shoe Corner"]), "Clothing", between(35, 140), { accountId: card });
  if (rnd() < 0.4) spend(day(m, 11 + Math.floor(rnd() * 12)), pick(["Bookworm", "Sport Center", "Craft Corner"]), "Hobbies", between(15, 80));
  if (month === 4 || month === 10) spend(day(m, 17), "AutoCare Service", "Car maintenance", between(120, 320));
  if (month === (year === 2025 ? 8 : 7)) spend(day(m, 12), "Sunny Coast Travel", "Travel", cost(900, 1400), { accountId: card, memo: "Summer holiday" });
  if (month === 2 && year !== 2026) spend(day(m, 9), "Alpine Lodge", "Travel", cost(350, 600), { accountId: card, memo: "Ski weekend" });
  // Now and then something bigger for the flat.
  if (rnd() < 0.12) spend(day(m, 6 + Math.floor(rnd() * 20)), pick(["Home & Garden", "Electro World"]), "Maintenance", cost(180, 750), { accountId: card });
  if (month === 12) spend(day(m, 18), pick(["Toy Planet", "Bookworm"]), "Gifts", between(150, 260), { accountId: card });
  // A shop trip split between groceries and household things.
  if (month % 2 === 0 && day(m, 25) <= TODAY) {
    const a = between(40, 70), b = between(15, 35);
    txns.push(base({ date: day(m, 25), payeeName: "MegaMart", amount: -(a + b), memo: "Weekly shop",
      splits: [{ categoryId: cat("Groceries"), amount: -a, memo: null }, { categoryId: cat("Maintenance"), amount: -b, memo: "Cleaning supplies" }] }));
  }
}

// Paying off the card each month: the card's spending of the previous month.
txns.sort((a, b) => a.date.localeCompare(b.date));
for (let m: IsoDate = addMonths(START, 1); m <= TODAY; m = addMonths(m, 1)) {
  const prev = addMonths(m, -1).slice(0, 7);
  const owed = -txns.filter((t) => t.accountId === card && t.date.startsWith(prev)).reduce((s, t) => s + t.amount, 0);
  if (owed && day(m, 5) <= TODAY) {
    txns.push(base({ date: day(m, 5), amount: -owed, transferAccountId: card, memo: "Card payment" }));
  }
}
// The old savings account was emptied into checking and closed.
txns.push(base({ accountId: oldSavings, date: "2024-02-01", payeeName: "Demo Bank", categoryId: cat("Interest"), amount: 1240 }));
txns.push(base({ accountId: oldSavings, date: "2024-03-01", amount: -181240, transferAccountId: checking, memo: "Closing the account" }));

txns.sort((a, b) => a.date.localeCompare(b.date));
for (const t of txns) await saveTransaction(db, t);
await db.execute("UPDATE account SET closed = 1 WHERE id = ?", [oldSavings]);

// ---------- portfolio: an ETF bought monthly, a fund and a savings account ----------
const etf = await saveHolding(db, { kind: "stock", name: "Vanguard FTSE All-World", symbol: "VWCE.DE", institution: "Demo Broker", interestRate: null, notes: null });
const sp = await saveHolding(db, { kind: "stock", name: "iShares Core S&P 500", symbol: "SXR8.DE", institution: "Demo Broker", interestRate: null, notes: null });
const savings = await saveHolding(db, { kind: "savings", name: "Rainy-day savings", symbol: null, institution: "Demo Bank", interestRate: 2.5, notes: null });
const prices: { holdingId: string; date: IsoDate; price: number }[] = [];
let etfPrice = 108, spPrice = 470;
for (let m: IsoDate = START, i = 0; m <= TODAY; m = addMonths(m, 1), i++) {
  etfPrice = Math.round(etfPrice * (1 + 0.009 + (rnd() - 0.5) * 0.06) * 100) / 100;
  spPrice = Math.round(spPrice * (1 + 0.01 + (rnd() - 0.5) * 0.07) * 100) / 100;
  prices.push({ holdingId: etf, date: day(m, 10), price: etfPrice }, { holdingId: sp, date: day(m, 10), price: spPrice });
  if (day(m, 10) <= TODAY) {
    await saveHoldingTxn(db, { holdingId: etf, date: day(m, 10), action: "buy", quantity: Math.round((200 / etfPrice) * 1000) / 1000, price: etfPrice, fee: 100, accountId: checking, memo: "Monthly investment" });
    await saveHoldingTxn(db, { holdingId: savings, date: day(m, 2), action: "deposit", amount: 15000, accountId: checking, memo: "Monthly saving" });
  }
  if (i % 6 === 2 && day(m, 10) <= TODAY) {
    await saveHoldingTxn(db, { holdingId: sp, date: day(m, 10), action: "buy", quantity: 1, price: spPrice, fee: 150, accountId: checking, memo: "S&P 500 top-up" });
  }
  if (month12(m) && day(m, 31) <= TODAY) {
    await saveHoldingTxn(db, { holdingId: savings, date: day(m, 31), action: "interest", amount: between(40, 70), accountId: null, memo: "Interest" });
  }
}
function month12(m: IsoDate) { return m.slice(5, 7) === "12"; }
await savePrices(db, prices.filter((p) => p.date <= TODAY).concat([
  { holdingId: etf, date: TODAY, price: etfPrice }, { holdingId: sp, date: TODAY, price: spPrice },
]));
// No live quotes in the demo: the prices above stay as they are.
await setSetting(db, "prices.refreshedAt", "2999-01-01T00:00:00Z");
await setSetting(db, "prices.lastResult", JSON.stringify({ updated: 2, errors: [], at: `${TODAY}T09:00:00Z`, ratesDate: TODAY }));

// ---------- recurring items, from the next due date on ----------
const next = (d: number) => {
  const thisMonth = day(TODAY.slice(0, 7) + "-01", d);
  return thisMonth > TODAY ? thisMonth : day(addMonths(TODAY.slice(0, 7) + "-01", 1), d);
};
const recurring = async (r: Partial<RecurringInput> & { nextDate: IsoDate; amount: number }) => saveRecurring(db, {
  accountId: checking, payeeId: null, payeeName: null, categoryId: null, transferAccountId: null, memo: null, splits: [],
  frequency: "monthly", interval: 1, endDate: null, remaining: null, autoEnterDays: null, ...r,
});
const salaryItem = await recurring({ payeeName: "Northwind Systems", categoryId: cat("Salary"), amount: 295000, memo: "Salary", nextDate: next(1) });
void salaryItem;
await recurring({ payeeName: "Oak Street Apartments", categoryId: cat("Rent"), amount: -65000, memo: "Rent", nextDate: next(3) });
const power = await recurring({ payeeName: "City Power", categoryId: cat("Electricity"), amount: -7500, nextDate: next(22) });
const water = await recurring({ payeeName: "City Water", categoryId: cat("Water"), amount: -2500, nextDate: day(TODAY.slice(0, 7) + "-01", 15) });
const telecom = await recurring({ payeeName: "Skyline Telecom", categoryId: cat("Internet"), amount: -2999, memo: "Fiber 300", nextDate: next(8) });
await recurring({ payeeName: "StreamBox", categoryId: cat("TV & streaming"), amount: -1399, nextDate: next(12), autoEnterDays: 0 });
await recurring({ payeeName: "SafeHome Insurance", categoryId: cat("Insurance"), amount: -3450, nextDate: next(20) });
await recurring({ amount: -45000, transferAccountId: card, memo: "Card payment", nextDate: next(5) });
await recurring({ payeeName: "Metro Gas", categoryId: cat("Gas"), amount: -8000, nextDate: next(18) });
await recurring({ payeeName: "AutoCare Service", categoryId: cat("Car maintenance"), amount: -25000, frequency: "yearly", nextDate: "2027-04-17" });

// ---------- bills with a payment barcode (made-up IBANs) ----------
function iban(bank: string, account: string): string {
  const bban = bank + account;
  const digits = `${bban}${"HR".split("").map((c) => c.charCodeAt(0) - 55).join("")}00`;
  let rem = 0;
  for (const ch of digits) rem = (rem * 10 + Number(ch)) % 97;
  return `HR${String(98 - rem).padStart(2, "0")}${bban}`;
}
const hub3 = (amount: number, payee: string, ibanText: string, reference: string, description: string) => [
  "HRVHUB30", "EUR", String(amount).padStart(15, "0"), "ALEX DEMO", "MAPLE STREET 12", "10000 ZAGREB",
  payee.toUpperCase(), "POWER ROAD 5", "10000 ZAGREB", ibanText, "HR01", reference, "COST", description, "",
].join("\n");
const bill = async (b: { payee: string; sender: string; subject: string; amount: number; due: IsoDate; received: IsoDate; reference: string; description: string; bank: string }) => {
  const ibanText = iban("2340009", b.bank);
  return addInboxBill(db, {
    source: "gmail", messageId: newId(), receivedAt: `${b.received}T08:15:00Z`, sender: b.sender, subject: b.subject,
    filePath: null, fileSha256: newId(), hub3Raw: hub3(b.amount, b.payee, ibanText, b.reference, b.description),
    payeeName: b.payee, iban: ibanText, model: "HR01", reference: b.reference, description: b.description,
    amount: b.amount, dueDate: b.due, extractedBy: "hub3",
  });
};
const thisMonth = TODAY.slice(0, 7) + "-01";
const powerBill = await bill({ payee: "City Power", sender: "City Power <billing@citypower.example>", subject: "Your electricity bill",
  amount: 8317, due: next(22), received: addDays(next(22), -18), reference: "1001-2611-77", description: "Electricity, last month", bank: "1100112233" });
const waterBill = await bill({ payee: "City Water", sender: "City Water <invoice@citywater.example>", subject: "Your water bill",
  amount: 2683, due: day(thisMonth, 15), received: day(thisMonth, 2), reference: "2002-2611-14", description: "Water, last month", bank: "1100445566" });
await bill({ payee: "Skyline Telecom", sender: "Skyline Telecom <e-bill@skyline.example>", subject: "Skyline Telecom e-bill",
  amount: 5240, due: next(8), received: addDays(TODAY, -1), reference: "3003-2612-90", description: "Telecom services", bank: "1100778899" });
// Earlier bills, paid from the register: they show as paid.
for (const [payee, category, sender] of [
  ["City Power", "Electricity", "City Power <billing@citypower.example>"],
  ["City Water", "Water", "City Water <invoice@citywater.example>"],
  ["Skyline Telecom", "Internet", "Skyline Telecom <e-bill@skyline.example>"],
] as const) {
  const paid = await db.select<{ date: IsoDate; amount: number }>(
    `SELECT t.date, t.amount FROM txn t JOIN payee p ON p.id = t.payee_id
      WHERE p.name = ? AND t.category_id = ? ORDER BY t.date DESC LIMIT 3`, [payee, cat(category)]);
  for (const t of paid) {
    await bill({ payee, sender, subject: `Your ${category.toLowerCase()} bill`, amount: -t.amount, due: t.date,
      received: addDays(t.date, -12), reference: `${t.date.slice(2, 4)}${t.date.slice(5, 7)}-${payee.length}-${Math.abs(t.amount) % 97}`,
      description: `${category}, ${t.date.slice(0, 7)}`, bank: payee === "City Power" ? "1100112233" : payee === "City Water" ? "1100445566" : "1100778899" });
  }
}
if (powerBill?.status === "new") await linkBill(db, powerBill.id, power);
if (waterBill?.status === "new") await linkBill(db, waterBill.id, water);
void telecom;

// ---------- budget ----------
const budget = newId();
await db.execute("INSERT INTO budget (id, name, active) VALUES (?, 'Budget', 1)", [budget]);
const groups = new Map<string, string>();
let order = 0;
for (const [name, kind] of [["Income", "income"], ["Home", "expense"], ["Food", "expense"], ["Getting around", "expense"], ["Living", "expense"]] as const) {
  const id = newId();
  groups.set(name, id);
  await db.execute("INSERT INTO budget_group (id, budget_id, name, kind, sort_order) VALUES (?, ?, ?, ?, ?)", [id, budget, name, kind, order++]);
}
const plan: [string, string, number][] = [
  ["Salary", "Income", 295000],
  ["Housing", "Home", 82000], ["Bills & subscriptions", "Home", 6500], ["Insurance", "Home", 3450],
  ["Groceries", "Food", 42000], ["Dining out", "Food", 9000],
  ["Transportation", "Getting around", 20000],
  ["Health", "Living", 2500], ["Clothing", "Living", 4000], ["Leisure", "Living", 15000], ["Bank charges", "Living", 450],
];
for (const [category, group, amount] of plan) {
  const sign = group === "Income" ? 1 : -1;
  await db.execute("INSERT INTO budget_item (id, budget_id, group_id, category_id, name, amount, frequency) VALUES (?, ?, ?, ?, NULL, ?, 'monthly')",
    [newId(), budget, groups.get(group)!, cat(category), sign * amount]);
}

const [{ n }] = await db.select<{ n: number }>("SELECT count(*) AS n FROM txn");
console.log(`${path}: ${n} transactions up to ${TODAY}.`);

// ---------- a bank statement of the last weeks: most of it is entered already ----------
type Line = { type: string; date: IsoDate; name: string; cents: number; state?: string; roundUp?: boolean };
const from = addDays(TODAY, -40), to = addDays(TODAY, -1);
const entered = await db.select<{ date: IsoDate; amount: number; payee: string | null }>(
  "SELECT t.date, t.amount, p.name AS payee FROM txn t LEFT JOIN payee p ON p.id = t.payee_id WHERE t.account_id = ? AND t.date BETWEEN ? AND ? ORDER BY t.date, t.id",
  [checking, from, to]);
const lines: Line[] = entered.map((e) => ({
  type: e.payee && e.amount < 0 ? "Card Payment" : "Transfer", date: e.date, name: e.payee ?? "To another account", cents: e.amount }));
// One was entered a little too low; the rest is new to the app.
const wrong = lines.findLast((l) => l.name === "Fuel Stop");
if (wrong) wrong.cents -= 120;
const extra = (daysAgo: number, name: string, cents: number, type = "Card Payment", state?: string) =>
  lines.push({ type, date: addDays(TODAY, -daysAgo), name, cents, state });
for (const [ago, cents] of [[33, -340], [21, -515], [12, -290]]) {
  extra(ago, "Lunar Bakehouse", cents);
  // Rounded up to a whole euro, booked a second later.
  lines.push({ type: "Transfer", date: addDays(TODAY, -ago), name: "Spare change to savings", cents: -(100 - (-cents % 100)), roundUp: true });
}
extra(26, "Bookworm", -1890);
extra(17, "Restaurant Old Mill", -4250);
extra(14, "To Alex Demo", -5000, "Transfer");
extra(9, "Top-up by *0000", 20000, "Topup");
extra(6, "Trattoria Sole", -3120);
extra(5, "City Water", -2683, "Transfer");
extra(3, "Harbor Grill", -2700, "Card Payment", "REVERTED");
extra(1, "Fresh Market", -2215, "Card Payment", "PENDING");
lines.sort((a, b) => a.date.localeCompare(b.date));
const [{ start }] = await db.select<{ start: number }>(
  "SELECT a.opening_balance + coalesce((SELECT sum(amount) FROM txn WHERE account_id = a.id AND date < ?), 0) AS start FROM account a WHERE a.id = ?", [from, checking]);
const euros = (cents: number) => (cents / 100).toFixed(2);
let balance = start;
const statement = ["Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance"];
let minute = -1;
for (const l of lines) {
  if (!l.roundUp) minute++;
  const booked = !l.state;
  if (booked) balance += l.cents;
  const clock = `${String(8 + Math.floor(minute / 60) % 12).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}:0${l.roundUp ? 1 : 0}`;
  const at = `${l.date} ${clock}`;
  statement.push([l.type, "Current", at, booked ? at : "", l.name, euros(l.cents), "0.00", "EUR", l.state ?? "COMPLETED", booked ? euros(balance) : ""].join(","));
}
const statementPath = join(dirname(path), "demo-statement.csv");
writeFileSync(statementPath, statement.join("\n") + "\n");
console.log(`${statementPath}: ${lines.length} lines.`);

// The same payments as Zagrebačka banka writes them: a card payment is booked a day later.
const cardText = (l: Line) => `Kupovina ${l.name.toLowerCase()} zagreb hr alex demo `;
const transferText = (l: Line) => (l.name.startsWith("Top-up") ? "M-zaba uplata sam demo za ručak "
  : `Kreditni transfer nacionalni u eurima on-line bankarstvom (m-zaba) ${l.name.replace(/^To /, "").toLowerCase()}${l.name.startsWith("To ") ? " hr0000000000000000001 prijenos " : " d.o.o. hr0000000000000000002 hr01 1-2-3 račun "}`);
const zaba = lines.filter((l) => !l.state && !l.roundUp)
  .map((l) => ({ ...l, date: l.type === "Card Payment" ? addDays(l.date, 1) : l.date })).sort((a, b) => a.date.localeCompare(b.date));
let zabaBalance = start;
const zabaPath = join(dirname(path), "demo-statement-zaba.xls");
writeFileSync(zabaPath, xlsFile([
  ["Prometi za razdoblje"], ["Račun: HR0000000000000000000"], [], [],
  ["Datum", "Referencija", "Opis", "Uplata", "Isplata", "Saldo", "Valuta"],
  ...zaba.map((l, i) => {
    zabaBalance += l.cents;
    return [{ date: l.date }, `B${String(i + 1).padStart(9, "0")}`, l.type === "Card Payment" ? cardText(l) : transferText(l),
      Math.max(l.cents, 0) / 100, Math.max(-l.cents, 0) / 100, zabaBalance / 100, "EUR"];
  }),
]));
console.log(`${zabaPath}: ${zaba.length} lines.`);

// And as PBZ writes them: the newest first, without a balance, with a payment that is only reserved.
const pbzRow = (l: Line) => (l.type === "Card Payment" ? ["POS plaćanje", `POS ${l.name.toUpperCase()} ZAGREB`]
  : l.name.startsWith("Top-up") ? ["#WithPay uplata", "Plaćeno preko #withPAY"] : ["Ostalo", l.name.replace(/^To /, "")]);
const pbzPath = join(dirname(path), "demo-statement-pbz.xls");
writeFileSync(pbzPath, xlsFile([
  ["", "TRANSAKCIJSKI RAČUN:"], ["", "HR0000000000000000000"], [],
  ["DATUM", "VRSTA TRANSAKCIJE", "OPIS PLAĆANJA", "IZNOS", "VALUTA"],
  [{ date: TODAY }, "POS plaćanje", "REZERVACIJA POS PLAĆANJE FRESH MARKET        ZAGREB        HR", -22.15, " EUR "],
  ...[...zaba].reverse().map((l) => [{ date: l.date }, ...pbzRow(l), l.cents / 100, " EUR "]),
]));
console.log(`${pbzPath}: ${zaba.length + 1} lines.`);
