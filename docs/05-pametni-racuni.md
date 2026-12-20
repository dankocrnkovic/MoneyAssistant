# Pametni računi: Gmail, HUB3 barkod i ponavljajuće stavke

Datum: 2026-12-19. Status: prijedlog dogovoren s korisnikom, ništa još nije implementirano.

## Cilj

Pri otvaranju aplikacije pogledati Gmail, pronaći pristigle račune (PDF s HUB3 uplatnicom) i povezati ih s ponavljajućim stavkama (`recurring`, `recurring_split`). Povezana stavka u Nadolazećem postaje **spremna za plaćanje**: prikazuje iznos s računa umjesto iznosa iz predloška. Na **Unesi** se otvara uređivač transakcije s iznosom s računa, a uz njega je **PDF417 barkod** koji se skenira u m-bankingu.

Kandidati iz postojećih stavki su komunalije i osiguranja: HEP, Hrvatski telekom, Gradska plinara Zagreb, Zagrebački holding (split na 3 stavke), S.Z.P. stambene zgrade, Croatia osiguranje i HZZO. Pretplate koje idu karticom (YouTube, Adobe, Plex…) nisu predmet ove funkcije.

## Odluke (korisnik, 2026-12-19)

| Tema | Odluka |
|---|---|
| Pristup Gmailu | OAuth 2.0 s **vlastitim Google Cloud projektom**, samo scope `gmail.readonly` |
| Koji mailovi | **Samo Gmail oznake s računima**: korisnik filterom u Gmailu označava račune, a aplikacija gleda isključivo te oznake. Oznake se dodaju i uređuju u Postavkama; može ih biti više, a kod korisnika je to „Režije” (dopuna 2026-12-19) |
| AI | **Zasad bez AI-ja.** Barkod i tekst PDF-a pokrivaju komunalije, a AI se razmatra kasnije (vidi zadnje poglavlje) |
| Redoslijed | **Odmah s Gmailom**: prva isporuka uključuje Gmail, HUB3, povezivanje i barkod |

## Arhitektura

```
Gmail (oznake iz Postavki, npr. Režije)
   │  HTTPS, samo oauth2.googleapis.com i gmail.googleapis.com
   ▼
Rust: gmail.rs ── token u Windows Credential Manageru (keyring), nikad u webviewu ni u bazi
   │  gmail_scan → sprema PDF-ove u bills/ uz bazu, vraća metapodatke
   ▼
Webview (TS): pdfjs-dist iscrta stranice → zxing-wasm čita PDF417 → @money/core parseHub3
   │  rezerva bez barkoda: tekstni sloj PDF-a + regex (IBAN, model, poziv na broj, iznos)
   ▼
@money/db: inbox_bill + bill_rule → povezivanje s ponavljajućom stavkom (pojava next_instance)
   ▼
UI: Nadolazeće (oznaka „račun ✓”, banner) → Unesi (uređivač + barkod + podaci za plaćanje)
```

### Gmail (Rust, `apps/money/src-tauri/src/gmail.rs`)

- **Google Cloud projekt** pripada aplikaciji, ne korisniku. Izrađuje ga jednom onaj tko gradi aplikaciju: uključi Gmail API, OAuth consent screen tipa *External* i OAuth klijent tipa **Desktop app**. Preuzeti JSON sprema se kao `apps/money/src-tauri/google-client.json` (u `.gitignore`). `build.rs` iz njega postavlja `MONEY_GMAIL_CLIENT_ID` i `_SECRET`, a `gmail.rs` ih čita s `option_env!`, pa se ostali korisnici samo prijave svojim Gmailom. Bez te datoteke Client ID i secret upisuju se u Postavkama (*Drugi Google projekt…*). Za desktop aplikacije Google secret ne smatra tajnom, ali ga ne spremamo u repozitorij. U statusu Testing svaki korisnik mora biti dodan kao *Test user* (najviše 100).
- **Status projekta mora biti „In production”, ne „Testing”.** `gmail.readonly` je *restricted* scope. U statusu Testing Google izdaje refresh token koji istječe nakon 7 dana, pa bi se trebalo prijavljivati svaki tjedan. U statusu In production, bez verifikacije, pri prijavi se pojavi upozorenje „Google hasn't verified this app”. Korisnik ga jednom potvrdi („Advanced → Go to …”), a Google to dopušta za osobnu upotrebu (do 100 korisnika). Verifikacija i sigurnosna procjena (CASA) nisu potrebne.
- **Prijava** (naredba `gmail_connect`): Authorization Code + PKCE s *loopback* preusmjerenjem. Rust otvori lokalni port na `127.0.0.1:<slučajni port>` i otvori sistemski preglednik s Googleovom stranicom za prijavu. Prijava se ne radi u webviewu, jer Google blokira ugrađene preglednike. Nakon razmjene koda za token u Credential Manager se spremaju refresh token i OAuth klijent (Client ID i secret), kao JSON pod servisom `hr.money.app`, korisnik `gmail` (crate `keyring` 3). Uz njih se sprema i adresa povezanog računa, za prikaz. Access token živi samo u memoriji. Lokalni port čeka prijavu najviše 5 minuta i provjerava `state` (zaštita od CSRF-a).
- **Dopuštene adrese** imaju fiksni popis, isto kao u `quotes.rs`: `oauth2.googleapis.com` (razmjena i osvježavanje tokena) i `gmail.googleapis.com`. `accounts.google.com` otvara se samo u sistemskom pregledniku. Webview ne dobiva generičku naredbu za Gmail, nego samo `gmail_connect`, `gmail_status`, `gmail_disconnect` i `gmail_scan`, te `bill_pdf` i `bill_open` za spremljene PDF-ove. Te dvije naredbe poslužuju samo datoteke ispod `bills/` uz bazu (bez `..` i apsolutnih putanja). TS omotači su u `apps/money/src/gmail.ts`.
- **Pretraga** (naredba `gmail_scan(labels, after, dbPath, skip)`; `skip` su ID-jevi poruka koje baza već ima, iz `knownMessageIds`):
  1. `users.labels.list` → ID-jevi oznaka po imenu. Koristimo ID-jeve, jer se imena s dijakritikom nezgodno pišu u upitu. Oznake kojih u Gmailu nema vraćaju se kao `missingLabels`.
  2. `users.messages.list?labelIds=<id>&q=has:attachment filename:pdf after:<epoch>`, **jedan upit po oznaci**, jer Gmail više `labelIds` u jednom upitu spaja s AND. Poruka pod dvije oznake uzima se jednom. Uzima se `since` minus 3 dana preklapanja, a duplikati se izbacuju po `message_id`.
  3. Za svaku novu poruku: `messages.get` (zaglavlja `From`, `Subject`, `Date`), zatim `attachments.get` za PDF privitke.
  4. PDF se sprema u `bills/<godina>/<message_id>-<redni broj>-<ime>.pdf` uz bazu. Ako datoteka već postoji, ne preuzima se ponovno. Dok je baza u `data/`, mapa je pod `.gitignore`. Naredba vraća metapodatke, putanje, SHA-256 i veličinu PDF-ova, a ne sadržaj maila. Jedan pregled uzima najviše 200 poruka (`truncated`, pa se ponovi).
- **Kada:** pri otvaranju aplikacije, u pozadini i bez blokiranja (nakon automatskog unosa dospjelih stavki), te ručno gumbom „Provjeri račune”. Ako refresh token više ne vrijedi, prikazuje se poruka „Ponovno poveži Gmail”, bez ikakvog drugog učinka.
- **Opoziv:** „Odspoji Gmail” briše token iz Credential Managera i poziva Googleov revoke endpoint (`oauth2.googleapis.com/revoke`).

### HUB3 / PDF417 (webview + `@money/core`)

- **Standard:** HUB3 (Hrvatska udruga banaka), barkod PDF417, zapis počinje zaglavljem `HRVHUB30`, a polja su odvojena novim redom (UTF-8). Polja su: valuta, iznos (15 znamenki, u centima, s vodećim nulama), platitelj (ime, adresa, mjesto), primatelj (ime, adresa, mjesto), IBAN primatelja, model (`HR01`…), poziv na broj, šifra namjene i opis plaćanja. Duljine su provjerene u HUB-ovoj specifikaciji „Format zapisa 2D barkoda prema HUB-3 standardu”, obrazac HUB 3A, verzija 6 (rujan 2022.). Navedene su u komentaru u `packages/core/src/hub3.ts`, a zbroje se na 273 znaka. Duljina se broji u znakovima, ne u bajtovima. PDF417 ima razinu ispravljanja pogreške 4, 9 podatkovnih stupaca i binarno kodiranje.
- **Dekodiranje:** `pdfjs-dist` iscrta svaku stranicu na canvas u visokoj rezoluciji (oko 3×). Tako radi i kad je barkod vektorski i kad je slika. Zatim `zxing-wasm` (`readBarcodes`, format PDF417) pročita barkod. Sve je u JS/WASM-u, bez nativnih DLL-ova, pa će raditi i u Android verziji.
- **Parser:** `parseHub3(raw): Hub3 | null` je čista funkcija u `packages/core`, s testovima na primjerima stvarnih zapisa (anonimiziranima, bez osobnih podataka u repozitoriju).
- **Iscrtavanje na „Unesi”:** `zxing-wasm` iz izvornog zapisa (`hub3_raw`) ponovno iscrta isti PDF417. Barkod je identičan onome na uplatnici, jer se zapis ne slaže iz polja nego koristi doslovno. Rezervna opcija je `pdf417-generator` ili `bwip-js`.
- **Fotografije papirnatih računa** (JPG, PNG, WebP; `bills/image.ts`): Rust (`bill_import`) provjeri potpis datoteke i spremi kopiju u `bills/`. Webview fotografiju uspravi po EXIF-u i smanji na najviše 4000 px, pa je čita isti `zxing-wasm` (`bills/slips.ts`). zxing nalazi PDF417 samo kad je gotovo vodoravan (nekoliko stupnjeva), a fotografija iz ruke često nije, pa se, kad nema barkoda, slika okreće u koracima od 3° do ±24°. Na sintetičkim fotografijama (12 MP, šum, zamućenje, JPEG) pročitano je 21 od 24 slučaja; ne prolazi tek nagib od 30°. Fotografija bez uplatnice traje oko 4 s. HEIC nije podržan (iPhone ga pri dijeljenju ionako pretvara u JPG).
- **Tekst fotografije:** fotografija nema tekstni sloj, pa rok plaćanja i rezervu bez barkoda daje OCR ugrađen u Windows (`Windows.Media.Ocr`, `src-tauri/src/ocr.rs`, naredba `bill_ocr`): bez interneta, hrvatski kad je instaliran (inače jezici korisnika, pa engleski). Na drugim sustavima teksta zasad nema; barkod se i dalje čita. Na Androidu će to biti ML Kit ili AI model (faza 3).
- **Rezerva bez barkoda:** tekstni sloj PDF-a (`pdf.js getTextContent`) i regexi za `HR\d{19}` (IBAN), `HR\d\d` s pozivom na broj i iznos uz „Ukupno za platiti”. Takav račun dobiva `extracted_by = 'text'` i uvijek traži ručnu potvrdu.

### Povezivanje računa s ponavljajućom stavkom

Pravila se uče po stavci (tablica `bill_rule`):

| Signal | Snaga | Napomena |
|---|---|---|
| IBAN primatelja | jak | stabilan za istog izdavatelja |
| Pošiljatelj (adresa ili domena) | jak | npr. `@hep.hr` |
| Stalni dio poziva na broj | jak | obično broj kupca ili ugovora; promjenjivi dio (broj računa) se odbacuje |
| Iznos unutar ±50 % predloška | slab | samo za rangiranje |
| Rok blizu sljedećeg roka stavke | slab | samo za rangiranje |

- **Automatsko povezivanje** kad se poklope IBAN i pošiljatelj, ili IBAN i stalni dio poziva na broj, i to pogađa točno jednu stavku. Inače račun ide u „Nepovezani računi”, gdje korisnik jednom bira stavku (ili „Nije ponavljajuće” / „Zanemari”). Iz tog izbora nastaje pravilo.
- Dva aktivna pravila s istim IBAN-om (npr. Holding: dvije stavke, S.Z.P.: dvije stavke) razlikuju se po pozivu na broj.
- **Stalni dio poziva na broj** uči se po skupinama odvojenima crticom. Zajedničke skupine ostaju, a one koje se razlikuju postaju `*` (`2611-3-1234` i `2612-3-1234` daju `*-3-1234`). Iz jednog jedinog računa vodeća skupina koja izgleda kao razdoblje (GGMM, GGGGMM, godina) postaje `*`, a inače se uzima prva skupina. Tako dvije stavke na istom IBAN-u (pričuva za dva stana, uplatnice s mjesecom na početku) ne „uče” mjesec umjesto stana.
- **Pojava:** račun se veže na slobodnu pojavu stavke najbližu svom roku plaćanja (bez roka: najstariju slobodnu, od `next_instance` dalje). Povezani računi stavke uvijek ostaju poredani po roku, kojim god ih redom korisnik povezao. Tako zakašnjeli i novi račun iste stavke ne završe na istoj pojavi, a uplatnice za studeni i prosinac sjednu na svoje mjesece. Dijalog za povezivanje uz svaku stavku pokazuje datum pojave na koju bi račun sjeo.

### Model podataka (migracija v3, `packages/db/src/bills.ts`)

`recurring` i `recurring_split` ostaju nepromijenjeni. Migracija samo dodaje tablice.

- **`bill_rule`**: `recurring_id`, `sender` („@domena” za tvrtke, puna adresa za javne servise poput gmail.com), `iban`, `reference_prefix` (stalni dio poziva na broj) i `variable_line` (linija splita koja preuzima razliku; NULL znači najveća). Pravila nastaju i dopunjuju se sama kad se račun poveže sa stavkom. Pravilo po stavci vrijedi za jedan IBAN.
- **`inbox_bill`**: `source` (gmail/file), `message_id`, `received_at`, `sender`, `subject`, `file_path`, `file_sha256` (**jedinstven**: isti PDF se ne sprema dvaput; jedna poruka može imati više PDF-ova), `hub3_raw`, `payee_name`, `iban`, `model`, `reference`, `description`, `amount` (pozitivni centi), `due_date`, `extracted_by` (hub3/text/manual), `recurring_id`, `instance`, `splits_json`, `status` (new/linked/entered/ignored), `txn_id`.
- **„Spremna za plaćanje”** se ne sprema, nego se izvodi (`listLinkedBills` → `ready`): račun je `linked` za pojavu koja je upravo `next_instance` stavke.
- **Životni ciklus:**
  - `addInboxBill` sprema račun i odmah ga povezuje ako pravila jednoznačno pogađaju jednu stavku.
  - `linkBill` povezuje račun ručno (prva slobodna pojava) i uči pravilo. `unlinkBill` i `ignoreBill` vraćaju odnosno odbacuju račun.
  - `saveTransaction` za tu pojavu postavlja `entered` i `txn_id`.
  - `skipRecurring` vraća račun preskočene pojave u nepovezane.
  - `deleteRecurring` odvezuje račune i briše pravila. `deleteTransaction` briše samo vezu `txn_id`.
- Postavke (Gmail client ID, ime oznake, vrijeme zadnjeg pregleda) idu u tablicu `setting`. Tajne (refresh token) nikad ne idu u bazu.
- Kopija baze pri zatvaranju ne uključuje `bills/`. Treba odlučiti hoće li se PDF-ovi kopirati zasebno.

### Više uplatnica u jednom PDF-u i iznos 0,00

- Gradska plinara šalje dva PDF-a: obračun (uplatnica na 0,00 € kad je podmiren) i akontacije, s **dvije uplatnice na istoj stranici** (npr. rate za 10. i 11. mjesec).
- Čitač vraća sve uplatnice iz PDF-a (`hub3Raws`, odozgo prema dolje), a svaka postaje zaseban račun. Ključ druge i kasnijih uplatnica je `sha256#2`, `sha256#3`… Rok svake uplatnice uzima se iza njezina opisa (`dueDateNear`: „Akontacijska rata za 11.2026. Dospijeće 06.12.2026.”).
- Uplatnica na 0,00 € sprema se kao `ignored` i ne zauzima pojavu stavke.

### Već plaćeni računi

Račun može stići i kad je već plaćen: plaćen je preko m-bankinga, a transakcija je unesena ručno ili iz predloška. `findBillPayment` (`packages/db/src/bills.ts`) u registru traži transakciju koja ispunjava sve sljedeće uvjete:
- **isti primatelj:** ista ponavljajuća stavka, stavka čija pravila pogađaju račun, ili naziv primatelja s barem jednom zajedničkom riječi (`payeeNamesMatch`, „HEP ELEKTRA D.O.O.” ↔ „HEP”);
- **iznos ±3 %, najmanje 10 centi:** u registru često ostane iznos iz predloška, npr. HT 50,67 € za račun od 50,69 €;
- **datum:** od 5 dana prije primitka računa do 45 dana nakon roka. Plaćanje prethodnog računa time ne ulazi.

Prednost ima točan iznos, zatim plaćanje nakon primitka, pa datum najbliži roku. Jedna transakcija plaća najviše jedan račun.

Takav račun dobiva `status = 'entered'` i `txn_id`, a ako je transakcija iz ponavljajuće stavke, stavka uči pravilo. Tako se prvi pregled sam nauči na starim, plaćenim računima, a novi računi istih izdavatelja odmah se povezuju. `reconcileBills` se poziva nakon svakog pregleda i pri otvaranju kartice u Postavkama. Obrađuje otvorene račune od najstarijeg: označava plaćene i povezuje one koje sada pogađaju naučena pravila. Pregled zato i mailove obrađuje od najstarijeg.

Na testnoj bazi (8 računa, 2026-12-19): studeni (HEP, HT, oba Holdinga) prepoznat je kao plaćen, a prosinac se sam povezao s pravim stavkama. Dvije Holdingove stavke s istim IBAN-om razlikuju se po stalnom dijelu poziva na broj.

### Split

HUB3 nosi samo ukupni iznos. Za stavke sa splitom (Zagrebački holding, 3 linije):

- Pravilo ima `variable_line`: linije s fiksnim iznosom ostaju, a razliku između iznosa s računa i predloška preuzima promjenjiva linija. Ako bi tako postala negativna ili nula, uređivač se otvara bez automatske raspodjele, s upozorenjem.
- Točna raspodjela po stavkama računa (voda, odvoz otpada…) u prvoj verziji nije uključena. Kasnije je mogu dati regex predlošci po pošiljatelju nad tekstom PDF-a ili AI.

### Sučelje

- **Pristigli računi** (`views/Bills.tsx`, stavka izbornika ispod „Nadolazeće” s brojem računa koji čekaju, `countBillsToHandle`):
  - na vrhu „Provjeri sada” i vrijeme zadnje provjere; ako Gmail nije postavljen, „Postavi Gmail…”;
  - filteri *Otvoreni* (čekaju povezivanje ili su za platiti), *Plaćeni*, *Zanemareni* i *Svi*;
  - stupci: primljeno, izdavatelj (oznaka „tekst” ako nema barkoda), stavka, rok (zakašnjeli crveno), iznos, stanje (*čeka povezivanje*, *za platiti*, *kasnija pojava*, *plaćeno*, *zanemareno*);
  - radnje (`RowActions`): glavni gumb je *Poveži…*, *Unesi* ili *Vrati*, ovisno o stanju; u ⋯ su *Otvori PDF*, *Poveži s drugom stavkom…*, *Odveži* i *Zanemari*;
  - pri otvaranju se poziva `reconcileBills`, pa ručno unesena plaćanja odmah označe račune plaćenima.
- **Dodavanje PDF-ova ručno** (na istom ekranu): gumb „Dodaj PDF…” (sistemski dijalog, više datoteka) ili povlačenje i ispuštanje PDF-ova na ekran (sloj „Ispusti PDF račune ovdje”).
  - Desktop: putanje stižu iz Tauri `onDragDropEvent` ili plugin-dialog `open({ multiple: true })`. Rust `bill_import` prihvaća samo `.pdf` s potpisom `%PDF` do 25 MB, kopira ga u `bills/<godina>/file-<sha12>-<ime>.pdf` i vraća datum izmjene datoteke, koji postaje „primljeno” (važno za prepoznavanje plaćenih).
  - Zatim isto kao mail (`importBillPdfs`): sve uplatnice, tekst, `addInboxBill` (`source = 'file'`, bez `message_id`), povezivanje i `reconcileBills`. Isti PDF (SHA-256) ne dodaje se dvaput, a poruka javlja dodano, povezano, već plaćeno, već dodano, bez uplatnice i greške po datoteci.
  - Preglednik (razvoj): HTML ispuštanje i `<input type=file multiple>`; PDF se čita u memoriji i ne sprema se.
- **Poveži račun sa stavkom** (`components/BillDialogs.tsx`, `LinkBillDialog`): stavke koje pravila djelomično pogađaju idu prve, zatim po nazivu primatelja i iznosu (`suggestRecurringForBill`). Prva je unaprijed odabrana, a popis se može pretraživati.
- **Plaćanje računa** (`EnterBillDialog`):
  - lijevo je uređivač transakcije (forma) s nacrtom iz `getBillDraft`: iznos s računa, prilagođen split i poziv na broj u bilješci;
  - desno je PDF417 barkod (`bills/barcode.ts`, zxing writer, 9 stupaca, ECL 4, binarno, UTF-8), uvijek crno na bijelom; klik ga otvara uvećanog u vlastitom Modalu, pa Esc zatvara samo njega;
  - ispod su primatelj, IBAN, model i poziv na broj, iznos i opis s gumbima *Kopiraj*, te *Otvori PDF računa*;
  - provjereno je da se iscrtani barkod čita natrag u isti zapis.
- **Postavke → Računi iz Gmaila:** povezivanje, oznake, „Provjeri račune sada” i „Pregledaj ponovno zadnjih 6 mjeseci” s rezultatom, te broj spremljenih računa uz uputu na ekran Pristigli računi.
- **Nadolazeće** (`views/Upcoming.tsx`): uz pojavu s povezanim računom (`listLinkedBills`) stoji oznaka „račun” (u opisu je rok računa), a iznos je s računa; iznos iz predloška vidi se u opisu iznosa. „Unesi” (`useRecurringActions`, pa i u Tijeku novca) otvara plaćanje s barkodom kad stavka ima račun za sljedeću pojavu (`getReadyBill`), uz izlaz „Bez računa…” na uobičajeni unos iz predloška.

## Privatnost i sigurnost

- Mail čita samo lokalna aplikacija. Ništa se ne šalje nikome osim Googleu, i to samo kao API pozive za čitanje.
- Scope je samo `gmail.readonly`, i pregledavaju se samo odabrane oznake, ne cijeli sandučić.
- Token je u Windows Credential Manageru i dostupan je samo Rust strani. Webview vidi samo rezultate.
- PDF-ovi su lokalno uz bazu, izvan gita.
- Fiksni popis dopuštenih adresa u Rustu, kao za cijene dionica.

## Plan koraka

1. ✅ **`@money/core`: `parseHub3`** s testovima (gotovo 2026-12-19). `packages/core/src/hub3.ts` sadrži `parseHub3`, `decodeHub3Bytes` (UTF-8, rezerva ISO 8859-2), `isValidIban` i `formatHub3Reference`; testovi su u `packages/core/test/hub3.test.ts`, na primjeru iz specifikacije. Parser je popustljiv prema odstupanjima koja se viđaju u praksi (CR LF, nema završnog LF-a, razmaci, nedostaju zadnja polja, opis u više redaka) i bilježi ih kao upozorenja. Odbija samo zapis bez zaglavlja `HRVHUB3x` ili bez brojčanog iznosa.
2. ✅ **Shema i povezivanje** (gotovo 2026-12-19):
   - Migracija v3 (`bill_rule`, `inbox_bill`).
   - Čista logika u `packages/core/src/bills.ts`: `senderKey`, `referencePrefix`, `matchBill`, `adjustSplits`, `suggestRecurring`, `billFieldsFromHub3`.
   - Spremište u `packages/db/src/bills.ts`: `addInboxBill`, `linkBill`, `unlinkBill`, `ignoreBill`, `listInboxBills`, `listLinkedBills`, `getBillDraft` (nacrt pojave s iznosom računa, prilagođenim splitom i pozivom na broj u bilješci), `suggestRecurringForBill`, `knownMessageIds`.
   - Testovi su u `packages/{core,db}/test/bills.test.ts`.
3. ✅ **Rust `gmail.rs`** (napisan 2026-12-19): `gmail_connect` (PKCE + loopback), `gmail_status`, `gmail_disconnect`, `gmail_scan`, `bill_pdf`, `bill_open`; `keyring` za token; popis dopuštenih adresa; jedinični testovi u `gmail.rs`. TS omotači su u `apps/money/src/gmail.ts`. Novi crateovi su `keyring` 3, `open` 5, `sha2` 0.11 i `getrandom` 0.3. **Registraciju u `lib.rs` i `Cargo.toml` radi glavna sesija** (to su njezine datoteke). Prava prijava još nije isprobana, jer treba korisnikov Google Cloud projekt.
4. ✅ **Obrada u webviewu** (gotovo 2026-12-19):
   - `apps/money/src/bills/pdf.ts`: pdf.js iscrta stranicu (288 dpi), zxing-wasm pročita PDF417. Redoslijed stranica je 1., zadnja, 2. pa predzadnja (najviše 4). pdf.js worker i zxing `.wasm` poslužuje aplikacija, a ne CDN. Na barkodu iz HUB-ove specifikacije dekodiranje je točno, s dijakritikom, za oko 0,8 s.
   - `packages/core/src/billText.ts`: `extractBillText` iz teksta PDF-a uzima IBAN, iznos, poziv na broj i **rok plaćanja** (HUB3 nema rok). Za PDF bez barkoda dovoljni su IBAN i iznos (`extracted_by = 'text'`).
   - `apps/money/src/bills/scan.ts`: `scanGmailBills` (Gmail → PDF → `addInboxBill` → automatsko povezivanje) i `scanOnStartup`. Vrijeme zadnjeg pregleda je u bazi (`setting` `gmail.lastScan`). Prvi pregled gleda 180 dana unatrag (plinara npr. ne šalje račun svaki mjesec, a stari plaćeni računi uče pravila); kasniji se preklapaju 3 dana; u Postavkama „Pregledaj ponovno zadnjih 6 mjeseci” (već spremljeni mailovi se preskaču). Prekinuti pregled (`truncated`) ne pomiče početak.
   - Postavke: „Provjeri račune sada” i popis novih računa (iznos, rok, stavka ili „čeka povezivanje”). Pregled pri pokretanju ugrađuje glavna sesija u `App.tsx`.
   - Testovi: `packages/core/test/billText.test.ts` i `apps/money/test/scan.test.ts` (lažni Gmail i PDF).
5. **UI:** banner i oznaka u Nadolazećem, ploča s barkodom na „Unesi”, popis nepovezanih računa.
6. **Postavke → Gmail** (nakon što glavna sesija završi ekran Postavke) i pregled pri pokretanju.
7. **Provjera na stvarnim računima:** barkod s ekrana skeniran u m-bankingu. Ispituje se samo na `data/money-test.db`.

### Postavljanje Gmaila (korisnik, jednom)

1. Na [console.cloud.google.com](https://console.cloud.google.com) napravi novi projekt, npr. „Money”.
2. *APIs & Services → Library → Gmail API → Enable.*
3. *Google Auth Platform* (OAuth consent screen):
   - *Branding*: naziv aplikacije i e-mail za podršku.
   - *Audience*: tip **External**.
   - *Data access → Add or remove scopes*: `.../auth/gmail.readonly`.
4. *Clients → Create client → Application type: **Desktop app***. Client ID i Client secret upisuju se u Postavke aplikacije.
5. *Audience → Publish app* → status **In production**. Ne šalje se na verifikaciju. Bez ovog koraka prijava istječe svakih 7 dana.
   - Ako je *Publish app* sivo (česta prijava na Googleovom forumu od kolovoza 2026.): u Brandingu treba i početna stranica, stranica o privatnosti i ovlaštena domena, i to stvarne stranice.
   - Druga mogućnost je ostati u statusu *Testing* i sebe dodati kao *Test user*. Tada prijava istječe otprilike svakih 7 dana, a u Postavkama se klikne *Ponovno poveži* (spremljeni klijent se koristi ponovno).
6. U Gmailu napravi oznaku za račune (npr. **Režije**) i filtre koji je stavljaju na mailove s računima („Filter messages like these”). Oznaku dodaj u Postavkama aplikacije.
7. Pri prvoj prijavi Google upozori da aplikacija nije verificirana: *Advanced → Go to Money (unsafe)*. Aplikacija traži samo čitanje maila.

## Kasnije

- **Raspodjela po stavkama računa** regex predlošcima po pošiljatelju.
- **AI** za račune bez barkoda i raspodjelu, ako se pokaže potrebnim. Na raspolaganju su lokalni model (LM Studio na `localhost`, podaci ostaju na računalu) i Claude API (tekst računa ide van, samo uz izričit pristanak po pošiljatelju). Odluku donosi korisnik.
- **Android:** Gmail prijava na Androidu ide drugim putem (Custom Tabs, App Links). Dekodiranje u JS-u radi bez promjena.
