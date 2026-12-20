# macOS aplikacija: izrada, instalacija i potpisivanje

Datum: 2026-12-20. Status: faze 0–4 na grani `macos` (vidi „Stanje”); faza 1 čeka isprobavanje na Macu. Nastavak na [04-arhitektura.md](04-arhitektura.md) (Tauri 2) i usporedni plan za [07-android.md](07-android.md) (OCR i dijelovi samo za desktop).

## Ukratko

- **Izvedivo, iz istog koda.** Tauri 2 podržava macOS kao i Windows. React/TS, `@money/core`, `@money/db`, SQLite i većina Rust naredbi rade bez promjena. Ključ za Gmail već se prevodi s Keychainom (`keyring` ima `apple-native` u `Cargo.toml`), a `icon.icns` već postoji. Pravog posla ima malo: **OCR preko Apple Visiona**, odluka o **identifikatoru** (`hr.money.app` na Macu nije preporučen), **`.mny` uvoz** (Java runtime po platformi, ili za početak bez njega) i proširenje **release workflowa**.
- **Mac za build ne treba:** gradi GitHub Actions `macos-latest` (macOS 26, Apple Silicon), besplatno za javni repozitorij. **Mac treba za testiranje** (izgled, OCR, Keychain, ažuriranja).
- **Instalacija:** `.dmg` → povući *Money Assistant* u *Applications*. Ažuriranja idu kao na Windowsu, kroz Tauri updater i isti `latest.json` (dobiva ključ `darwin-aarch64`).
- **Potpis:**
  - *Bez Applea (besplatno):* ad-hoc potpis. Pri prvom otvaranju macOS blokira aplikaciju, a korisnik je jednom pusti kroz **System Settings → Privacy & Security → Open Anyway**. Od macOS-a 15 *desni klik → Open* više ne zaobilazi Gatekeeper. Dovoljno za sebe i obitelj.
  - *Apple Developer Program (99 USD godišnje, u eurozoni iznos piše pri upisu):* certifikat **Developer ID Application** i **notarizacija**, oboje automatski u Tauri buildu u CI-ju. Aplikacija se tada otvara bez upozorenja. Potrebno ako je aplikacija za druge ljude ili za Homebrew.
- **Odluka (2026-12-20):** samo **Apple Silicon** (`aarch64`), **ad-hoc potpis** (aplikacija je za korisnika i obitelj, Apple Developer Program za sada ne treba), **`.mny` uvoz** ulazi u plan kao zasebna faza (vidi Odluke). **Homebrew** tek ako se kasnije uvede notarizacija: od rujna 2026. `homebrew/cask` isključuje cask-ove koji ne prolaze Gatekeeper, a `--no-quarantine` je ukinut.

## Odluke

Dogovoreno s korisnikom 2026-12-20:

1. **Arhitektura:** samo Apple Silicon. Intel ne treba.
2. **Za koga:** korisnik i obitelj. Dovoljan je **ad-hoc potpis** i jednokratni *Open Anyway*. Developer ID i notarizacija tek ako aplikacija ode drugima.
3. **Mac postoji za isprobavanje gotovih buildova, ne za razvoj.** Sav razvoj ide na Windowsu, a gradi i testira se u CI-ju na macOS runneru (vidi „Razvoj bez Maca”).
4. **`.mny` uvoz:** poželjan (dobar za ljude koji su s Windowsa prešli na Mac), ali ne po svaku cijenu. Bez notarizacije otpada najteži dio (hardened runtime i entitlementi za JVM), pa ostaje oko jednog dana posla: zasebna faza nakon osnovne aplikacije. Ako zapne, prvo izdanje za Mac izlazi bez njega.

## Stanje

Na grani `macos` (2026-12-20):

- **Faza 0:** `apps/money/src-tauri/tauri.macos.conf.json` (identifikator `hr.money.assistant`, macOS 13+, ad-hoc potpis, `.app` i `.dmg`) i workflow **`.github/workflows/macos.yml`**: na svaki push grane `macos` pokreće Rust testove na macOS runneru i gradi `.dmg` (s web inspectorom) kao artefakt. `release.yml` nije diran.
- **Faza 2:** Vision OCR u `ocr.rs` (`objc2-vision`). Brzo čitanje (*fast*) sva četiri zakreta odredi koja je strana gore, a zatim jedno točno čitanje (*accurate*) tog zakreta. Komadi teksta spajaju se u retke (stavka i cijena u istom retku), kao na Windowsu. Test `reads_the_sample_receipts` na izmišljenim računima iz `src-tauri/testdata/ocr` (uspravan i zakrenut) provjerava tekst i redoslijed, a pročitani tekst objavljuje kao *notice* na stranici workflowa. Logovi i sažetak koraka na GitHubu traže prijavu, a anotacije ne.
  - **Rezultat na macOS-u 26:** oba računa ispravno, redom, s točnim iznosima i datumom, oko 1,1–1,5 s po fotografiji.
  - **Hrvatski Vision nema** (30 podržanih jezika, među njima češki i poljski). Sve isprobane postavke (češki, poljski, njemački, automatsko prepoznavanje jezika, s korekcijom i bez) daju isti tekst: č, ć i ž uglavnom dođu, a š i đ često ne (Izmisljena, Dumbir). Parser računa ionako uspoređuje riječi bez kvačica (`normalize("NFD")`, đ → d), pa to malo smeta.
  - Za usporedbu, Windows OCR na istim slikama čita sve hrvatske znakove, ali nule u fontu s točkom u sredini čita kao „e”. Vision te nule čita ispravno.
  - Vision vraća okvire teksta u koordinatama slike zakrenute kako je čitana (uspravno). Accurate čitanje okomit tekst djelomično pročita i bez zakreta, pa za izbor smjera služi fast čitanje.
- **Faza 3:** `tools/mny-export/build-bundle.ps1` radi na Windowsu (Windows PowerShell i pwsh) i na macOS-u; workflow gradi Java runtime za Apple Silicon i stavlja ga u paket.
- **Faza 1 (dio):** `decodeImage` u `bills/image.ts` (rezerva preko `<img>` ako WebKit odbije `imageOrientation`), primjer mape za backup na Macu. Ostatak faze 1 je isprobavanje na Macu (popis u fazama).
- **Faza 4:** `release.yml` ima poslove `version`, `windows` i `macos` (grade se usporedno) i `release`, koji iz oba builda složi `latest.json` (`windows-x86_64`, `darwin-aarch64`) i nacrt izdanja. Windows je obavezan: ako padne samo macOS, izdanje ide samo za Windows, uz upozorenje. Izdanje dira samo tag ili ručno pokretanje s kvačicom *draft*; bez kvačice je to probni run s datotekama kao artefaktom. Ažuriranje na Macu sa stare na novu verziju provjerava se na prvom pravom izdanju (0.1.5): na Macu je instaliran 0.1.4, a izdaje se 0.1.5.
- Windows: `pnpm typecheck`, `pnpm test` i `cargo test` prolaze; nove macOS zavisnosti i `devtools` se na Windowsu ne prevode.

## 1. Što radi bez promjena

| Dio | Zašto radi |
|---|---|
| Sučelje, `@money/core`, `@money/db` | isti kod u WKWebView-u (Safarijev engine) umjesto WebView2 |
| SQLite (`tauri-plugin-sql`, `db_batch` preko `sqlx`) | prevodi se za macOS bez promjena |
| Tečajevi i cijene (`quotes.rs`, `reqwest` + rustls) | bez sistemskog TLS-a, isto ponašanje |
| Backup (`settings.ts`, `backup.rs`) | `VACUUM INTO`; separator se uzima iz upisane mape (`/` na Macu) |
| Postavke (`prefs.rs`) | `~/Library/Application Support/<identifikator>/prefs.json` umjesto `%APPDATA%` |
| Gmail prijava (`gmail.rs`) | preglednik preko `open` crate-a (na Macu naredba `open`), povratak na localhost radi isto |
| Gmail token | `keyring` s `apple-native` već je u `Cargo.toml`: token ide u **Keychain** |
| Otvaranje PDF-a računa i poveznica (`open::that_detached`) | otvara zadanu aplikaciju (Preview, Safari) |
| `pdf.js`, `zxing-wasm` (barkod HUB3) | WASM i JS rade u WKWebView-u |
| Updater | `tauri-plugin-updater` je za cijeli desktop; `updates.ts` nakon instalacije već zove `relaunch()` (komentar: „elsewhere start the new version”) |
| OCR bez implementacije | `ocr.rs` za ne-Windows vraća `None`, a sučelje to već zna („this system has no OCR”). Aplikacija radi, samo bez teksta s fotografije |
| Ikone | `icons/icon.icns` je već u `bundle.icon` |

## 2. Što se na Macu mijenja

| Dio | Windows danas | macOS |
|---|---|---|
| **OCR** (računi i fotografije računa) | `Windows.Media.Ocr` preko crate-a `windows`, hrvatski ako je instaliran, četiri zakreta slike | **Apple Vision**, `VNRecognizeTextRequest` (`recognitionLevel = accurate`, `usesLanguageCorrection = false`). Najjednostavnije iz Rusta preko **`objc2-vision`** (bez Xcode projekta, `#[cfg(target_os = "macos")]` grana u `ocr.rs`, iste naredbe `bill_ocr` i `receipt_ocr`). Druga mogućnost je mali Swift paket preko `swift-rs`. **Hrvatski nisam našao na objavljenim popisima jezika** za Vision (accurate ima oko 30 jezika, fast samo 6). Popis se provjerava u aplikaciji sa `supportedRecognitionLanguages`: ako nema `hr-HR`, latinica uz isključenu korekciju jezika obično čita č, ć, š, ž, a za đ to treba izmjeriti. Mjeri se na istom uzorku računa kao u dok. 06. Vision prepoznaje i zakrenuti tekst, pa četiri zakreta možda nisu potrebna. Isti kod kasnije služi i za iOS. |
| **Gmail token** | Windows Credential Manager (`keyring`) | Keychain, bez promjene koda. Kod nepotpisane (ad-hoc) aplikacije potpis se mijenja sa svakom verzijom, pa macOS nakon ažuriranja može pitati „Money Assistant želi pristupiti stavci u Keychainu” (*Always Allow*). S Developer ID potpisom pitanja nema. |
| **`.mny` uvoz** | jlink Java runtime iz `tools/mny-export` (`build-bundle.ps1`), resurs `mny-export/` | `mny.rs` je već spreman (`java` umjesto `java.exe`, `:` u classpathu, `CREATE_NO_WINDOW` samo za Windows). Nisu spremni: **`build-bundle.ps1`** (traži `javac.exe`/`jlink.exe` i koristi `;`), **runtime je vezan uz arhitekturu** (nema universal binaryja s jednim runtimeom) i **notarizacija** (samo ako se ikad uvede Developer ID): svaki Mach-O u runtimeu (`java`, `libjvm.dylib`, ostali `.dylib`) tada mora biti potpisan s hardened runtimeom, a JVM traži entitlemente `com.apple.security.cs.allow-jit` i `allow-unsigned-executable-memory`. Tauri dokumentacija ne kaže potpisuje li binarne datoteke u `resources`. **Uz ad-hoc potpis (odluka) notarizacije nema**, pa ostaje ovaj posao: `build-bundle` koji radi i na Macu (`javac`/`jlink` bez `.exe`, `:` u classpathu; `pwsh` postoji i na macOS runneru), JDK 21 za `aarch64` iz `actions/setup-java` u poslu `macos`, i provjera da se `java` iz paketa pokreće nakon *Open Anyway*. Temurinove binarne datoteke već su potpisane, a jlink ih kopira (`--strip-debug` mijenja samo klase), pa bi trebale proći. Paket je oko 44 MB veći, kao na Windowsu. **Rezerva:** ako zapne, prvo izdanje za Mac bez uvoza: u `tauri.macos.conf.json` izbaciti resurs `mny-export/`, a u sučelju (`MnyImport.tsx`, Postavke) sakriti uvoz kad Java nije u paketu. `.mny` se onda uveze na Windowsu, a `.db` otvori na Macu. |
| **Identifikator** | `hr.money.app` (o njemu ovise `%APPDATA%\hr.money.app`, podaci WebView2 i prefs) | Tauri CLI od 2.6 upozorava da identifikator **ne smije završavati s `.app`** jer se na macOS-u sukobljava s nastavkom paketa aplikacije. Na Windowsu ga ne mijenjati (premjestila bi se mapa s postavkama). Za Mac poseban identifikator u **`tauri.macos.conf.json`** (npr. `hr.money.assistant`), koji se spaja s glavnom konfiguracijom. Da se `identifier` tamo može nadjačati treba provjeriti pri prvom buildu. Odluka **prije prvog izdanja za Mac**, jer kasnija promjena seli `~/Library/Application Support/<id>` i podatke WebKita. `KEYRING_SERVICE` u `gmail.rs` je konstanta i ne ovisi o identifikatoru. |
| **Baza i OneDrive** | baza u OneDrive mapi | OneDrive za Mac drži datoteke u `~/Library/CloudStorage/OneDrive-…`. Za bazu uključiti *Always Keep on This Device*, jer datoteka koja je samo u oblaku nije prava datoteka za SQLite. Isto vrijedi za iCloud Drive s *Optimize Mac Storage*. Pravilo kao i dosad: bazu nikad ne otvarati na dva računala istovremeno. |
| **WebView** | WebView2 (Chromium) | WKWebView, a njegova verzija ovisi o verziji macOS-a. Provjeriti: **`createImageBitmap(…, { imageOrientation: "from-image" })`** u `bills/image.ts` i `bills/receipt.ts`. Safari je tu imao grešaka s EXIF orijentacijom (WebKit bugovi 231063, 242137), pa treba testirati fotografiju s mobitela snimljenu uspravno. Rezerva: dekodiranje preko `<img>`, koji EXIF orijentaciju poštuje sam. **Font:** `Segoe UI` na Macu ne postoji, pa se koristi `system-ui` / SF Pro. Lanac u `styles.css` to već pokriva, ali uske stupce registra treba pogledati. **Scrollbarovi** su na Macu skriveni dok se ne pomiče. **Izbornik:** Tauri na Macu sam napravi zadani izbornik (*Edit* s Cmd+C/V/Z); provjeriti da kopiranje i lijepljenje rade u poljima. Prečaci s `Alt` (npr. Alt+↓ u `DateInput`, `AmountInput`) na Macu su Option+↓ i rade. |
| **Najmanja verzija macOS-a** | — | Tauri zadano 10.13. Postaviti `bundle.macOS.minimumSystemVersion` na **`"13.0"`**: stariji WKWebView ne podržava sve što Vite i `pdf.js` očekuju, a macOS 13 je i najstariji na kojem ima smisla testirati. |
| **Tekstovi u sučelju** | primjer mape `D:\Backup\Money` | primjer prema platformi (npr. `~/Documents/Money Backup`); sitnica |
| **Build skripta** | `scripts/build-installer.ps1` (koristi `USERPROFILE`, `TEMP`, Windows potpis) | Na Macu se u CI-ju poziva izravno `pnpm --filter money tauri build`. Za lokalni build na Macu ista logika u maloj `build-macos.sh` skripti, ili se postojeća skripta napravi višeplatformskom (`pwsh` postoji i na Macu). `third-party-notices.mjs` radi svugdje. |
| **Updater** | NSIS setup + `.sig`, `installMode: passive` | `createUpdaterArtifacts` na Macu radi **`.app.tar.gz` + `.sig`**. Updater zamijeni `.app` na mjestu, pa aplikacija mora biti u **`/Applications`** (ne pokrenuta iz `.dmg`-a ni iz *Downloads*, gdje je macOS seli u privremenu mapu). `windows.installMode` se na Macu zanemaruje. |

## 3. Build: treba li Mac

- **Za build ne.** GitHub Actions ima `macos-latest` (od lipnja 2026. to je **macOS 26 na Apple Siliconu**). Za javni repozitorij minute su besplatne. Za Intel postoji `macos-15-intel`, zadnji x86_64 runner, podržan do otprilike kolovoza 2027.
- **Za isprobavanje da.** Izgled, Keychain, `.dmg`, Gatekeeper i ažuriranja vide se samo na pravom Macu. Korisnik ima Mac za isprobavanje buildova, ali ne za razvoj, pa se razvija kako je opisano niže.

### Razvoj bez Maca

Kod se piše na Windowsu, a macOS runner u CI-ju je „Mac za razvoj”:

1. **Provjera na svaki push grane** (`.github/workflows/macos.yml`, `macos-latest`): `cargo test` za `src-tauri` na macOS-u. `cargo check --target aarch64-apple-darwin` na Windowsu ne ide pouzdano, jer zavisnosti s C kodom (npr. SQLite) traže Appleov SDK.
2. **OCR test s uzorkom:** u repozitorij ide nekoliko **izmišljenih** slika računa (generiranih, kao demo baza za README; nikad stvarni računi), a test na macOS runneru pokreće Vision nad njima i ispisuje tekst u log. Tako se OCR razvija i mjeri bez Maca, uključujući hrvatske znakove. Postojeći ručni test u `ocr.rs` (`MONEY_OCR_IMAGE`) dobiva macOS inačicu.
3. **Testni build** (isti workflow, nakon testova): ad-hoc potpisan `.dmg` kao artefakt, s uključenim **`devtools`** (feature `devtools` u `Cargo.toml`). Na Macu se WKWebView tada pregledava kroz Safari → *Develop* (*Settings → Advanced → Show features for web developers*): konzola, mreža, CSS.
4. Jedan krug (push → build → preuzimanje na Macu) traje oko 10–15 minuta. Zato se na Macu provjerava u većim koracima, a sitnice u sučelju koje ne ovise o WebKitu i dalje se rade u `pnpm dev` na Windowsu.

### Arhitektura

| Opcija | Za | Protiv |
|---|---|---|
| **Samo Apple Silicon** (`aarch64-apple-darwin`, **odabrano**) | jedan build na `macos-latest`; svi Macovi od 2020. (M1+); Apple od 2023. ne prodaje Intel Macove, a macOS 26 je zadnji za Intel | stariji Intel Macovi ne mogu je pokrenuti |
| Dva builda (aarch64 + x86_64) | podržani svi Macovi | drugi posao (`macos-15-intel` ili cross-compile), dva `.dmg`-a; Java runtime za `.mny` po arhitekturi |
| Universal binary (`universal-apple-darwin`) | jedan `.dmg` za sve | dvostruka veličina; jlink runtime nije universal; updater treba poseban target (`macos-universal`) |

### Proširenje `.github/workflows/release.yml`

Danas jedan posao `windows` gradi, slaže `latest.json` i stvara nacrt izdanja. Kad su platforme dvije, `latest.json` mora sadržavati obje, pa se izdanje sastavlja u **posebnom, zadnjem poslu**:

```
windows  (windows-latest)  ─┐  upload-artifact: setup.exe(+.sig), .msi
                            ├─► release (ubuntu-latest): download-artifact,
macos    (macos-latest)    ─┘     latest.json (windows-x86_64 + darwin-aarch64), gh release create --draft
            upload-artifact: .dmg, .app.tar.gz(+.sig)
```

Posao **`macos`**:

1. `actions/checkout`, `pnpm/action-setup`, `actions/setup-node`, `dtolnay/rust-toolchain` s targetom `aarch64-apple-darwin`, `Swatinem/rust-cache`, a za `.mny` (faza 3) `actions/setup-java` (Temurin 21, aarch64) i `build-bundle`.
2. `pnpm install --frozen-lockfile`, Gmail klijent iz `GOOGLE_CLIENT_JSON` (isti korak, u bashu).
3. Samo kad je postavljen Apple potpis: uvoz certifikata u privremeni keychain (`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `KEYCHAIN_PASSWORD`), prema primjeru iz Tauri dokumentacije. Pozor: primjer u koraku *Verify Certificate* traži `Apple Development`, a za distribuciju treba `Developer ID Application`.
4. `pnpm --filter money tauri build --target aarch64-apple-darwin --bundles app,dmg` s `TAURI_SIGNING_PRIVATE_KEY` (isti ključ za ažuriranja kao na Windowsu, `CI=true` zbog prazne lozinke) i, ako postoje, tajnama za Apple (odjeljak 4). Bez Apple tajni ide ad-hoc potpis (`bundle.macOS.signingIdentity: "-"` u `tauri.macos.conf.json`). Bez ikakvog potpisa Apple Silicon build skinut s GitHuba macOS prikazuje kao „oštećen”.
5. Datoteke bez razmaka u imenu: `MoneyAssistant_<verzija>_aarch64.dmg`, `MoneyAssistant_<verzija>_aarch64.app.tar.gz` i `.sig`, pa `actions/upload-artifact`.

Posao **`release`** (`needs: [windows, macos]`) skupi artefakte, složi `latest.json` i stvori ili dopuni nacrt izdanja, kao danas:

```json
{
  "version": "0.2.0",
  "platforms": {
    "windows-x86_64": { "signature": "…", "url": ".../MoneyAssistant_0.2.0_x64-setup.exe" },
    "darwin-aarch64": { "signature": "…", "url": ".../MoneyAssistant_0.2.0_aarch64.app.tar.gz" }
  }
}
```

Tauri provjerava cijeli `latest.json` prije nego što pogleda verziju, pa svaki unos mora biti potpun. Dok macOS nije spreman, posao `macos` može postojati samo za `workflow_dispatch` i ne ulaziti u `release`: tako izdanja za Windows idu kao i dosad.

## 4. Instalacija i potpisivanje

### Kako korisnik instalira

1. S GitHub izdanja preuzme `MoneyAssistant_<verzija>_aarch64.dmg`, otvori ga i povuče *Money Assistant* u *Applications*.
2. Pokrene ga iz *Applications* (Launchpad, Spotlight).
3. Daljnja ažuriranja: *Postavke → Ažuriranja*, kao na Windowsu.

Što se događa u koraku 2 ovisi o potpisu:

| Razina | Cijena | Prvo pokretanje | Za koga |
|---|---|---|---|
| **Ad-hoc** (`signingIdentity "-"`, **odabrano**) | 0 | macOS kaže da ne može provjeriti aplikaciju. Korisnik otvori **System Settings → Privacy & Security**, u dijelu *Security* klikne **Open Anyway** (gumb je tu otprilike sat vremena nakon pokušaja) i potvrdi lozinkom. Samo prvi put. Druga mogućnost, u Terminalu: `xattr -dr com.apple.quarantine "/Applications/Money Assistant.app"` | korisnik i obitelj |
| **Developer ID + notarizacija** | Apple Developer Program, 99 USD godišnje (u eurozoni cijena u eurima piše pri upisu) | normalno, bez upozorenja | svi, i Homebrew |
| Mac App Store | isto članstvo + pregled | iz App Storea | **ne preporučuje se**: sandbox, Java runtime, Gmail povratak na localhost, poseban certifikat i pregled za svaku verziju |

Na macOS-u 15 Apple je uklonio stari put *Control-klik → Open*. Upute u README-u za Mac zato opisuju *Open Anyway*.

Ažuriranja kod ad-hoc potpisa: datoteku preuzima sama aplikacija, a ne preglednik, pa nema oznake karantene i Gatekeeper ne bi trebao ponovno pitati. **Provjeriti u fazi 1.** Pitanje Keychaina nakon ažuriranja je moguće (odjeljak 2).

### Developer ID i notarizacija (kad zatreba)

1. **Upis** u Apple Developer Program kao pojedinac: Apple račun s dvofaktorskom provjerom, provjera identiteta (može potrajati nekoliko dana), 99 USD godišnje. **Ime developera** koje Gatekeeper i potpis pokazuju je **pravo ime osobe** (kod organizacije naziv tvrtke, uz D-U-N-S broj). Javni repozitorij to ne mijenja, ali ime je vidljivo u potpisu aplikacije.
2. **Certifikat *Developer ID Application*** (smije ga napraviti samo *Account Holder*). CSR se radi u *Keychain Access* na Macu (Tauri dokumentacija to pretpostavlja), ili alatom `openssl` na bilo kojem računalu. Certifikat se izveze kao `.p12`.
3. **Tajne u GitHubu** (nikad u repozitoriju ni u logu):
   - `APPLE_CERTIFICATE` (`.p12` u base64), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY` (npr. `Developer ID Application: Ime Prezime (TEAMID)`), `KEYCHAIN_PASSWORD` (samo za privremeni keychain u workflowu);
   - za notarizaciju **App Store Connect API ključ** (preporuka): `APPLE_API_ISSUER`, `APPLE_API_KEY` i `.p8` ključ, koji workflow zapiše u datoteku i preda kroz `APPLE_API_KEY_PATH`;
   - ili Apple ID: `APPLE_ID`, `APPLE_PASSWORD` (lozinka za aplikaciju, ne prava lozinka), `APPLE_TEAM_ID`.
4. **Tauri build** s tim varijablama sam potpiše, pošalje na notarizaciju i „zaklamava” (staple) rezultat u `.dmg`. Notarizacija traži hardened runtime i potpis s vremenskim žigom. To je problem samo ako je u paketu Java runtime za `.mny` (entitlementi iz odjeljka 2, `bundle.macOS.entitlements` → `Entitlements.plist`).
5. Updater ključ (`TAURI_SIGNING_PRIVATE_KEY`) ostaje isti i nema veze s Appleovim potpisom.

### Homebrew

- **`homebrew/cask` (službeni):** od Homebrewa 5.0 (studeni 2025.) zastavice `--no-quarantine` i `--quarantine` su ukinute, a cask-ovi koji ne prolaze Gatekeeper **isključuju se od rujna 2026.** (Homebrew 6.0 je to potvrdio). Dakle samo za **notariziranu** aplikaciju, a uz to vrijede Homebrewovi uvjeti poznatosti (zvjezdice, korisnici) za nove cask-ove.
- **Vlastiti tap** (`<korisnik>/homebrew-tap`, `brew install --cask <korisnik>/tap/money-assistant`): datoteka cask-a s URL-om izdanja i `sha256`, `auto_updates true` jer se aplikacija ažurira sama. Radi i s nepotpisanom aplikacijom, ali bez `--no-quarantine` korisnik i dalje mora kliknuti *Open Anyway*, pa za nepotpisanu aplikaciju nema prednosti pred `.dmg`-om.
- **Zaključak:** Homebrew tek nakon notarizacije, i to prvo kroz vlastiti tap.

## 5. Faze i procjena

| Faza | Sadržaj | Procjena |
|---|---|---|
| **0. Prvi build bez Maca** | identifikator za Mac; `tauri.macos.conf.json` (identifikator, `minimumSystemVersion`, ad-hoc potpis, za sada bez resursa `mny-export/`); workflow `macos.yml` (na push grane `macos` ili ručno: testovi i `.dmg` s `devtools` kao artefakt) | 1 dan |
| **1. Isprobavanje na Macu** | otvaranje, nova baza, otvaranje baze s Windowsa, Gmail (Keychain), backup, PDF računa, barkod, `createImageBitmap` i fotografije, font i registar, izbornik i Cmd+C/V; Gatekeeper i *Open Anyway*. Popravci na Windowsu, novi build, ponovno na Macu | 1–2 dana |
| **2. OCR s Visionom** | izmišljene slike računa u repozitoriju, `objc2-vision` u `ocr.rs`, test na macOS runneru, hrvatski ili latinica, mjerenje (dok. 06) | 2–4 dana |
| **3. `.mny` uvoz** | `build-bundle` i za Mac, JDK u poslu `macos`, resurs `mny-export/` natrag u paket, uvoz demo `.mny` datoteke na Macu. Ako zapne: izdanje bez uvoza, uvoz sakriven u sučelju | ~1 dan |
| **4. Izdanje za obje platforme** | posao `release` koji spaja artefakte i `latest.json`; ažuriranje sa stare na novu verziju na Macu; upute za Mac u README-u | ~1 dan |
| **Kasnije, ako zatreba** | Developer ID i notarizacija (+ potpis JVM-a i entitlementi za `.mny`) 1–2 dana + čekanje na Apple; Homebrew tap 0,5 dana | — |

Ukupno oko 6–9 radnih dana. Procjene su grube, za jednu osobu uz Claude, i uključuju čekanje na CI, ali ne i čekanje na Apple.

## Prvi konkretan korak

Odlučiti o **identifikatoru za Mac** (prijedlog: `hr.money.assistant`, samo u `tauri.macos.conf.json`, Windows ostaje `hr.money.app`). Zatim na novoj grani dodati `tauri.macos.conf.json` i posao `macos` u `release.yml` koji se pokreće **samo ručno** i daje ad-hoc potpisan `.dmg` (s `devtools`) kao artefakt. Postojeća izdanja za Windows pritom se ne mijenjaju. Prvi build u CI-ju pokazat će ima li problema s prevođenjem, a `.dmg` se onda isproba na Macu (faza 1).

## Otvorena pitanja

1. **Identifikator na Macu** (prijedlog `hr.money.assistant`) i prihvaća li ga Tauri u `tauri.macos.conf.json`. Odluka prije faze 0.
2. ~~Čita li Vision hrvatske znakove?~~ Djelomično: š i đ često ispadnu (vidi „Stanje”). Ostaje izmjeriti na pravim fotografijama računa.
3. `imageOrientation: "from-image"` u WKWebView-u: radi li na podržanim verzijama macOS-a? Provjerava se u fazi 1.
4. Pokreće li se Java iz paketa (`.mny` uvoz) bez dodatnog potpisa nakon *Open Anyway*? Provjerava se u fazi 3.
5. Pita li Keychain za Gmail token nakon svakog ažuriranja (ad-hoc potpis)? Ako to smeta, to je razlog za Developer ID.

## Izvori

- Tauri: [potpisivanje za macOS](https://v2.tauri.app/distribute/sign/macos/), [DMG](https://v2.tauri.app/distribute/dmg/), [paket aplikacije za macOS](https://v2.tauri.app/distribute/macos-application-bundle/), [updater](https://v2.tauri.app/plugin/updater/), [GitHub Actions](https://v2.tauri.app/distribute/pipelines/github/), [konfiguracija (datoteke po platformi)](https://v2.tauri.app/reference/config/), [CLI 2.6.0 (upozorenje za `.app` u identifikatoru)](https://v2.tauri.app/release/tauri-cli/v2.6.0/)
- Apple: [otvaranje aplikacije neidentificiranog developera (Open Anyway)](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unidentified-developer-mh40616/mac), [forum: macOS 15 uklanja Control-klik](https://developer.apple.com/forums/thread/768376), [upis u Developer Program](https://developer.apple.com/support/enrollment/), [notarizacija](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution), [hardened runtime](https://developer.apple.com/documentation/security/hardened-runtime), [forum: jezici VNRecognizeTextRequest](https://developer.apple.com/forums/thread/121048)
- [MacRumors: Sequoia i Gatekeeper](https://www.macrumors.com/2024/08/06/macos-sequoia-gatekeeper-security-change/), [Unpixel: jezici OCR-a na Macu](https://unpixel.tech/blog/ocr-languages/)
- Homebrew: [rasprava o isključivanju nepotpisanih cask-ova](https://github.com/orgs/Homebrew/discussions/6482), [primjer isključenog cask-a (sioyek)](https://github.com/ahrm/sioyek/issues/1666)
- GitHub: [migracija `macos-latest` na macOS 26](https://github.blog/changelog/2026-05-14-github-actions-upcoming-image-migrations), [macOS 26 runneri](https://github.blog/changelog/2026-02-26-macos-26-is-now-generally-available-for-github-hosted-runners/), [povlačenje macOS 13 (Intel)](https://github.blog/changelog/2025-09-19-github-actions-macos-13-runner-image-is-closing-down/)
- WebKit: [bug 231063](https://bugs.webkit.org/show_bug.cgi?id=231063), [bug 242137](https://bugs.webkit.org/show_bug.cgi?id=242137) (`createImageBitmap` i EXIF orijentacija)
- Java i notarizacija: [AdoptOpenJDK: JDK u notariziranoj aplikaciji](https://blog.adoptopenjdk.net/2019/07/bundling-adoptopenjdk-into-a-notarized-macos-application)
