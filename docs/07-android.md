# Android aplikacija: izrada, isporuka i ažuriranja

Datum: 2026-12-20. Status: u izradi. Napravljene su faza 0 (aplikacija se gradi i otvara na Androidu s lokalnom bazom, vidi „Faza 0 u praksi”) i faza 2a (jezgra sinkronizacije na desktopu). Nastavak na [04-arhitektura.md](04-arhitektura.md) (izbor Tauri 2 zbog Androida) i [06-ai-racuni.md](06-ai-racuni.md) (faza C: kamera, ML Kit, model na uređaju).

## Ukratko

- **Pristup:** isti projekt, **Tauri 2 mobile** (`tauri android init`). Isti React/TS kod, `@money/core` i `@money/db`, isti Rust backend. Samo ono što je vezano za Windows dobiva Android izvedbu kroz mali Kotlin plugin.
- **Isporuka:** prvo USB / APK za vlastiti mobitel. Zatim **Google Play, interni test** (do 100 testera, bez čekanja na pregled, ažuriranja automatski preko Playa). Javno objavljivanje tek ako zatreba: za novi osobni račun to traži zatvoreni test s 12 testera kroz 14 dana.
- **Ažuriranja:** Tauri updater ne radi na mobitelu (u `lib.rs` je već ograničen na desktop). Ažurira Google Play. Za APK izvan Playa služi provjera novog izdanja na GitHubu ili Obtainium.
- **Baza:** Android ima **svoju lokalnu bazu**, punu kopiju koja radi bez mreže. Povezuje se s mapom na **OneDriveu ili Google Driveu**, kroz koju se sinkronizira s desktopom. Kroz oblak ne putuje datoteka baze nego **paketi promjena**, a spajaju se po zapisima (poglavlje 3).
- **Najveći posao** nije sam Android nego **sinkronizacija** i **sučelje za mali zaslon**.

## 1. Pristup: Tauri 2 mobile

| Opcija | Za | Protiv |
|---|---|---|
| **Tauri 2 mobile** (preporuka) | isti kod i testovi; arhitektura je zbog toga i odabrana (dok. 04); Android je stabilna platforma Tauri 2; nativni dijelovi kroz Kotlin pluginove; Rust naredbe (`db_batch`, `quotes`) rade i na Androidu | mobilnih pluginova je manje nego za desktop; ponešto (OAuth, kamera) treba napisati u Kotlinu |
| Capacitor / React Native | zreliji mobilni ekosustav | drugi projekt, Rust backend se ne može ponovno koristiti, dvostruko održavanje |
| Nativni Kotlin (Compose) | najbolji UX i pristup sustavu | sve iznova, `@money/core` i `@money/db` se ne mogu koristiti |

Tauri se pokreće na Androidu kroz sistemski WebView (Android System WebView / Chrome). `pdf.js` i `zxing-wasm` već rade u WebView-u (dok. 05), a Vite je pripremljen za razvoj na mobitelu (`TAURI_DEV_HOST` u `vite.config.ts`).

## 2. Što se na Androidu mijenja

| Dio | Desktop danas | Android |
|---|---|---|
| **Baza (SQLite)** | `tauri-plugin-sql` otvara datoteku po putu koji korisnik odabere | Plugin radi, ali baza mora biti u **privatnoj mapi aplikacije** (app data). Datoteka iz birača (`content://` URI) ne može se otvoriti izravno kao SQLite: kopira se unutra (uvoz) i van (izvoz ili dijeljenje). Zaslon dobrodošlice dobiva Android tok: „Poveži OneDrive” / „Poveži Google Drive” / „Uvezi bazu” / „Nova baza”. |
| **Sinkronizacija** | baza leži u OneDrive mapi, OneDrive klijent je sinkronizira | Paketi promjena u mapi na OneDriveu ili Google Driveu (poglavlje 3). Desktop piše u tu mapu na disku, a Android preko Microsoft Grapha (prijava preko **MSAL Androida**) ili Google Drive API-ja. |
| **OCR** | Windows OCR (`ocr.rs`, `#[cfg(windows)]`) | **ML Kit Text Recognition v2** (latinica, hrvatski podržan, ~4 MB u APK-u) u Kotlin pluginu, s istim naredbama (`receipt_ocr`, `bill_ocr`). Tok „Dodaj trošak” i parser ostaju isti. |
| **Kamera i fotografije** | `<input type=file accept=image/*>` otvara dijalog | Isti `<input capture="environment">` na Androidu bi trebao otvoriti kameru ili galeriju. Ako to WebView u Tauriju ne podržava, mali plugin s `ActivityResultContracts.TakePicture` / `PickVisualMedia`. **Provjeriti prvo.** |
| **Gmail** | OAuth s preglednikom i localhost povratkom, token u Windows Credential Manageru (`keyring`) | Localhost povratak na mobitelu ne radi, a `keyring` nema Android pozadinu. Preporuka: **Gmail ostaje na desktopu**, a računi stižu na mobitel kroz sinkroniziranu bazu. Kasnije, ako zatreba: Google Identity Services `AuthorizationClient` (scope `gmail.readonly`) u Kotlin pluginu. `gmail.readonly` je ograničen scope: za javnu objavu treba Googleova provjera i sigurnosna procjena, a u statusu *Testing* najviše 100 korisnika. |
| **Otvaranje poveznica i datoteka** | crate `open` (`links.rs`, `gmail.rs`) | zamijeniti s `tauri-plugin-opener` (radi i na mobitelu) ili ograničiti na desktop |
| **.mny uvoz** | Java + mdbtools (`mny.rs`) | **samo desktop** (`#[cfg(desktop)]`), u sučelju se ne prikazuje |
| **Backup u mapu, ažuriranja** | `backup.rs`, `tauri-plugin-updater` | backup je desktop funkcija (na mobitelu ga zamjenjuje sinkronizacija); updater je već ograničen na desktop |
| **Tečajevi i cijene** | `reqwest` + rustls | radi bez promjena (dozvola `INTERNET`) |
| **Sučelje** | sidebar, široki registar, modalni dijalozi, `@media` tek na 1250 px | **najviše posla:** donja navigacija ili ladica umjesto sidebara; registar kao popis kartica (datum, primatelj, iznos) s otvaranjem detalja; dijalozi preko cijelog zaslona; veće dodirne površine; tipka *Natrag* zatvara dijalog; tipkovnica ne smije prekriti polje. Početna i „Dodaj trošak” su prvi zasloni koje treba prilagoditi. |

Rust moduli koji se na Androidu ne prevode (`mny`, dio `gmail`, `keyring`, `open`) dobivaju `#[cfg(desktop)]`, kao što je to već napravljeno za updater. `windows` crate je već samo za Windows.

## 3. Sinkronizacija baze (prijedlog)

### Načela

1. **Svaki uređaj ima svoju bazu** (repliku). Android je u privatnoj mapi aplikacije, a desktop ostaje gdje je i danas. Aplikacija uvijek radi nad lokalnom bazom, pa i bez mreže.
2. **Datoteka baze ne sinkronizira se između uređaja koji u nju pišu.** Dva pisca iste `.db` datoteke preko OneDrivea znače „conflicted copy” ili tiho pregaženu stranu. Kroz oblak putuju samo **paketi promjena**: male, **nepromjenjive** datoteke. Svaki uređaj piše samo u svoju podmapu, pa ni OneDrive ni Drive nikad ne vide dva pisca iste datoteke.
3. **Spajanje po zapisu**, uz pravilo da **zadnja izmjena pobjeđuje** (LWW) i hibridni sat. Cjeline (transakcija sa splitovima, prijenos s parom, ponavljajuća stavka sa splitovima) spajaju se kao cjelina. Pregažena verzija se ne gubi nego ide u popis sukoba.
4. **Oblak je samo spremište datoteka.** Isto sučelje (`list`, `get`, `put`, `delete`) imaju mapa na disku, OneDrive (Graph) i Google Drive, a logika sinkronizacije je u `@money/db`, testirana s dvije `NodeDb` baze.

Za jednog korisnika s dva ili tri uređaja to je dovoljno i jednostavno. Ne treba vlastiti poslužitelj ni CRDT biblioteka.

### Mapa u oblaku

```
Money Assistant/                     (OneDrive: Apps/Money Assistant; Drive: mapa koju aplikacija stvori)
  group.json                         ID grupe: mapa pripada samo jednoj bazi i njezinim kopijama
  replicas/<replicaId>/
    info.json                        ime uređaja („Desktop”, „Pixel 9”), verzija sheme, zadnji izvoz
    000000000001-000000000042.jsonl  paket promjena: lokalni brojevi 1–42, nikad se ne mijenja
    000000000043-000000000051.jsonl
  snapshots/
    20261220-171224-<replicaId>.db   cijela baza (VACUUM INTO), za prvo povezivanje
    20261220-171224-<replicaId>.json koje pakete pokriva: { replicaId: zadnji broj, ... }
```

Baza ima oko 1,6 MB, a paket od nekoliko troškova par KB, pa se ništa ne sažima.

### Bilježenje promjena

Nova migracija dodaje lokalne tablice koje se same ne sinkroniziraju:

| Tablica | Sadržaj |
|---|---|
| `sync_meta` | `replica_id`, hibridni sat (`hlc`), sljedeći lokalni broj promjene, zastavica `applying` |
| `sync_row` | za svaki sinkronizirani red: `tbl`, `pk`, `hlc`, `replica`, `deleted`, `seq` (lokalni broj zadnje promjene) |
| `sync_peer` | za svaki drugi uređaj: do kojeg je broja primijenjen |
| `sync_conflict` | pregažene verzije (tablica, ključ, obje verzije, vrijeme), za pregled u postavkama |

**Okidači (triggers)** `AFTER INSERT/UPDATE/DELETE` na sinkroniziranim tablicama upisuju red u `sync_row` s novim `hlc` i `seq`. Kad se primjenjuju tuđe promjene, okidači se preskaču (`WHEN (SELECT applying FROM sync_meta) = 0`). Okidači hvataju svaku izmjenu, bez obzira koji dio koda piše (`write.ts`, `payees.ts`, `budget.ts`, uvoz...), pa se postojeći kod ne mijenja. Generiraju se iz popisa tablica i nakon svake migracije ponovno stvore.

Sinkroniziraju se sve tablice podataka (`account`, `category`, `payee`, `txn`, `txn_split`, `recurring*`, `security`, `security_trade`, `budget*`, `setting`, pravila za račune). Sinkroniziraju se i cijene (`holding_price`, `security_price`), jer među njima ima i ručno upisanih. Ne sinkroniziraju se samo tablice `sync_*`.

**Hibridni sat:** `hlc = max(sada_ms, zadnji_hlc + 1)`. Pri primanju tuđe promjene vrijedi `zadnji_hlc = max(zadnji_hlc, tuđi_hlc)`. Tako mobitel kojemu sat kasni minutu ne gubi novije izmjene. Kod istog `hlc` odlučuje `replica_id`.

### Izvoz i uvoz

Uvijek se **prvo izvozi, zatim uvozi**, pa vlastite promjene ne mogu nestati.

**Izvoz:** svi `sync_row` s `seq` većim od zadnjeg izvezenog. Za svaki se uzme **trenutno stanje reda**, pa deset izmjena istog troška daje jedan zapis. Brisanje postaje zapis `deleted`. Iz toga nastaje `<od>-<do>.jsonl` u vlastitoj podmapi. Prvi red je zaglavlje s verzijom sheme, a zapis izgleda ovako: `{"t":"txn","k":["…"],"h":…,"r":"…","d":0,"row":{…},"ch":{"txn_split":[…]}}`.

**Uvoz:** za svaki drugi uređaj pročitaju se paketi iza zabilježenog broja, redom. Za svaki zapis:

- ako je tuđi `hlc` noviji od lokalnog `sync_row.hlc`, red se upiše ili obriše i `sync_row` se ažurira;
- ako je stariji, red se preskače, a ako se sadržaj razlikuje, upisuje se u `sync_conflict`;
- sve unutar jedne transakcije s `PRAGMA defer_foreign_keys = ON`, pa redoslijed (split prije transakcije) nije bitan.

Ako u nizu nedostaje paket (obrisan je jer ga snimka već pokriva), uređaj se ponovno postavlja iz najnovije snimke. Vlastite promjene su prije toga već izvezene, pa se ništa ne gubi.

### Pravila spajanja koja su specifična za ovu aplikaciju

| Slučaj | Rješenje |
|---|---|
| Transakcija i njezini splitovi izmijenjeni na dva uređaja | spajanje po **cjelini**: korijen (`txn`) nosi `hlc`, a pobjednik donosi i sve svoje `txn_split` / `security_trade` redove, dok se gubitnikovi brišu. Isto vrijedi za `recurring` + `recurring_split` i za prijenos (oba `txn` reda para). |
| **Automatski unos ponavljajućih stavki** pri pokretanju na oba uređaja | inače dvostruki trošak. Rješenje: **deterministički ID** instance (UUIDv5 od `recurring_id` + `recurring_instance`). Oba uređaja stvore isti red, a LWW ih spoji u jedan. |
| Isti novi primatelj („Konzum”) stvoren na oba uređaja | dva reda s različitim ID-jem. Poslije uvoza aplikacija predloži spajanje istoimenih (postojeća funkcija spajanja primatelja). Isto vrijedi za kategorije. |
| Brisanje na jednom uređaju, izmjena na drugom | LWW po `hlc`: novija radnja pobjeđuje, a druga verzija ide u `sync_conflict`. |
| Različita verzija sheme | `info.json` i svaki paket nose `user_version`. Uređaj sa starijom shemom ne primjenjuje novije pakete nego javi „ažuriraj aplikaciju”. Migracije se izvode na svakom uređaju posebno i ne bilježe se kao promjene. |
| Vraćena sigurnosna kopija ili kopirana `.db` | ima stari `replica_id` i stari brojač. Ako u oblaku za taj `replica_id` već postoje veći brojevi, baza dobiva **novi `replica_id`** i nastavlja kao novi uređaj. |

### Povezivanje novog uređaja

1. Desktop spremi **snimku** pri uključivanju sinkronizacije i zatim jednom tjedno (`VACUUM INTO`, kao sigurnosna kopija). U mapi se čuvaju tri zadnje.
2. Android se poveže s oblakom, preuzme najnoviju snimku i otvori je kao svoju bazu s **novim `replica_id`**. Zatim primijeni pakete iza onoga što snimka pokriva.
3. Vlastite pakete koje pokriva i najstarija od tri čuvane snimke uređaj briše. Uređaj koji je bio isključen dulje od toga (otprilike 2–3 tjedna) dobiva poruku da napravi novu bazu iz mape. Njegove promjene su prije toga već poslane.

Baza koja je nastala neovisno („Nova baza” na mobitelu) ne može se poslije spojiti, jer kategorije i računi imaju druge ID-jeve. Zato **faza 1 počinje uvozom kopije desktop baze**. Budući da tablice i okidači za sinkronizaciju postoje od početka, promjene napravljene na mobitelu prije faze 2 zabilježene su i pošalju se kad se sinkronizacija uključi.

### Transport

| | Desktop | Android | Ovlasti |
|---|---|---|---|
| **OneDrive** (preporuka, prvi) | **obična mapa na disku**: `%OneDrive%\Apps\Money Assistant`, a OneDrive klijent je sinkronizira. Bez API-ja i prijave, radi i bez mreže. | Microsoft Graph (`/me/drive/special/approot/children`), prijava **MSAL Android** (Kotlin plugin) | `Files.ReadWrite.AppFolder`: aplikacija vidi **samo svoju mapu**, a ne cijeli OneDrive |
| **Google Drive** | **Drive API** (OAuth kao danas za Gmail). Lokalna mapa Google Drivea ne može se koristiti jer datoteke koje stvori klijent Drivea nisu vidljive uz `drive.file`. | Drive API, prijava preko Google Identity `AuthorizationClient` | `drive.file`: samo datoteke koje je aplikacija stvorila. To je neosjetljiv scope, pa ne treba Googleova provjera ni ponovna prijava svakih 7 dana (to vrijedi za aplikacije u statusu *Testing*). Zato treba poseban Cloud projekt, odvojen od Gmaila. *Provjeriti pri izradi.* |

Mapa u oblaku bira se jednom, na svakom uređaju u postavkama („Sinkronizacija: OneDrive / Google Drive / isključeno”). Svi uređaji moraju koristiti istu.

**Kada se sinkronizira** (na desktopu je tako napravljeno): pri otvaranju baze, 20 s nakon zadnje izmjene, svakih 5 minuta, pri povratku prozora u prvi plan i pri zatvaranju. Svaki put se izvozi i uvozi. Stanje je u Postavkama: zadnja sinkronizacija, promjene za slanje, drugi uređaji i sukobi. Na mobitelu još dolazi „povuci za osvježavanje”, a možda i mali status na početnoj.

### Privatnost

Sinkronizacija je **isključena dok je korisnik ne uključi**, a podaci idu samo u **njegov vlastiti** OneDrive ili Drive. Ništa ne ide na naš poslužitelj, jer ga nema. To vrijedi i danas, jer desktop baza već leži u OneDriveu. Opcionalno, u kasnijoj fazi: **zaporka za sinkronizaciju**, s kojom se paketi i snimke šifriraju prije slanja (AES-GCM iz WebCrypto API-ja, ključ iz PBKDF2). Bez zaporke ni Microsoft ni Google ne mogu čitati sadržaj, ali izgubljena zaporka znači da se novi uređaj ne može povezati. `PRIVACY.md` treba dopuniti kad se ovo izradi.

### Gdje u kodu

- `packages/db/src/sync/`: migracija, generiranje okidača, `exportChanges`, `applyChanges`, `bootstrapFromSnapshot` i pravila cjelina. Testovi s dvije ili tri `NodeDb` baze: istovremene izmjene, brisanja, splitovi, automatski unos na oba uređaja, nedostajući paket.
- `apps/money/src/sync/`: sučelje `SyncStore` i izvedbe `FolderStore` (Tauri fs), `OneDriveStore`, `GoogleDriveStore`, raspored sinkronizacije i status u sučelju.
- Kotlin plugin: MSAL i Google `AuthorizationClient` vraćaju samo pristupni token. HTTP pozivi idu kroz Rust (`reqwest`) kao kod tečajeva.

### Zašto ne nešto drugo

| Alternativa | Zašto ne |
|---|---|
| Cijela `.db` datoteka preko OneDrivea s ETagom | izmjena na mobitelu bez mreže i istodobna izmjena na desktopu → mora se odbaciti jedna strana cijela; datoteka otvorena na desktopu (WAL) može se poslati nedosljedna |
| Mobitel samo šalje nove troškove (dnevnik), desktop ih upisuje | jednostavnije za prvi korak, ali mobitel ne vidi promjene s desktopa bez kopiranja cijele baze, a svaka nova vrsta izmjene (brisanje, uređivanje) traži novi format. Opisani paketi su isto to, samo općenito. |
| cr-sqlite / CRDT po stupcima | proširenje SQLite-a koje treba prevesti za Android i desktop, s malo održavanja; za jednog korisnika preciznost po stupcu ne vrijedi te složenosti |
| Vlastiti poslužitelj (.NET) | posao i trošak održavanja, a podaci bi izašli iz korisnikova oblaka. Moguće kasnije, uz isti format paketa. |

## 4. Lokalna priprema (Windows)

1. **Bez Android Studija** (tako je napravljeno): JDK 17 (Microsoft Build of OpenJDK) i Android *Command-line Tools*, a kroz `sdkmanager`: `platform-tools`, `platforms;android-36`, `build-tools;36.0.0`, `ndk;29.0.14206865`. Android Studio (SDK Manager) daje isto, uz IDE i emulator.
2. **Varijable okruženja** (korisničke), kako su postavljene:
   - `JAVA_HOME` = `C:\Program Files\Microsoft\jdk-17.0.21.103-hotspot` (uz Android Studio: `...\Android Studio\jbr`)
   - `ANDROID_HOME` = `C:\Android\Sdk`
   - `NDK_HOME` = `%ANDROID_HOME%\ndk\29.0.14206865`
3. **Rust targeti:**
   ```powershell
   rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
   ```
4. **Projekt** (jednom, na posebnoj grani): `pnpm --filter money tauri android init`. To stvori `apps/money/src-tauri/gen/android` (Gradle projekt), koji se **commita**. Izlazi builda i `keystore.properties` idu u `.gitignore`.
5. **Pokretanje:**
   - Pravi mobitel: *Opcije za razvojne programere* → *USB debugging*, kabel, pa `pnpm --filter money tauri android dev`. Vite se posluži preko mreže, a promjene se vide odmah.
   - Ili emulator (*Device Manager*, x86_64 slika s Androidom 15 ili 16).
6. Na desktopu razvojna verzija ima svoj identifikator (`tauri.dev.conf.json`, `hr.money.app.dev`). Na Androidu je identifikator ujedno Kotlin paket generiranog projekta (`hr.money.app`), pa `tauri android dev` i debug APK koriste isti. Prije instalacije verzije s Playa (drugi potpis) debug verziju treba deinstalirati, ili joj kasnije dati `applicationIdSuffix = ".dev"` u `build.gradle.kts`.

## 5. Potpisivanje

- **Ključ za izdanja** (keystore) radi se jednom, jer Android instalira ažuriranje samo ako je potpisano **istim ključem** kao instalirana aplikacija:
  ```powershell
  keytool -genkeypair -v -keystore $env:USERPROFILE\.android\money-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias money
  ```
- Čuva se **izvan repozitorija** (kao updater ključ, vidi README), a kopija lozinke i datoteke ide u upravitelj lozinki. Za GitHub Actions idu tri tajne: `ANDROID_KEYSTORE_BASE64` (datoteka u base64), `ANDROID_KEY_ALIAS` (`money`) i `ANDROID_KEY_PASSWORD` (ista lozinka za spremište i ključ). Za lokalni release build: `gen/android/keystore.properties` sa `storeFile`, `keyAlias` i `password`. Ta je datoteka u `.gitignore`, a čita je `app/build.gradle.kts`.
- Debug APK (`tauri android dev`, `--debug`) potpisan je debug ključem s ovog računala. Prije prve instalacije APK-a iz izdanja treba ga deinstalirati, jer se ključevi razlikuju. Tom prilikom se briše i baza na mobitelu.
- **Play App Signing** (zadano na Playu): Google čuva ključ kojim potpisuje aplikaciju za korisnike, a mi samo upload ključ. Izgubljen upload ključ može se zamijeniti preko podrške. Izgubljen ključ za APK izvan Playa znači da se postojeće instalacije ne mogu ažurirati.
- `versionCode` mora rasti sa svakim izdanjem. Tauri ga izvodi iz `version` u `tauri.conf.json` (može se i postaviti ručno), pa ostaje isti tok verzija kao na desktopu.

## 6. Distribucija i ažuriranja

| Kanal | Što treba | Ažuriranja | Za koga |
|---|---|---|---|
| **USB / APK** | ništa | ručno | razvoj, prvi dani |
| **Google Play, interni test** (preporuka) | račun Play Console (jednokratno 25 USD, provjera identiteta), AAB, kratak opis, pravila privatnosti (`PRIVACY.md`), obrazac *Data safety* | **automatski preko Playa**, a po želji i Play In-App Updates API za poruku „nova verzija” | korisnik i obitelj, do 100 testera, bez čekanja pregleda |
| **Google Play, javno** | sve gore + za osobni račun otvoren nakon 13. 11. 2023. **zatvoreni test s najmanje 12 testera kroz 14 dana**, zatim pregled; `targetSdk` 36 (obavezno za nove aplikacije i ažuriranja od 31. 8. 2026.) | automatski | svi |
| **APK na GitHub Releases** | potpisani APK u izdanju | aplikacija pri pokretanju provjeri najnovije izdanje i ponudi preuzimanje, ili korisnik koristi Obtainium | tko ne želi Play |

Bitno za APK izvan Playa: Google uvodi **provjeru developera** za aplikacije na certificiranim Android uređajima, i za instalaciju izvan Playa. Od 30. 9. 2026. vrijedi u Brazilu, Indoneziji, Singapuru i Tajlandu, a globalno 2027. Bez registriranog developera instalacija ide kroz otežani „advanced flow” (čekanje 24 h) ili ADB. Račun Play Consolea pokriva i tu registraciju, pa je **Play račun potreban u svakom slučaju**. F-Droid ne dolazi u obzir jer ML Kit i Gemini Nano nisu otvoreni kod.

Izvori: [Play: zahtjev za testiranjem za nove osobne račune](https://support.google.com/googleplay/android-developer/answer/14151465), [Play: ciljna API razina](https://support.google.com/googleplay/android-developer/answer/11926878), [Android: target SDK](https://developer.android.com/google/play/requirements/target-sdk), [Android Authority: raspored provjere developera](https://www.androidauthority.com/android-sideloading-changes-timeline-3679204/), [Tauri: razvoj mobilnih pluginova](https://v2.tauri.app/develop/plugins/develop-mobile/), [Tauri: deep linking](https://v2.tauri.app/plugin/deep-linking/).

## 7. CI (GitHub Actions) i ažuriranja na Androidu

Napravljeno: posao **`android`** u `release.yml` (ubuntu-latest) gradi APK za arm64 uz Windows i macOS:

1. Keystore iz tajni zapiše u privremenu datoteku i napiše `gen/android/keystore.properties`. Bez tih tajni posao ne uspije, a izdanje izlazi bez APK-a (uz upozorenje).
2. JDK 17, `sdkmanager` (platforma 36, build-tools 36, NDK 29.0.14206865), Rust s targetom `aarch64-linux-android`.
3. `pnpm --filter money tauri android build --apk --target aarch64` daje potpisan `app-universal-release.apk` (oko 12 MB). Dodaje se izdanju kao `MoneyAssistant_<verzija>_android-aarch64.apk`.
4. APK se potpisuje i ključem za ažuriranja (`tauri signer sign`), pa unos **`android-aarch64`** u `latest.json` ima isti oblik kao `windows-x86_64` i `darwin-aarch64`.

**Ažuriranje u aplikaciji** (Postavke → Ažuriranja, i provjera pri pokretanju kao na desktopu):

- `src-tauri/src/apk_update.rs` čita `latest.json` najnovijeg objavljenog izdanja i uspoređuje verziju. Ako je novija i ima unos `android-aarch64`, nudi „Preuzmi i instaliraj”.
- APK se preuzima samo s `github.com/dankocrnkovic/MoneyAssistant/releases/download/`, u cache aplikacije. `ApkInstallPlugin.kt` (app-lokalni Tauri plugin, kroz `FileProvider`) otvara sustavni instalacijski dijalog. Za to treba dozvola `REQUEST_INSTALL_PACKAGES`.
- Android prvi put traži dopuštenje „Instaliraj nepoznate aplikacije” za Money Assistant, a zatim potvrdu. Instalira samo APK potpisan istim ključem kao instalirana aplikacija. **Play Protect** blokira APK iste aplikacije s drugim potpisom kao štetan (to se vidjelo pri probi s testnim ključem). Pri prvoj instalaciji nepoznatog APK-a može upozoriti, i tada treba odabrati „Ipak instaliraj”.
- Za Google Play kasnije: Play ažurira sam, a `REQUEST_INSTALL_PACKAGES` Play dopušta samo uz posebno obrazloženje. Build za Play zato tu dozvolu i provjeru izdanja na GitHubu treba isključiti.
- Po želji kasnije: Play Console upload preko `r0adkll/upload-google-play` sa servisnim računom (`PLAY_SERVICE_ACCOUNT_JSON`).

## 8. Faze i procjena

| Faza | Sadržaj | Procjena |
|---|---|---|
| **0. Pokreni** ✅ napravljeno | priprema okruženja, `tauri android init` na grani, desktop-only moduli pod `#[cfg(desktop)]`, aplikacija se otvara na mobitelu s lokalnom novom bazom | 1–2 dana |
| **1. Upotrebljivo na mobitelu** | uvoz kopije desktop baze i izvoz, Početna, registar kao popis, „Dodaj trošak” i dijalozi za mali zaslon, tipka Natrag | 1–2 tjedna |
| **2a. Sinkronizacija, jezgra** ✅ napravljeno | migracija sa `sync_*` tablicama i okidačima, deterministički ID-jevi ponavljajućih instanci, izvoz, uvoz, cjeline, snimke, testovi s više `NodeDb` baza, `FolderStore` na desktopu. Isprobava se s dvije desktop baze (prava i razvojna) preko iste OneDrive mape. | 4–6 dana |
| **2b. Sinkronizacija, Android** ✅ napravljeno | Kotlin plugin za MSAL, `OneDriveStore` (Graph), povezivanje iz snimke, status i popis sukoba u sučelju (vidi „OneDrive na Androidu”) | 4–6 dana |
| **2c. Google Drive** (po želji) | `GoogleDriveStore` na oba uređaja, Google `AuthorizationClient` na Androidu | 2–3 dana |
| **3. Računi s kamerom** ✅ napravljeno | kamera, ML Kit plugin, isti tok „Dodaj trošak” (faza C iz dok. 06). Kamera radi kroz `<input capture>`. `OcrPlugin.kt` (ML Kit Text Recognition 16.0.1, latinični model u APK-u) spaja retke po visini kao desktop OCR. `bill_ocr` ga zove s putom, a `receipt_ocr_data` s fotografijom u base64, jer Androidov IPC ne šalje sirove bajtove. | 3–5 dana |
| **4. Isporuka** | keystore, CI posao, Play Console i interni test | 2–4 dana (+14 dana testa za javnu objavu) |
| **5. Opcionalno** | Gemma 4 / Gemini Nano (dok. 06), Gmail na mobitelu, javna objava | po potrebi |

Procjene su grube, za jednu osobu uz Claude, i ne uključuju čekanje na Google.

## Faza 0 u praksi

Napravljeno 2026-12-20, na grani `claude/android-phase0-907a97`.

- **`tauri android init`** je stvorio `apps/money/src-tauri/gen/android` (commitan). U `.gitignore` su `gen/schemas`, izlazi builda, `.gradle`, `local.properties`, `keystore.properties`, `*.jks` i `*.keystore`. Gradle projekt je za `compileSdk`/`targetSdk` 37, a spušten je na **36**, jer je to instalirana platforma i ono što Play traži.
- **Rust:** `gmail`, `mny` i `links` su pod `#[cfg(desktop)]`, a `keyring`, `open`, `getrandom` i `base64` su ovisnosti samo za desktop (uz updater i process). Datoteke računa (`bill_pdf`, `bill_import`, putanje pod `bills/`) izdvojene su iz `gmail.rs` u **`bills.rs`**, koji se prevodi svugdje. `bill_open` (sustavni preglednik) je samo desktop. `ocr.rs` već vraća „nema OCR-a” izvan Windowsa, a `sync.rs`, `prefs.rs`, `backup.rs`, `batch.rs` i `quotes.rs` prevode se bez promjena. Naredbe samo za desktop registriraju se uz `#[cfg(desktop)]` unutar `generate_handler!`.
- **Dozvole:** `updater:default` i `process:allow-restart` premještene su u `capabilities/desktop.json` s `platforms: windows, macOS, linux`, jer na Androidu ti pluginovi ne postoje.
- **Resursi:** `tauri.android.conf.json` miče `mny-export` (Java alat za .mny) iz paketa za Android.
- **Sučelje:** `onAndroid` u `db.ts` (Tauri + „Android” u user agentu, bez dodatnog plugina). Na Androidu se ne prikazuju: uvoz .mny, birač datoteke baze, sigurnosna kopija u mapu, Gmail, ažuriranja i sinkronizacija kroz mapu (dolazi s OneDriveom u fazi 2b). Zaslon dobrodošlice nudi samo **„Nova baza na ovom uređaju”**: `money.db` u `appDataDir()`. Ako datoteka već postoji, otvara se ona.
- **Build:** `pnpm tauri android build --apk --debug --target aarch64` daje `gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk` (oko 200 MB, debug sa simbolima). Prvi build traje nekoliko minuta. Kotlinove inkrementalne cache datoteke ne mogu se zatvoriti kad su projekt (U:) i Cargo registar (C:) na različitim diskovima, pa je u `gradle.properties` `kotlin.incremental=false`.
- **Rub zaslona:** od `targetSdk` 35 Android crta aplikaciju i ispod statusne i navigacijske trake (edge-to-edge), pa je naslov ulazio pod sat. `MainActivity.kt` zato sadržaju dodaje razmak za trake, izrez kamere i tipkovnicu (`WindowInsetsCompat`), pa stranica ne treba `safe-area-inset`. `windowBackground` u temama (svijetla i tamna) jednak je pozadini stranice, pa su trake iste boje kao aplikacija.
- **Isprobano** na Samsung Galaxy S23 (Android 17, WebView 159): nova baza u `/data/user/0/hr.money.app/money.db`, novi račun, trošak (spremanje kroz `db_batch`), Početna, Postavke bez kartica samo za desktop. Polja ostaju vidljiva iznad tipkovnice.
- **R8 i ML Kit (samo release):** ML Kit svoje `ComponentRegistrar` klase stvara refleksijom, a AGP 9 konstruktor čuva samo ako ga pravilo izričito traži. Bez pravila u `proguard-rules.pro` čitanje svake fotografije pada u izdanju, a u debug APK-u radi. Zato promjene u nativnim pluginovima treba isprobati i na release APK-u.
- **Instalacija bez dev poslužitelja:** `adb install -r <apk>`, pa ikona „Money Assistant” na mobitelu. Debug APK nosi i sučelje, pa ne treba Vite.

Ostaje za fazu 1: uvoz kopije desktop baze (birač daje `content://`, pa se datoteka kopira u mapu aplikacije), izvoz, poveznice u „O aplikaciji” (na Androidu idu kroz `window.open`, provjeriti) i otvaranje PDF-a računa (`bill_open` nema na Androidu).

## OneDrive na Androidu (faza 2b)

Napravljeno 2026-12-20 i isprobano na Galaxy S23 s bazom s računala.

- **Registracija aplikacije** (jednom, kod izdavača, ne kod svakog korisnika): Microsoft Entra, aplikacija „Money Assistant”, *Personal Microsoft accounts only*, client ID `2676b8df-1ad4-4a0d-9c64-ab9e84f34903`. Za platformu Android upisani su paket `hr.money.app` i hash potpisa za release ključ (`TF0GTTiJ8FAwB0lpxnifdGDWQQI=`) i debug ključ ovog računala (`7NqDovz9pCrZCdpByCuYCCwukNI=`). Dozvole (delegated): `Files.ReadWrite` i `offline_access`. Client ID nije tajna.
- **Prijava:** `MsalPlugin.kt` (MSAL 8.7.1, jedan račun). Konfiguracija je u `res/raw/msal_config.json` posebno za debug i release, jer redirect URI sadrži hash potpisa. Ista vrijednost ide i u `msalSignatureHash` u `build.gradle.kts`, za `BrowserTabActivity` u manifestu. MSAL treba Microsoftov Maven feed za `display-mask` (`build.gradle.kts`).
- **Mapa:** `onedrive.rs` radi istih šest operacija kao mapa na disku (`list`, `readText`, `writeText`, `remove`, `putFile`, `getFile`), nad `Apps/Money Assistant` korisnikova OneDrivea preko Graphove adrese po putu. **Zašto `Files.ReadWrite`, a ne `Files.ReadWrite.AppFolder`:** mapu `Apps\Money Assistant` napravio je korisnik (desktop), pa bi App Folder mogao dobiti novu mapu „Money Assistant 1”. Token ostaje u Rustu i nikad ne ide u web view.
- **U aplikaciji:** mapa za sinkronizaciju na Androidu je `onedrive:Apps/Money Assistant` (`ONEDRIVE` u `sync.ts`), a `storeFor` bira OneDrive ili mapu na disku. Na zaslonu dobrodošlice je „Baza s računala preko OneDrivea”, a u Postavkama → Sinkronizacija prijava, „Nova baza iz OneDrivea”, stanje i odjava. Mobitel sinkronizira pri otvaranju, 20 s nakon izmjene, svakih 5 minuta i kad se aplikacija vrati u prvi plan.
- Privremene datoteke (snimka) idu u cache aplikacije, jer Androidov sustavni temp nije njezin. Ime uređaja u mapi je model mobitela.

## Otvorena pitanja

1. **Sinkronizacija:** predložena su lokalna baza na svakom uređaju i paketi promjena (poglavlje 3). Još treba potvrditi: OneDrive prvi pa Google Drive, ili oba odmah? Treba li zaporka za šifriranje već u prvoj verziji?
2. ~~Radi li kamera kroz `<input type=file>` bez plugina?~~ **Radi** (provjereno u fazi 0): `capture="environment"` otvara kameru, a QR fiskalnog računa čita se u WebView-u. OCR-a na Androidu još nema (`receipt_ocr` vraća „nema OCR-a”), pa tekst računa dolazi s ML Kitom u fazi 3.
3. Treba li Gmail na mobitelu ili su dovoljni računi kroz sinkroniziranu bazu?
4. Play Console na osobni račun ili na organizaciju (organizacija nema pravilo 12 testera, ali traži D-U-N-S broj)?
5. Najmanja podržana verzija Androida (Tauri zadano minSdk 24, ML Kit 23, Gemini Nano samo noviji uređaji).
