# Ponavljajuće stavke i budžet: dekodirana struktura

Datum: 2026-12-19. Izvor: `Money2023.mny`, pogledi u `tools/mny-export/views.sql`.

## Ponavljajuće stavke (Bills & Deposits)

### Model

```
BILL (serija, hbillHead)                 TRN (frq <> -1)  = predložak transakcije
 ├─ glavni red: hbill = hbillHead  ──lHtrn──▶ račun, primatelj, kategorija/split, iznos
 │    dt, frq, cFrqInst, dtMax, cInstMax, iinstNextUnpaid, cDaysAutoEnter
 ├─ segment od pojave iinst = 17   ──lHtrn──▶ izmijenjeni predložak (npr. novi iznos)
 └─ segment od pojave iinst = 61   ──lHtrn──▶ …
                                          TRN (frq = -1) proknjižene: hbillHead + iinst
```

- **Serija** = svi `BILL` redovi s istim `hbillHead`. Glavni red (`hbill = hbillHead`) nosi raspored.
- **Segmenti**: kad u Money-u promijeniš iznos ili datum ("ova i buduće" ili samo jedna pojava), nastaje novi `BILL` red od pojave `iinst` nadalje, s vlastitim predloškom transakcije. Za pojavu *n* vrijedi segment s najvećim `iinst ≤ n`.
- **Učestalost, interval i automatski unos čitaju se iz važećeg segmenta**, ne iz glavnog reda: segment može promijeniti npr. mjesečno → godišnje (Croatia Osiguranje) ili tjedno → mjesečno (Tisak). Ukupan broj pojava (`cInstMax`) i krajnji datum (`dtMax`) uzimaju se iz glavnog reda. *Ispravljeno 2026-12-19, nakon što je korisnik primijetio krivu učestalost.*
- **Predložak** je obični `TRN` red s `frq <> -1` i zastavicom `grftt & 0x200000`. Može biti split (stavke u `TRN_SPLIT`) ili prijenos (`hacctLink`).
- **Proknjižene transakcije** nose `TRN.hbillHead` i `TRN.iinst`, dakle točno se zna iz koje su serije i pojave nastale.

### Polja glavnog reda

| Polje | Značenje |
|---|---|
| `dt` | datum prve pojave |
| `frq` | 0 = jednom, 2 = tjedno, 3 = mjesečno, 5 = godišnje (1 i 4 se ne pojavljuju, vjerojatno dnevno / dvaput mjesečno; uvoz stavku s nepoznatim kodom uveze kao završenu i javi je) |
| `cFrqInst` | množitelj (2 + godišnje = svake 2 godine; 3 + mjesečno = kvartalno…) |
| `dtMax` | zadnji datum; `2200-12-31` = bez kraja |
| `cInstMax` | ukupan broj pojava; `-1` = neograničeno |
| `iinstNextUnpaid` | redni broj sljedeće neunesene pojave |
| `cDaysAutoEnter` | `-1` ručno, `0` automatski na dan dospijeća, `N` = N dana unaprijed |
| `st` | 1 = normalno; 2 se pojavljuje na preskočenim pojavama (npr. plin ljeti); 3 na izmijenjenoj sljedećoj pojavi. Nije u potpunosti potvrđeno. |

**Sljedeći rok** = datum segmenta + (`iinstNextUnpaid` − `iinst` segmenta) × interval. Mjesečno se drži dana u mjesecu, uz ograničenje na zadnji dan mjeseca (31. → 30. → 28.).

**Serija je završena** ako je jednokratna i proknjižena, ako je `iinstNextUnpaid ≥ cInstMax`, ili ako je sljedeći rok iza `dtMax`.

### Rezultat

Pogled `v_bill_series` vraća 94 serije, od toga **32 aktivne**. Stavke iz prošlosti koje nisu unesene (npr. jednokratna iz 2019., tjedna od 05/2024) Money prikazuje kao zakašnjele. `v_bill_template_split` daje stavke split predložaka.

## Budžet

### Model

| Tablica | Sadržaj |
|---|---|
| `BGT` | budžeti; `bm` = vrsta (1 = jednostavni "Essential budget", 3 = "Advanced budget"), `szFull` je binarni, a ne naziv |
| `BGT_BKT` | grupe; `bbt` 0 = prihod, 1 = rashod, 4 = dug, 5/6 = prijenosi u/iz budžetskih računa |
| `BGT_ITM` | stavka po kategoriji: `hcat`, `amtPerFrq`, `frq` (3 = mjesečno, 5 = godišnje), `amt1..amt12` za iznose po mjesecu (ovdje neiskorišteno), `szFull` = slobodni naziv prihodne stavke (npr. "Income 1") |
| `SAV_GOAL` | štedni cilj, vezan na budžet 4 |

U datoteci su dva budžeta:
- **BGT 4 (bm = 1)**, zadnja izmjena 02/2025: 3 prihodne stavke (Income 1, Car allowance, Income 3) i 8 kategorija rashoda s mjesečnim iznosima. Ovo izgleda kao budžet koji se stvarno koristi.
- **BGT 3 (bm = 3)**, "Advanced": 69 stavki po (pot)kategorijama, od toga samo 9 s iznosom.

**Ostvarenje** (`v_budget_actual`): zbroj stavki iz kategorije budžetske stavke i svih njenih potkategorija, osim potkategorija koje imaju vlastitu stavku. Prihodne stavke sa slobodnim nazivom nemaju vezu na kategoriju, pa nemaju ni ostvarenje.

## Provjera u Money-u: POTVRĐENO (2026-12-19)

1. Popis "Bills & Deposits" ima iste aktivne stavke i iste sljedeće rokove kao `v_bill_series WHERE active = 1`, uključujući zakašnjele stavke.
2. Budžet za studeni 2026. (ostvareno / plan) poklapa se s `v_budget_actual WHERE hbgt = 4 AND month = '2026-11'`. Korišteni budžet je BGT 4 (Essential).

## Otvoreno

- Točno značenje `BILL.st` (2/3) i `BGT.bm`, `BGT.bf`, `BGT_ITM.bif`.
- Spremljeni izvještaji (`PM_RPT`, `CRIT`, `VIEW`, `X_ITM`): binarni blobovi, sljedeće na redu ako budu potrebni.
