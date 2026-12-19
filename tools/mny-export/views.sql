-- Readable views over the raw Microsoft Money tables.
-- Interpretation of TRN fields (verified on Money2023.mny):
--   frq = -1            real (posted) transaction; any other value = recurring bill template (BILL table)
--   grftt & 0x20 (32)   split parent  (amount = total; hcat is NULL)
--   grftt & 0x40 (64)   split line    (same hacct as parent; linked via TRN_SPLIT)
--   grftt & 0x200000    recurring/scheduled template
--   grftt & 0x02        transfer (other side in TRN_XFER / hacctLink)
--   grftt & 0x10        investment transaction (TRN_INV holds qty/price, act 1=buy 2=sell)
-- Account balance = ACCT.amtOpen + SUM(amt) of real transactions that are not split lines.

DROP VIEW IF EXISTS v_category;
CREATE VIEW v_category AS
SELECT c.hcat,
       c.nLevel,
       c.hcatParent,
       c.szFull AS name,
       CASE c.nLevel
         WHEN 0 THEN c.szFull
         WHEN 1 THEN c.szFull
         ELSE p.szFull || ' : ' || c.szFull
       END AS path,
       CASE WHEN c.nLevel = 0 THEN c.szFull ELSE g.szFull END AS kind   -- INCOME / EXPENSE
FROM CAT c
LEFT JOIN CAT p ON p.hcat = c.hcatParent
LEFT JOIN CAT g ON g.hcat = CASE WHEN c.nLevel = 1 THEN c.hcatParent ELSE p.hcatParent END;

DROP VIEW IF EXISTS v_trn;
CREATE VIEW v_trn AS
SELECT t.htrn,
       a.szFull                         AS account,
       substr(t.dt, 1, 10)              AS date,
       t.amt,
       pay.szFull                       AS payee,
       cat.path                         AS category,
       cat.kind                         AS kind,
       t.mMemo                          AS memo,
       t.szId                           AS number,
       CASE WHEN t.grftt & 32 THEN 'split'
            WHEN t.grftt & 64 THEN 'split-line'
            WHEN t.grftt & 16 THEN 'investment'
            WHEN t.grftt & 2  THEN 'transfer'
            ELSE 'normal' END           AS type,
       sp.htrnParent                    AS split_parent,
       la.szFull                        AS transfer_account,
       t.hbillHead                      AS from_bill,
       t.cs                             AS cleared_state,
       t.hacct, t.hcat, t.lHpay, t.grftt
FROM TRN t
JOIN ACCT a        ON a.hacct = t.hacct
LEFT JOIN PAY pay  ON pay.hpay = t.lHpay
LEFT JOIN v_category cat ON cat.hcat = t.hcat
LEFT JOIN TRN_SPLIT sp ON sp.htrn = t.htrn
LEFT JOIN ACCT la  ON la.hacct = t.hacctLink
WHERE t.frq = -1;

DROP VIEW IF EXISTS v_balance;
CREATE VIEW v_balance AS
SELECT a.hacct, a.szFull AS account, a.fClosed AS closed,
       round(a.amtOpen + coalesce(sum(t.amt), 0), 2) AS balance,
       count(t.htrn) AS transactions,
       min(substr(t.dt,1,10)) AS first_date,
       max(substr(t.dt,1,10)) AS last_date
FROM ACCT a
LEFT JOIN TRN t ON t.hacct = a.hacct AND t.frq = -1 AND (t.grftt & 64) = 0
GROUP BY a.hacct;

-- Category totals use split lines instead of split parents.
DROP VIEW IF EXISTS v_category_lines;
CREATE VIEW v_category_lines AS
SELECT * FROM v_trn WHERE type <> 'split';

-- ===================== Recurring bills / deposits =====================
-- BILL rows form series: hbillHead = series id, the head row (hbill = hbillHead) holds the
-- schedule (dt = first date, frq, cFrqInst multiplier, dtMax end date, 2200-12-31 = no end,
-- cInstMax total count or -1, iinstNextUnpaid = index of next instance to enter,
-- cDaysAutoEnter -1 = manual, 0 = auto-enter on due date, N = N days ahead).
-- Further rows are segments starting at instance iinst ("edit this and future" / single-instance
-- edits). Each row points to its template transaction via lHtrn (TRN with frq <> -1).
-- Frequency, interval and auto-enter come from the CURRENT segment (a segment can change e.g.
-- monthly -> yearly); total count (cInstMax) and end date (dtMax) come from the head row.
-- Posted transactions keep TRN.hbillHead + TRN.iinst.
-- frq: 0 once, 2 weekly, 3 monthly, 5 yearly (seen); 1 and 4 not present in this file.

DROP VIEW IF EXISTS v_bill_series;
CREATE VIEW v_bill_series AS
WITH head AS (
  SELECT b.*,
         (SELECT count(*) FROM TRN t WHERE t.frq = -1 AND t.hbillHead = b.hbill AND (t.grftt & 64) = 0) AS posted
  FROM BILL b WHERE b.hbill = b.hbillHead
), seg AS (
  SELECT h.hbill AS head, s.hbill AS seg, s.iinst AS seg_iinst, s.dt AS seg_dt, s.lHtrn, s.st AS seg_st,
         s.frq AS seg_frq, s.cFrqInst AS seg_every, s.cDaysAutoEnter AS seg_auto
  FROM head h
  JOIN BILL s ON s.hbillHead = h.hbill
  WHERE s.iinst = (SELECT max(x.iinst) FROM BILL x WHERE x.hbillHead = h.hbill AND x.iinst <= h.iinstNextUnpaid)
), calc AS (
  SELECT h.*, s.seg, s.seg_iinst, s.seg_dt, s.lHtrn AS template_htrn, s.seg_st, s.seg_frq, s.seg_every, s.seg_auto,
         (h.iinstNextUnpaid - s.seg_iinst) AS k
  FROM head h JOIN seg s ON s.head = h.hbill
), due AS (
  SELECT c.*,
    CASE c.seg_frq
      WHEN 0 THEN date(c.seg_dt)
      WHEN 2 THEN date(c.seg_dt, '+' || CAST(7 * c.seg_every * c.k AS INTEGER) || ' days')
      ELSE (
        WITH m(first) AS (SELECT date(c.seg_dt, 'start of month',
                 '+' || CAST(c.k * c.seg_every * (CASE c.seg_frq WHEN 5 THEN 12 ELSE 1 END) AS INTEGER) || ' months'))
        SELECT date(first, '+' || (min(CAST(strftime('%d', c.seg_dt) AS INTEGER),
                                       CAST(strftime('%d', date(first, '+1 month', '-1 day')) AS INTEGER)) - 1) || ' days')
        FROM m)
    END AS next_due
  FROM calc c
)
SELECT d.hbill AS series,
       a.szFull AS account,
       p.szFull AS payee,
       CASE WHEN t.grftt & 32 THEN '(split)'
            WHEN t.hacctLink IS NOT NULL THEN '[transfer → ' || la.szFull || ']'
            ELSE cat.path END AS category,
       t.amt AS amount,
       CASE d.seg_frq WHEN 0 THEN 'once' WHEN 1 THEN 'daily' WHEN 2 THEN 'weekly'
                  WHEN 3 THEN 'monthly' WHEN 4 THEN 'frq4' WHEN 5 THEN 'yearly' END AS frequency,
       d.seg_every AS every,
       substr(d.dt, 1, 10) AS first_date,
       CASE WHEN d.dtMax LIKE '2200%' THEN NULL ELSE substr(d.dtMax, 1, 10) END AS end_date,
       d.cInstMax AS max_instances,
       d.iinstNextUnpaid AS next_instance,
       d.next_due,
       d.seg_auto AS auto_enter_days,
       d.posted,
       CASE
         WHEN d.seg_frq = 0 AND d.posted > 0 THEN 0
         WHEN d.cInstMax <> -1 AND d.iinstNextUnpaid >= d.cInstMax THEN 0
         WHEN d.next_due > substr(d.dtMax, 1, 10) THEN 0
         ELSE 1 END AS active,
       t.mMemo AS memo,
       d.template_htrn
FROM due d
JOIN TRN t ON t.htrn = d.template_htrn
JOIN ACCT a ON a.hacct = t.hacct
LEFT JOIN PAY p ON p.hpay = t.lHpay
LEFT JOIN v_category cat ON cat.hcat = t.hcat
LEFT JOIN ACCT la ON la.hacct = t.hacctLink;

-- Split lines of a recurring template (template parent htrn → lines).
DROP VIEW IF EXISTS v_bill_template_split;
CREATE VIEW v_bill_template_split AS
SELECT sp.htrnParent AS template_htrn, sp.iSplit, c.amt, cat.path AS category, p.szFull AS payee, c.mMemo AS memo
FROM TRN_SPLIT sp
JOIN TRN c ON c.htrn = sp.htrn
LEFT JOIN v_category cat ON cat.hcat = c.hcat
LEFT JOIN PAY p ON p.hpay = c.lHpay
WHERE c.frq <> -1;

-- ===================== Budget =====================
-- BGT: budgets. bm = 1 -> "Essential budget" style (BGT 4 here), bm = 3 -> "Advanced budget" (BGT 3).
-- BGT_BKT: groups, bbt 0 income, 1 expense, 4 debt, 5 transfers in, 6 transfers out.
-- BGT_ITM: one line per category (or named income line in szFull when hcat = INCOME root),
--   amtPerFrq per frq (3 monthly, 5 yearly); amt1..amt12 = per-month custom amounts (unused here).

DROP VIEW IF EXISTS v_budget_item;
CREATE VIEW v_budget_item AS
SELECT i.hbgtitm, i.hbgt, g.szFull AS grp, g.bbt AS group_type,
       coalesce(i.szFull, cat.path) AS name, i.hcat, cat.path AS category, cat.kind,
       i.amtPerFrq AS amount,
       CASE i.frq WHEN 3 THEN 'monthly' WHEN 5 THEN 'yearly' ELSE CAST(i.frq AS TEXT) END AS frequency,
       round(CASE i.frq WHEN 5 THEN i.amtPerFrq / 12.0 ELSE i.amtPerFrq END, 2) AS monthly_amount
FROM BGT_ITM i
LEFT JOIN BGT_BKT g ON g.hbgtbkt = i.hbgtbkt
LEFT JOIN v_category cat ON cat.hcat = i.hcat;

-- Actual per budget item per month: lines in the item's category plus its subcategories,
-- except subcategories that have their own item in the same budget.
-- Items on a root (INCOME/EXPENSE) category are free-named lines without actuals.
DROP VIEW IF EXISTS v_budget_actual;
CREATE VIEW v_budget_actual AS
SELECT bi.hbgt, bi.hbgtitm, bi.name, bi.grp, substr(l.date, 1, 7) AS month,
       round(sum(l.amt), 2) AS actual, bi.monthly_amount AS budget
FROM v_budget_item bi
JOIN CAT ic ON ic.hcat = bi.hcat AND ic.nLevel >= 1
JOIN CAT lc ON lc.hcat = bi.hcat
           OR (lc.hcatParent = bi.hcat
               AND NOT EXISTS (SELECT 1 FROM BGT_ITM o WHERE o.hbgt = bi.hbgt AND o.hcat = lc.hcat))
JOIN v_category_lines l ON l.hcat = lc.hcat
GROUP BY 1, 2, 3, 4, 5;
