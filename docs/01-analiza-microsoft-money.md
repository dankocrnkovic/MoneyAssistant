# Analiza: Microsoft Money Plus i složenost replikacije

Datum: 2026-12-19

## 1. Što je instalirano

- **Microsoft Money Plus Sunset Deluxe**, verzija 17.0.120.3817 (ožujak 2010.) — zadnja, besplatna verzija bez aktivacije koju je Microsoft izdao nakon gašenja proizvoda.
- Instalacija: `C:\Program Files (x86)\Microsoft Money Plus\MNYCoreFiles` — 128 datoteka, ~55 MB.
- Arhitektura: 32-bitna Win32/C++ aplikacija, modularna. Svaki ekran ("Place") je zaseban DLL + resursni DLL (`mp*.dll` / `rcmp*.dll`). UI je velikim dijelom HTML (Trident/IE engine) zapakiran u `.mar` arhive (`surf.mar`, `themedef.mar`).

### Mapa modula (iz FileDescription polja)

| Područje | Moduli | Relevantno za tebe? |
|---|---|---|
| Jezgra, baza | `obres.dll` (Core), `msofd.dll` (OFD interface), `myisam08.dll` ("Enhanced Red ISAM"), `mscofd08.dll` | Da (ekvivalent: SQLite) |
| Računi i registar transakcija | `rcmpacct.dll` | **Da — srce aplikacije** |
| Kategorije / klasifikacije | `rcmpctcls.dll` | Da |
| Primatelji (payees) | `rcmppay.dll` | Da |
| Računi i uplate (ponavljajuće) | `rcmpbledt/bllst/bllwzrd/bobox.dll` | Vjerojatno da |
| Budžet | `mpbdgt.dll` | Vjerojatno da |
| Cash flow prognoza | `mpcflow.dll` | Možda |
| Izvještaji i grafovi | `mprpt.dll`, `rpteng.dll`, `rptfull.dll` | **Da** |
| Krediti (amortizacija) | `rcmploan.dll` | Možda |
| Investicije / portfelj / burza | `rcmpport.dll`, `inv2008.ocx`, `QM.dll` | Ne |
| Online bankarstvo (OFX), background banking | `ofx.dll`, `bbdll.dll`, `mnybb*.exe` | Ne |
| Porezi (US specifično) | `mptax.dll`, `taxmny.dll` | Ne |
| Planeri (Lifetime/Debt planner) | `mplplan.dll`, `pfplan.dll`, `planui.dll` | Vjerojatno ne |
| Sitnice: Gift tracker, Home inventory, Purchase wizard, FF miles | `mpgift`, `mpinvtr`, `mpcshfn`, `rcmpffm` | Ne |
| Uvoz | `qread.dll` (QIF), `q2mny.dll` (Quicken), `ofx.dll` | Uvoz je koristan (CSV/OFX iz banke) |
| Popravak baze | `salv.exe`, `rsalv.dll` | Ne (riješeno SQLite-om) |

Zaključak: od ~100 modula, onaj dio koji ti stvarno koristiš je možda 15–20 % funkcionalnosti.

## 2. Format podataka (.mny)

Provjereno na `sample.mny`:

- Zaglavlje: `MSISAM Database` + verzija `4.0` → **MSISAM**, Microsoftova "lagana" varijanta **Jet 4.0 (MS Access)** baze.
- Datoteka je djelomično kriptirana (RC4; Money 2008+/Plus koristi SHA1-izvedeni ključ, opcionalno s lozinkom). Kriptirane su samo prve stranice (sistemski katalog); ostatak je čitljiv — zato su se imena tablica i stupaca mogla izvući izravno iz binarne datoteke.
- Postoji provjereni open-source put za čitanje: **Jackcess + jackcess-encrypt** (Java) eksplicitno podržavaju MSISAM / Money datoteke, a projekt *sunriise* (Java preglednik .mny datoteka) je na tome izgrađen. Dakle migracija 20 godina podataka je **rješiv problem**, ne istraživački projekt.

### Ključne tablice (izvučeno iz sample.mny)

| Tablica | Sadržaj |
|---|---|
| `ACCT` | računi (tekući, štedni, kartice, gotovina, krediti, imovina…) |
| `TRN` | transakcije (`htrn`, `hacct`, `dt`, `amt`, `hcat`, `lHpay`, `mMemo`, `cs` = status usklađenosti, `grftt` = zastavice tipa: split/transfer…) |
| `TRN_SPLIT`, `TRN_XFER` | podjele transakcija i prijenosi između računa (veze `htrnLink`, `hacctLink`) |
| `CAT` | kategorije i potkategorije (hijerarhija), uključujući INCOME/EXPENSE grupe |
| `PAY` | primatelji |
| `CRNC`, `CRNC_EXCHG` | valute i tečajevi (bitno: **HRK → EUR prijelaz 2023.**) |
| `BILL`, `BILL_FLD` | ponavljajuće transakcije / podsjetnici |
| `BGT`, `BGT_ITM`, `BGT_BKT` | budžet |
| `SEC`, `SP`, `LOT`, `TRN_INV` | vrijednosnice, cijene, lotovi (investicije — nije bitno) |
| `PM_RPT`, `UI_VIEW`, `VIEW`, `CRIT` | spremljeni/prilagođeni izvještaji i pogledi |
| `ADDR`, `CNTRY`, `PREF`, `CLI_DAT`, … | adrese, države, postavke |

Konvencija stupaca je mađarska notacija: `h*` = handle/ID, `dt*` = datum, `amt*` = iznos, `sz*` = tekst, `f*` = boolean, `grf*` = bit-zastavice, `d*` = decimalni broj, `rgb*` = binarni blob.

## 3. Procjena složenosti

### Što je lako (dobro poznata domena)
- Model podataka: računi, transakcije, split, transferi, kategorije, primatelji, valute. Standardni dvojni/jednostavni knjigovodstveni model, dobro opisan u alatima kao GnuCash, Firefly III, Actual Budget.
- Pohrana: SQLite zamjenjuje MSISAM + salvage/sanitize alate.
- Osnovni izvještaji (potrošnja po kategoriji, prihodi vs. rashodi, saldo kroz vrijeme, net worth).

### Što je srednje teško
- **Migracija podataka**: čitanje datoteke je riješeno (Jackcess), ali semantika pojedinih polja (`grftt`, `cs`, veze split/transfer, ponavljajuće transakcije, skrivene/zatvorene stavke, stare valute) traži reverse-engineering na tvojim stvarnim podacima i usporedbu salda s Money-em. Ključni kriterij uspjeha: **svi saldi svih računa na svaki datum moraju se poklapati s Money-em.**
- **HRK/EUR**: 20 godina povijesti u kunama, od 2023. u eurima — treba odlučiti kako prikazivati povijest (originalna valuta + preračun po fiksnom tečaju 7,53450).
- Budžet i ponavljajuće transakcije (raspored, "enter now/skip", prognoza salda).
- Izvještaji s prilagodbama (filteri po datumu/računu/kategoriji/primatelju, grupiranja, grafovi).

### Što je teško (i zapravo određuje hoćeš li biti zadovoljan)
- **Osjećaj registra**: brzi unos tipkovnicom, autocomplete primatelja koji popuni kategoriju/iznos iz zadnje transakcije, inline split editor, sortiranje, tekući saldo, uređivanje u tablici. To je ono što 20 godina navike traži i gdje većina modernih aplikacija razočara.
- Pažnja na rubne slučajeve: promjena datuma/iznosa koja preračunava saldo, transfer koji se uređuje s obje strane, brisanje usklađenih transakcija itd.

### Grubi opseg (za tvoj podskup funkcija)

| Faza | Sadržaj | Okvirno (part-time, uz AI pomoć) |
|---|---|---|
| 0. Izvoz | Alat koji pročita tvoju .mny datoteku i izveze u SQLite/JSON; validacija salda | 1–2 tjedna |
| 1. MVP | Računi, registar, split, transferi, kategorije, primatelji, valute | 3–6 tjedana |
| 2. Svakodnevno korištenje | Ponavljajuće transakcije, usklađivanje, uvoz izvoda banke (CSV), osnovni izvještaji | 3–5 tjedana |
| 3. Paritet | Budžet, prognoza, prilagođeni izvještaji i grafovi, backup | 4–8 tjedana |

Ukupno realno **2–5 mjeseci povremenog rada** do točke kad Money možeš ugasiti. Investicije, online bankarstvo, porezi i planeri izostavljeni — to bi lako udvostručilo posao.

## 4. Web ili nativno — preporuka

Za osobne financije jednog korisnika preporuka je **local-first**:

- **Web tehnologija (TypeScript + React/Svelte) + SQLite**, pakirano kao desktop aplikacija preko **Tauri** (mali, brz, nativni prozor na Windowsu).
  - Isti kod kasnije može postati i web/PWA verzija (npr. pregled na mobitelu) bez prepisivanja.
  - Podaci ostaju lokalno u jednoj `.sqlite` datoteci — jednostavan backup (kao `.mny`), bez servera i bez dijeljenja financijskih podataka s trećima.
- Alternativa ako ti je draži .NET: **WPF/WinUI ili Avalonia + SQLite** — odličan "desktop" osjećaj (gusti grid, tipkovnica), ali samo Windows/desktop.
- Čisti hostani web (server + baza) ima smisla samo ako želiš pristup s više uređaja; tada dolaze autentikacija, hosting i sigurnost kao dodatni posao.

## 5. Preporučeni prvi korak

**Proof-of-concept izvoza**: pročitati tvoju pravu `.mny` datoteku (kopiju!) i izvesti račune, kategorije, primatelje i transakcije u SQLite, te usporediti salde s onima u Money-u. To odmah otkriva najveći rizik projekta (podaci) i daje ti realnu podlogu za dizajn modela podataka nove aplikacije.

Potrebno: Java runtime + biblioteke Jackcess i jackcess-encrypt (Maven Central), lozinka .mny datoteke ako je postavljena.
