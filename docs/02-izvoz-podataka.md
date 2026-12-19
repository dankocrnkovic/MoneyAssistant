# Izvoz podataka iz Money2023.mny

Datum: 2026-12-19

## Kako pokrenuti

```powershell
.\tools\mny-export\export.ps1                      # zadano: .\Money2023.mny
.\tools\mny-export\export.ps1 -Mny .\Drugi.mny     # druga datoteka
```

Ako datoteka ima lozinku, prije pokretanja postavi `$env:MNY_PASSWORD`.

Rezultat:
- `data/raw/<TABLICA>.jsonl` + `schema.json`: sirovi 1:1 izvoz svih tablica.
- `data/money_raw.sqlite`: iste tablice u SQLite-u + čitljivi pogledi (`v_trn`, `v_category`, `v_balance`, `v_category_lines`).

Alati (prijenosni, ništa nije instalirano u sustav):
- `tools/jdk`: Temurin JDK 21 (Adoptium), checksum provjeren.
- `tools/lib`: Jackcess 5.0.4, jackcess-encrypt 5.0.2, BouncyCastle 1.86 (Maven Central), SHA1 provjeren.
- `.mny` se otvara isključivo za čitanje.

`data/` i `*.mny` su u `.gitignore`, jer su to osobni financijski podaci.

## Što je u datoteci

- MSISAM format, bez lozinke. Ukupno 81 tablica, većina praznih (online bankarstvo, porezi, inventar…).
- Razdoblje: srpanj 2016. – prosinac 2026. Ranije godine nisu u ovoj datoteci.
- Sve je u EUR. Povijest iz kunskog razdoblja Money je preračunao (tečaj HRK 7,5345 zapisan u `CRNC_EXCHG`).

| Što | Količina |
|---|---|
| Računi (`ACCT`) | 3 (tekući, zatvoreni tekući, investicijski) |
| Stvarne transakcije (`TRN`, `frq = -1`) | 3.270 |
| …od toga split roditelji / split stavke | 124 / 372 |
| …prijenosi između računa | 9 |
| …investicijske (kupnja/prodaja) | 7 |
| Ponavljajuće stavke – predlošci (`TRN`, `frq <> -1`) + `BILL` | 606 + 452 |
| Kategorije (`CAT`) | 128 (INCOME/EXPENSE → kategorija → potkategorija) |
| Primatelji (`PAY`) | 131 |
| Budžet (`BGT`, `BGT_ITM`, `BGT_BKT`) | 2 budžeta, 80 stavki |
| Vrijednosnice (`SEC`) / cijene (`SP`) | 12 / 31 |
| Spremljeni izvještaji (`PM_RPT`, `CRIT`, `VIEW`) | da |

## Dekodirana semantika

`TRN`:
| Polje | Značenje |
|---|---|
| `frq` | `-1` = stvarna transakcija; drugo = predložak ponavljajuće stavke (frekvencija) |
| `grftt & 0x20` | split roditelj (`hcat` je NULL, iznos = ukupno) |
| `grftt & 0x40` | split stavka (isti račun kao roditelj; veza u `TRN_SPLIT.htrnParent`, redoslijed `iSplit`) |
| `grftt & 0x02` | prijenos; druga strana preko `TRN_XFER` / `hacctLink` |
| `grftt & 0x04` | strana prijenosa koja ga je inicirala |
| `grftt & 0x10` | investicijska transakcija; `TRN_INV` (količina, cijena), `act` 1 = kupnja, 2 = prodaja |
| `grftt & 0x200000` | ponavljajuća/zakazana stavka |
| `hbillHead` | iz kojeg ponavljajućeg računa je transakcija nastala |
| `lHpay` → `PAY.hpay` | primatelj |
| `hcat` → `CAT.hcat` | kategorija (`nLevel` 0 = INCOME/EXPENSE, 1 = kategorija, 2 = potkategorija) |
| `mMemo`, `szId` | bilješka, broj čeka/naloga |
| `cs` | status usklađivanja (u ovoj datoteci uvijek 0) |

**Saldo računa** = `ACCT.amtOpen` + zbroj `amt` stvarnih transakcija koje nisu split stavke.

**Zamka:** u 59 splitova iz kunskog razdoblja zbroj stavki odstupa od roditelja za ±0,01 €. To je posljedica Money-eve konverzije HRK→EUR, jer je svaki iznos zaokružen zasebno. Za salde mjerodavan je roditelj, a za izvještaje po kategorijama stavke. Nova aplikacija mora pri migraciji odlučiti: ili prilagoditi zadnju stavku, ili sačuvati razliku kao "zaokruživanje".

## Provjera — POTVRĐENO (2026-12-19)

Saldi izračunati iz izvoza (pogled `v_balance`) i količine po vrijednosnici na investicijskom računu **poklapaju se** sa saldima u Money-u (potvrdio korisnik). Pravilo za izračun salda iz ovog dokumenta je, dakle, ispravno. Investicijski račun u Money-u prikazuje tržišnu vrijednost pozicija, a ne zbroj novčanih tokova, pa se tamo uspoređuje količina po vrijednosnici.

## Što još nije dekodirano

- Detalji rasporeda ponavljajućih stavki (`BILL.st`, `frq`/`cFrqInst` kodovi, auto-unos).
- Struktura budžeta (`BGT_*`) i spremljenih izvještaja (`CRIT`, `VIEW`, `X_ITM`, binarni `rgb*` blobovi).
- `TRN_OL`, `STMT` i slično nisu potrebni (online bankarstvo je prazno).
