# Zaštita lozinkom i računi na OneDriveu

Datum: 2026-12-22, dopunjeno 2026-12-23 (računi na OneDriveu). Status: **izrađeno 2026-12-23** (faze 0–3), provjereno na Windowsu; Mac, stvarni mobitel i stvarni OneDrive još nisu isprobani. Poglavlja 1–7 su plan kakav je prihvaćen, a gdje se izvedba razlikuje, vrijedi odjeljak „Izvedba”. Nastavak na [04-arhitektura.md](04-arhitektura.md) i na poglavlje 3 u [07-android.md](07-android.md) (sinkronizacija i otvoreno pitanje o zaporci za šifriranje). Stanje koda: verzija 0.2.1; sync se od 0.1.8 nije mijenjao.

Oznake: **[izvor]** je tvrdnja s poveznicom, **[kod]** je pročitano u našem kodu ili u kodu biblioteke koju koristimo, **[isprobano]** je pokrenuto na umjetnoj bazi, a **[nije provjereno]** treba potvrditi u fazi 0.

## Cilj

Kopirana baza (USB, sigurnosna kopija, OneDrive) **ne smije se moći otvoriti na drugom mjestu**. Aplikacija se na vlastitom uređaju otvara **bez upisivanja lozinke**, kao i danas.

## Ukratko

- **Baza je stvarno šifrirana** (SQLCipher). Ključ se čuva u zaštićenom spremištu sustava na uređaju, pa se aplikacija otvara sama. Datoteka bez tog spremišta traži lozinku.
- **Lozinka se upisuje rijetko:** pri postavljanju, jednom na svakom novom uređaju, pri otvaranju kopije drugdje te pri promjeni i micanju.
- **Jedna lozinka za sve:** štiti bazu na uređaju, sigurnosne kopije i datoteke na OneDriveu. Budući da se ne upisuje svaki dan, može biti duga, a aplikacija ponudi generiranu.
- **Sync ne prenosi lozinku, ali prenosi da se promijenila.** Drugi uređaj pri sljedećoj sinkronizaciji jednom zatraži novu. Dotad normalno radi s lokalnom bazom.
- **OneDrive mora biti dio iste zaštite.** Inače u mapi za sync i dalje leži čitljiva cijela baza, pa se cilj zaobilazi običnim kopiranjem te datoteke.
- **Računi idu s bazom:** PDF-ovi i fotografije spremaju se šifrirani u istu mapu na OneDriveu i otvaraju na svim povezanim uređajima, a fotografija troška ostaje uz transakciju (poglavlje 7).
- **Stare verzije su najveći rizik:** 0.1.8 u krivo pripremljenoj šifriranoj mapi sama zapiše nešifriranu snimku cijele baze **[isprobano]**. Rješenje je u poglavlju 3.
- **Odmah, neovisno o lozinki:** Android manifest ne isključuje automatski Googleov backup, pa baza s mobitela vjerojatno odlazi i na Google (poglavlje 4).

**Izmjena polazne ideje:** umjesto posebne lozinke za svaki uređaj i još jedne za sync dovoljna je jedna. Odvojene lozinke imale bi smisla da se upisuju pri svakom otvaranju.

## Izvedba (2026-12-23)

### Gdje je što

| Dio | Datoteke |
|---|---|
| Ključevi i šifriranje datoteka | `src-tauri/src/crypt.rs` |
| Otvaranje, postavljanje, promjena, uklanjanje | `src-tauri/src/vault.rs`, `src/db.ts`, `src/protection.ts` |
| Datoteke računa | `src-tauri/src/files.rs`, `src/files.ts`, `packages/db/src/files.ts` |
| Sinkronizacija | `packages/db/src/sync.ts`, `src/sync.ts` |
| Sučelje | `ProtectionSettings.tsx`, `PasswordDialogs.tsx`, `FileViewer.tsx`, `SyncSettings.tsx` |
| SQLCipher | `src-tauri/vendor/libsqlite3-sys` |

### Razlike prema planu

- **LibTomCrypt umjesto OpenSSL-a.** SQLCipher 4.20.0 se gradi iz izvornog koda s LibTomCryptom, kroz malu lokalnu kopiju `libsqlite3-sys`. Isti build vrijedi za sve sustave, bez Perla i `make`, pa i biblioteka za Android nastaje na Windowsu. Kopiju treba održavati pri nadogradnji sqlx-a (upute su u njezinu README-u).
- **Tko šifrira mapu.** Uređaj koji postavi ili promijeni lozinku prešifrira sve pakete u mapi. Uređaj koji preuzme lozinku pregleda samo svoje.
- **Tko ima pravo.** Svaki uređaj pamti kakvu je mapu zadnji put vidio (`sync_meta.folder_key`). Ako je mapa i dalje takva, vrijedi njegova promjena. Ako ju je u međuvremenu promijenio netko drugi, traži se lozinka odnosno potvrda i ništa se ne zapisuje.
- **Lozinka uklonjena drugdje:** osim „Ukloni i ovdje” postoji i „Zadrži lozinku”, koja mapu ponovno šifrira.
- **Privremene datoteke pretvorbe** zovu se `.convert-new` i `.convert-old`.
- **Računi:** ključevi su u sinkroniziranoj tablici `file_key`. Stari ključ i dalje vrijedi za stare datoteke, osim ako se odabere „Ponovno šifriraj i sve spremljene račune”.
- **Paketi** se iz mape brišu tek kad postoje tri snimke, da uređaj koji kasni nakon pretvorbe ne ostane bez promjena.

### Nije izrađeno

- **Nova lozinka bez stare**, uz potvrdu PIN-om ili otiskom (poglavlje 5). Promjena i uklanjanje traže sadašnju lozinku. Tko je zaboravi, i dalje radi na uređajima koji imaju ključ, ali je ne može promijeniti ni dodati novi uređaj.
- Stanje „čeka lozinku” uz pojedini uređaj i prikaz zauzeća OneDrivea u Postavkama.

### Provjereno

- **Automatski testovi:** ključevi prema neovisno izračunatim vrijednostima, otvaranje iste datoteke ključem i lozinkom, prekid pretvorbe, prekid šifriranja mape kod svakog zapisa, ponašanje stare verzije u šifriranoj mapi.
- **U aplikaciji na Windowsu**, s izmišljenom bazom verzije 0.2.1 i dva odvojena uređaja s vlastitim spremištem ključeva: postavljanje, ponovno pokretanje bez upisa, zaključana kopija, pogrešna lozinka, pridruživanje, promjene u oba smjera, promjena lozinke, uklanjanje, „Zadrži lozinku”. U mapi za sync, bazi i `bills/` nije bilo čitljivog primatelja, bilješke ni računa, a na kraju su obje baze imale iste podatke.

## 1. Od čega se štitimo

| Prijetnja | Danas | S predloženom zaštitom |
|---|---|---|
| Netko kopira `money.db` na USB ili drugo računalo | otvara se svakim SQLite programom | **ne može se otvoriti bez lozinke** |
| Sigurnosna kopija dospije u krive ruke | čitljiva | **ne može se otvoriti bez lozinke** |
| Netko ima pristup OneDriveu | sve je čitljivo | **ne može se pročitati bez lozinke** |
| Ukraden ugašen laptop | štiti samo šifriranje diska, ako je uključeno | dodatno štiti prijava u Windows ili macOS, jer o njoj ovisi pristup ključu |
| Ukraden zaključan mobitel | štiti Android | dodatni sloj |
| Netko za otključanim računalom otvori aplikaciju | sve vidi | **i dalje sve vidi** |
| Zloćudni program pod istim korisnikom | sve čita | **i dalje može doći do ključa** |

Zadnja dva retka cijena su otvaranja bez lozinke. Za otključano računalo služi zaključavanje sustava (Win+L). Samo zaključavanje prozora aplikacije ne bi ispunilo cilj, jer bi datoteka ostala čitljiva.

Ukraden uređaj djelomično već štiti operacijski sustav:

- **Windows:** Device Encryption uključuje se sam pri prijavi Microsoft računom, ali ne uz lokalni račun ([Microsoft](https://support.microsoft.com/en-us/windows/security/encryption/device-encryption-in-windows)). Vrijedi provjeriti u Postavkama Windowsa.
- **Mac:** podaci su na Apple siliconu šifrirani uvijek, a FileVault dodaje uvjet da se zna lozinka ([Apple](https://support.apple.com/guide/mac-help/protect-data-on-your-mac-with-filevault-mh11785/mac)).
- **Android:** šifriranje je obavezno na uređajima koji su izašli s Androidom 10 ili novijim ([AOSP](https://source.android.com/docs/security/features/encryption/file-based)).

To štiti ugašen uređaj, ali ne i datoteku koja je s njega kopirana. Upravo to rješava šifriranje baze.

## 2. Kako šifrirati lokalnu bazu

### Usporedba

| | **SQLCipher 4** (preporuka) | SQLite3 Multiple Ciphers | Šifriranje cijele datoteke | Samo zaključavanje |
|---|---|---|---|---|
| Što štiti | datoteku, `-journal` i WAL | isto | samo dok je aplikacija zatvorena | samo prozor |
| Rad s našim sqlx 0.9.1 | **da**, kroz Cargo opciju; sqlx ima vlastite testove za to | samo uz vlastitu zamjenu paketa `libsqlite3-sys` | da, ali baza mora biti otvorena kao obična datoteka ili cijela u memoriji | da |
| Rad s tauri-plugin-sql | da, uz vlastito otvaranje baze (niže) | isto | veći zahvat | da |
| Windows | da, treba OpenSSL iz izvornog koda (Perl na računalu) | da, bez OpenSSL-a | da | da |
| macOS | da, Appleov CommonCrypto, bez OpenSSL-a | da | da | da |
| Android | da, OpenSSL iz izvornog koda; na CI-ju (Ubuntu) bi trebalo raditi | da, postoji i gotov paket | da | da |
| Veličina | OpenSSL se povezuje statički, mjeriti u fazi 0 | manje | zanemarivo | ništa |
| Brzina | 5–15 % sporije za mnoge operacije, po autorima | slično **[nije provjereno]** | cijela datoteka pri svakom spremanju | ista |
| Licenca | BSD, traži navođenje u aplikaciji | MIT | – | – |
| Održavanje | tvrtka Zetetic, velika raširenost | aktivno, uglavnom jedan autor | naš kod | naš kod |

Izvori: [SQLCipher README](https://github.com/sqlcipher/sqlcipher), [licenca](https://www.zetetic.net/sqlcipher/license/), [privremene datoteke, journal i WAL](https://www.zetetic.net/sqlcipher/design/), [sqlx test za SQLCipher](https://github.com/launchbadge/sqlx/blob/v0.9.1/tests/sqlite/sqlcipher.rs), [SQLite3 Multiple Ciphers](https://github.com/utelle/SQLite3MultipleCiphers), [openssl-src](https://github.com/alexcrichton/openssl-src-rs).

**Šifriranje cijele datoteke** otpada. Dok aplikacija radi, na disku je čitljiva kopija koja ostaje i nakon rušenja, a držanje cijele baze u memoriji gubi SQLiteovu zaštitu od prekida.

**SQLite3 Multiple Ciphers** je dobra rezerva: nema OpenSSL-a i zna čitati format SQLCiphera. Slabija je zato što bismo sami održavali izmijenjeni `libsqlite3-sys`.

### Što treba znati o SQLCipheru

- **Verzija:** sqlx 0.9.1 prihvaća `libsqlite3-sys` samo ispod 0.41, a 0.40 je vezan za **SQLCipher 4.20.0** na SQLiteu 3.54.1, istom koji imamo danas **[kod]**. Najnoviji je [4.22.0 od 15. 12. 2026.](https://github.com/sqlcipher/sqlcipher/releases/tag/v4.22.0), pa zakrpe stižu tek kad ih prihvati sqlx.
- **SQLCipher 5 izlazi uskoro** i po zadanom ne čita bazu iz četvorke ([najava](https://www.zetetic.net/blog/2026/12/15/sqlcipher-4.22.0-and-5.0.0-rc.1-release/)). Zato pri otvaranju izričito zadajemo `cipher_compatibility = 4`, a prijelaz je kasnije zaseban, namjeran korak. U petici je Appleov CommonCrypto zastario ([popis promjena](https://github.com/sqlcipher/sqlcipher/blob/beta/CHANGELOG.md)), pa će Mac tada trebati drugu kriptografsku biblioteku.
- **Bez OpenSSL-a** (LibTomCrypt) SQLCipher se već može graditi, a rusqlite to dopušta u razvojnoj grani. U izdanju koje sqlx 0.9.1 prihvaća toga nema **[kod]**.
- **Lokalni Android build s Windowsa** vjerojatno neće proći bez `make` i punog Perla **[nije provjereno]**. CI gradi APK na Ubuntuu. To je glavno pitanje za fazu 0.
- **Obične baze rade i dalje.** Bez zadanog ključa SQLCipher otvara običan SQLite, pa korisnici bez lozinke i uvoz iz Moneyja ne osjete razliku.

### Kako to sjeda u naš kod

`tauri-plugin-sql` nema podršku za ključ: [zahtjev](https://github.com/tauri-apps/plugins-workspace/issues/7) i [PR](https://github.com/tauri-apps/plugins-workspace/pull/2553) su otvoreni. Fork ipak ne treba, jer su `DbInstances` i `DbPool` javni i već ih koristi `batch.rs` **[kod]**:

1. Nova Rust naredba `db_open(path)` prepozna šifriranu bazu, uzme ključ iz spremišta sustava, složi sqlx pool s `pragma("key", …)` i upiše ga u `DbInstances` pod istim imenom. sqlx taj pragma uvijek izvršava prvi **[kod]**.
2. `db.ts` umjesto `Database.load` zove `db_open`. `select`, `execute` i `db_batch` ostaju isti.
3. Ako ključa nema ili ne odgovara, `db_open` vrati „treba lozinka”. Sučelje je zatraži, `db_unlock(path, password)` izračuna ključ, provjeri ga čitanjem baze i spremi.
4. Prije izlaska sve se veze moraju izričito zatvoriti. Autori sqlx-a [upozoravaju](https://github.com/launchbadge/sqlx/blob/v0.9.1/tests/sqlite/sqlcipher.rs) da se SQLCipher inače može srušiti pri gašenju.

**Izvođenje ključa:** događa se samo kad se upiše lozinka. Pool ima do 10 veza **[kod]**, a SQLCipher bi za svaku iznova računao ključ iz lozinke. Zetetic to navodi kao [čest uzrok sporosti](https://www.zetetic.net/sqlcipher/performance/). Zato ga Rust izračuna jednom, istim postupkom kao SQLCipher (PBKDF2-HMAC-SHA512, 256.000 koraka, sol iz prvih 16 bajtova datoteke), a vezama daje [gotov ključ](https://www.zetetic.net/sqlcipher/sqlcipher-api/). Na ovom računalu to traje oko 70 ms **[isprobano]**, a na mobitelu nije mjereno. [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) traži najmanje 220.000 koraka.

Dobra posljedica: datoteka je **samodostatna**. Baza i lozinka dovoljne su na bilo kojem računalu, bez dodatne datoteke s ključem koja se može izgubiti. Lozinku prije računanja treba svesti na isti Unicode oblik (NFC), jer se „č” može zapisati na dva načina.

## 3. Sinkronizacija

### Što danas leži na OneDriveu, sve čitljivo

| Datoteka | Sadržaj |
|---|---|
| `snapshots/*.db` | **cijela baza**, do tri zadnje; svaki uređaj zapiše novu otprilike jednom tjedno |
| `snapshots/*.json` | koje promjene snimka pokriva |
| `replicas/<id>/*.jsonl` | promijenjeni redovi: iznosi, primatelji, bilješke, računi |
| `replicas/<id>/info.json` | ime uređaja i vrijeme zadnjeg javljanja |
| `group.json` | ID grupe |

Mapa `bills/` danas ne ide kroz sync, nego samo podaci iz računa (tablica `inbox_bill`). To mijenja poglavlje 7.

### Treba li promjena prijeći na druge uređaje?

**Lozinka ne putuje nikad, ni u kojem obliku. Putuje činjenica da se promijenila**, jer su datoteke na OneDriveu šifrirane novim ključem. Ostali uređaji to vide i jednom zatraže novu lozinku.

- Lokalna baza drugog uređaja ostaje šifrirana njegovim dosadašnjim ključem dok se na njemu ne upiše nova lozinka. Tada se prešifrira i ona.
- Uređaj koji je offline ne može ostati zaključan zbog promjene na drugom.
- Micanje zaštite **ne prelazi samo od sebe**. Uređaj pita: „Zaštita je uklonjena na uređaju Laptop. Nastaviti bez šifriranja?” Kad bi se to događalo bez pitanja, svatko s pristupom OneDriveu mogao bi podmetnuti otvoren `group.json` i navesti uređaje da šalju čitljive podatke.

### Šifriranje datoteka

Ključ za sync računa se iz iste lozinke, ali zasebno od ključa baze: Argon2id sa solju iz `group.json`. Ključ jednoga zato ne otkriva ključ drugoga. Oba se računaju kad se lozinka upiše i spreme u spremište sustava.

**Šifriranje** radi Rust, jednako u `sync.rs` i `onedrive.rs`, pa ključ ne ulazi u web view. To mijenja prijedlog iz dok. 07 (WebCrypto i PBKDF2).

- XChaCha20-Poly1305 (paket [`chacha20poly1305`](https://docs.rs/crate/chacha20poly1305/latest)), novi nasumični nonce za svaku datoteku.
- Zaglavlje datoteke: oznaka formata, ID ključa, nonce. Uz sadržaj se provjeravaju i put datoteke i ID grupe, pa nitko ne može neprimjetno zamijeniti jednu datoteku drugom.
- Vidljivi ostaju broj i veličina datoteka, vremena i nasumični ID-jevi uređaja. Imena uređaja se šifriraju.

**Jačina lozinke je ovdje presudna**, jer se kopirana datoteka može pogađati bez ograničenja. Zato aplikacija prvo nudi generiranu lozinku (npr. pet skupina po četiri znaka), a vlastitu prima od 12 znakova.

### Stare verzije aplikacije

Ponašanje 0.1.8, provjereno našim `packages/db` na umjetnoj bazi **[isprobano]**:

| Što nađe u mapi | Što napravi 0.1.8 |
|---|---|
| `group.json` nedostaje ili nije čitljiv JSON | misli da je mapa nova, prepiše `group.json` i zapiše **nešifriranu snimku cijele baze** |
| `group.json` je ispravan JSON s drugim ID-jem grupe | stane s „U ovoj mapi sinkronizira se druga baza” prije ijednog zapisa |

Zato `group.json` **mora ostati čitljiv** i promijeniti ID, npr. `{"group":"encrypted","format":2,"key":"<ID ključa>","salt":"…"}`. Pravi ID grupe seli u šifriranu datoteku. Stara verzija tada ništa ne pošalje, a njezine promjene čekaju u lokalnoj bazi do ažuriranja.

`info.json` danas ne sadrži verziju aplikacije, pa treba dodati polje `app`. Prije uključivanja aplikacija popiše uređaje i upozori na one bez tog polja.

### Što se događa u kojem slučaju

| Slučaj | Ponašanje |
|---|---|
| **Postavljanje lozinke** uz uključen sync | sinkroniziraj → postavi novi `group.json` → svaku datoteku zapiši šifriranu pod novim imenom → provjeri da se čita → obriši otvorenu → šifriraj lokalnu bazu. Prekinut posao nastavlja se pri sljedećem pokretanju. |
| **Drugi uređaj** nakon toga | jednom zatraži lozinku, zatim šifrira i svoju bazu. Dok je ne dobije, ne šalje i ne prima, a lokalno radi normalno. |
| **Promjena lozinke** | lokalna baza, paketi i snimke prešifriraju se, a računi ne moraju (poglavlje 7). Ostali uređaji jednom upišu novu lozinku. |
| **Uređaj je bio offline** | isto, kad se vrati. Njegove se promjene pošalju nakon upisa, jer čekaju u `sync_row`. |
| **Micanje lozinke** | lokalna baza i datoteke u mapi vrate se u otvoreni oblik. Ostali uređaji traže potvrdu i do nje ne šalju. |
| **Novi uređaj** | „Nova baza iz OneDrivea” → lozinka → baza je odmah šifrirana i na njemu |
| **Izgubljen uređaj** | promijeni lozinku i odjavi uređaj iz Microsoft računa |
| **Istodobna promjena na dva uređaja** | vrijedi `group.json` koji ostane u mapi, a drugi uređaj zatraži lozinku |
| **Bez synca** | sve isto, samo bez dijela s mapom |

### Primjer: lozinka se postavi na desktopu, a mobitel je već u syncu

Polazno stanje: oba uređaja rade bez lozinke i sinkroniziraju se.

1. **Prije svega** oba uređaja dobiju novu verziju. Desktop popiše uređaje i upozori ako mobitel još nije ažuriran.
2. **Desktop:** povuče sve što je mobitel poslao, šifrira mapu na OneDriveu, zatim svoju bazu.
3. **Mobitel se otvori normalno**, jer je njegova baza još nešifrirana. Pri sinkronizaciji vidi novi `group.json` i pokaže: „Na drugom uređaju postavljena je lozinka. Upiši je za nastavak sinkronizacije.”
4. **Upis lozinke:** mobitel je provjeri čitanjem šifriranog ID-a grupe i usporedi ga sa svojim. Zatim spremi ključ, šifrira svoju bazu, pošalje promjene koje su čekale i povuče nove. Više ne pita.

- **Upis se može odgoditi.** Mobitel dotad radi lokalno, promjene čekaju, a obavijest stoji uz stanje synca. Njegova baza je do tada nešifrirana, pa ga desktop prikazuje kao „čeka lozinku”.
- **Pogrešna lozinka** ne mijenja ništa: ni ključ, ni bazu, ni mapu.
- **Stara verzija na mobitelu** javi da se u mapi sinkronizira druga baza i ne šalje ništa. Nakon ažuriranja nastavlja od koraka 3.
- **Ništa se ne učitava dvaput.** Uređaj pamti dokle je pročitao po rasponu u imenu paketa **[kod]**, pa šifrirani paket mora zadržati isti raspon, npr. `…-….jsonl.enc`. Taj nastavak 0.1.8 ne prepoznaje kao paket.
- **Slanje u trenutku pretvorbe:** ako mobitel zapiše čitljiv paket baš dok desktop šifrira mapu, taj paket može ostati. Zato svaki uređaj nakon upisa lozinke pregleda svoju mapu i šifrira preostale čitljive datoteke. Tuđe čitljive pakete nakon uključivanja nitko ne učitava.

**OneDrive pamti obrisano.** Datoteke obrisane s osobnog računa mogu se vratiti [30 dana](https://support.microsoft.com/en-us/onedrive/restore-your-onedrive-files), a postoje i [prijašnje verzije](https://support.microsoft.com/en-us/onedrive/restore-a-previous-version-of-a-file-stored-in-onedrive). Nakon uključivanja aplikacija treba reći korisniku da isprazni koš na onedrive.com.

### Snimka iz šifrirane baze

Snimka se radi s `VACUUM INTO`. Iz šifrirane baze to bi po dokumentaciji dalo kopiju zaključanu **lokalnim** ključem, koju drugi uređaj ne može otvoriti. Zato snimka ide drugim putem: baza se izveze u privremenu datoteku s jednokratnim ključem, a taj ključ putuje u šifriranom opisu snimke. Tako čitljiva kopija ni nakratko ne postoji na disku.

## 4. Ostale nešifrirane kopije

| Gdje | Stanje **[kod]** | Prijedlog |
|---|---|---|
| **Googleov backup na Androidu** | `android:allowBackup` nije zadan, a [zadana vrijednost je uključeno](https://developer.android.com/identity/data/autobackup) (do 25 MB na Google Drive). Baza je u mapi aplikacije, pa vrlo vjerojatno ulazi. Je li se stvarno poslala, **nije provjereno**. `PRIVACY.md` kaže da se podaci ne šalju nikome drugom. | **isključiti odmah**, i `allowBackup` i `dataExtractionRules` |
| Kopije pri zatvaranju (`naziv-datum.db`) | čitljive, često baš na OneDriveu | nove će biti šifrirane istom lozinkom i na ovom uređaju se otvaraju bez upisa. Postojeće se ne diraju (odluka niže). |
| Kopije prije nadogradnje sheme (`naziv.backup-….db`) | uz bazu, nikad se ne brišu | isto |
| Stare baze na Androidu (`money-<vrijeme>.db`) | svaka „Nova baza iz OneDrivea” ostavi prethodnu | ne diraju se |
| Mapa `bills/` | PDF-ovi i fotografije s imenom, IBAN-om i iznosom | šifriraju se u fazi 3 (poglavlje 7). Do tada jasno napisati da nisu zaštićeni. |
| `-journal` i `-wal` | aplikacija ne uključuje WAL, pa nastaje samo `-journal` | SQLCipher ih šifrira |
| Snimka u privremenoj mapi | briše se tek nakon uspješnog slanja, pa nakon greške ostaje | brisati uvijek; u novoj verziji ima jednokratni ključ |
| Uvoz iz Moneyja (`money-import-…`) | cijeli izvoz u privremenoj mapi; ostaje ako se aplikacija sruši | počistiti pri pokretanju |
| Fotografija računa za OCR | briše se odmah nakon čitanja | dovoljno |
| `prefs.json` | putovi, postavke, bez financija | ne treba |
| **Baza koja sama leži na OneDriveu** | stare čitljive verzije mogu ostati u povijesti datoteke i košu | preseliti je izvan OneDrivea ili nakon šifriranja očistiti povijest i koš |

**Stare kopije bez lozinke ne diraju se pri postavljanju** i za njih odgovara vlasnik. Imaju i svrhu: ako se lozinka krivo upiše ili zaboravi, podaci do tog dana i dalje su dostupni.

- Pri postavljanju lozinke jedna rečenica kaže da ranije kopije ostaju nezaštićene i gdje su.
- Čišćenje kopija ostaje kakvo jest: čuva zadnjih 10 (zadano) bez obzira na vrstu **[kod]**, pa nove šifrirane kopije s vremenom istisnu stare. To je prihvaćeno. Trajno ostaju samo kopije prije nadogradnje sheme, koje se ne čiste.

Obrisana datoteka na SSD-u ne može se pouzdano prebrisati. Za to služi šifriranje diska.

## 5. Spremanje ključa i zaboravljena lozinka

Ključ se sprema izračunat, a ne lozinka. Veže se uz sol iz početka datoteke, pa se na istom uređaju bez upisa otvaraju i premještena baza i njezine sigurnosne kopije.

| Sustav | Spremište | Napomena |
|---|---|---|
| **Windows** | Credential Manager; već se koristi za Gmail i AI ključ (`secrets.rs`) | vezano za Windows korisnika. Svaki program tog korisnika može pročitati ključ. |
| **macOS** | Keychain, također kroz `secrets.rs` | aplikacija je potpisana ad hoc, pa macOS nakon ažuriranja možda ponovno pita za dopuštenje **[nije provjereno]** |
| **Android** | Keystore; ključ [ne može izaći iz uređaja](https://developer.android.com/privacy-and-security/keystore) | od 0.2.0 već postoji u aplikaciji: `SecretsPlugin.kt` tako čuva AI ključ **[kod]**. Isto se koristi i za ključ baze, bez nove biblioteke. Na uređaju još nije isprobano (dok. 10). |

**Kako to radi na Androidu:**

1. Iz upisane lozinke izračuna se ključ baze, a lozinka se odbaci.
2. Android Keystore napravi zaštitni ključ, na većini uređaja u sigurnom dijelu čipa. Aplikacija ga može koristiti, ali ne i pročitati.
3. Zaštitnim ključem šifrira se ključ baze i rezultat spremi u privatnu mapu aplikacije koja ne ulazi u backup.
4. Pri otvaranju Keystore otključa ključ baze, bez upisa.

Tko kopira datoteke s mobitela, dobije šifriranu bazu i šifrirani ključ, a zaštitni ključ ostaje u uređaju. Ažuriranje aplikacije ne briše ključ. Deinstalacija, brisanje podataka i tvorničke postavke brišu i ključ i bazu, pa se baza vraća s OneDrivea ili iz kopije, uz lozinku.

**Kad aplikacija ipak zatraži lozinku:** baza je na drugom uređaju ili pod drugim korisnikom, sustav je ponovno instaliran, ili je spremište obrisano. Nakon upisa opet pamti ključ.

**Zaboravljena lozinka** ne smeta dok barem jedan uređaj otvara bazu. Na njemu se postavi nova, uz potvrdu PIN-om ili otiskom uređaja umjesto stare lozinke. Na Windowsu to može [UserConsentVerifier](https://learn.microsoft.com/en-us/uwp/api/windows.security.credentials.ui.userconsentverifier), a za Android i Mac način treba provjeriti.

**Podaci su trajno izgubljeni** tek kad nijedan uređaj više nema ključ, a lozinka se ne zna. Zato aplikacija pri postavljanju traži potvrdu da je lozinka spremljena, najbolje u upravitelju lozinki. Poseban kod za oporavak tada ne treba.

## 6. Postavke i sigurna pretvorba

### Kartica „Zaštita lozinkom”

```
Zaštita lozinkom
  Stanje            Baza nije zaštićena            [Postavi lozinku…]

  Stanje            Baza, kopije i OneDrive su šifrirani
                                                   [Promijeni…] [Ukloni…]
  Drugi uređaji     Laptop: zaštićen · Mobitel: čeka lozinku

  Aplikacija se na ovom uređaju otvara bez lozinke. Lozinka treba
  na novom uređaju ili kad bazu ili kopiju otvaraš negdje drugdje.
```

- **Postavi:** generirana ili vlastita lozinka (dvaput) → potvrda da je spremljena → napomena o ranijim kopijama → pretvorba.
- **Promijeni:** stara lozinka (ili potvrda uređaja), pa nova. Starije kopije zadržavaju staru lozinku.
- **Ukloni:** lozinka i upozorenje da baza, nove kopije i OneDrive ponovno postaju čitljivi.
- **Otvori drugu bazu…** za šifriranu datoteku zatraži lozinku i ponudi da je zapamti.

### Pretvorba postojeće baze

Isti postupak služi za postavljanje, promjenu i micanje, pa se temeljito testira samo jedan:

1. Sinkroniziraj, zaustavi upise i zatvori sve veze. Provjeri `integrity_check` i slobodan prostor.
2. Napravi `money.db.new` kroz `ATTACH … KEY …` i [`sqlcipher_export`](https://www.zetetic.net/sqlcipher/sqlcipher-api/). Ključ ide kao parametar upita, nikad u tekstu ili zapisniku.
3. **Prepiši `user_version`.** `sqlcipher_export` ga ne prenosi **[kod]**, a bez njega naša migracija kreće ispočetka i stane s „table account already exists” **[isprobano]**.
4. Otvori novu datoteku novim ključem i usporedi: `integrity_check`, broj redova po tablici, okidače i `sync_meta`.
5. Spremi novi ključ uz stari. Kopiraj staru bazu u `money.db.old`, zatim jednim preimenovanjem stavi novu na mjesto stare.
6. Kad se baza jednom uspješno otvori ključem iz spremišta, obriši `money.db.old`. Stari ključ briše se tek tada.

**Prekid usred posla:** dok postoji `.new`, zamjena se nije dogodila i vrijedi stara baza. Je li datoteka šifrirana, vidi se po početku (običan SQLite počinje s „SQLite format 3”).

| Zatečeno | Radnja |
|---|---|
| postoji `.new` | obriši `.new` i `.old`; `money.db` je stara i netaknuta |
| postoji samo `.old` | `money.db` je nova: otvori je (ključem iz spremišta, novom lozinkom ili bez nje) i tek tada obriši `.old` |
| `money.db` se ne otvara, `.old` postoji | ponudi povratak na `.old` |

ID replike i brojači ostaju isti, pa sync nastavlja bez novog povezivanja.

## 7. Računi na OneDriveu

Cilj: račun slikan mobitelom otvori se na računalu, a PDF s Gmaila na mobitelu.

### Što imamo danas **[kod]**

| Račun | Danas | Novo |
|---|---|---|
| PDF s Gmaila (samo desktop) | sprema se u `bills/`; drugi uređaj dobije podatke, ali ne i datoteku | datoteka dostupna svugdje |
| PDF ili fotografija dodana u „Pristigli računi” | isto | isto |
| **Fotografija u „Novi trošak”** (kamera, galerija, datoteka) | **ne sprema se nigdje**, odbaci se nakon čitanja | ostaje uz spremljeni trošak i otvara se iz registra |
| **Otvaranje računa na Androidu** | gumb postoji, ali naredba `bill_open` je samo za desktop, pa otvaranje ne može uspjeti | pregled u aplikaciji |

### Kako radi

1. **Spremanje:** datoteka se najprije spremi lokalno, a transakcija ili račun odmah je vidljiv. Bez OneDrivea sve ostaje samo na uređaju, a pošalje se ako se OneDrive uključi poslije.
2. **Slanje:** pri sinkronizaciji datoteke koje nedostaju idu u novu podmapu `files/` u istoj mapi za sync. Neuspjelo slanje jedne datoteke ne koči sync baze i ponavlja se.
3. **Preuzimanje:** računalo u pozadini preuzme sve, pa ima cijelu kopiju. Mobitel preuzme račun tek kad se otvori i zatim ga zadrži. Ako podaci stignu prije datoteke, piše „Datoteka još nije stigla”.
4. **Prvo uključivanje:** pošalju se i svi postojeći računi iz `bills/` na koje se baza poziva. Ostali PDF-ovi iz pošte, koji nisu računi, ne šalju se.
5. **Otvaranje:** pregled u aplikaciji na svim sustavima (pdf.js već imamo). Na računalu ostaje i „Otvori u drugom programu”, koji napravi privremenu čitljivu kopiju i poslije je obriše.

### Podaci i datoteke

- **Trošak:** nova sinkronizirana tablica `attachment` (`id`, `txn_id`, `sha256`, ime, vrsta, veličina, vrijeme). Jedna transakcija može imati više slika. Nova shema znači da neažuriran uređaj čeka s primanjem promjena, kao i kod svake nadogradnje sheme.
- **Računi iz `inbox_bill`** ne trebaju novu tablicu: `file_path` i `file_sha256` već se sinkroniziraju. Više uplatnica iz istog PDF-a (`…#2`) dijeli jednu datoteku.
- **Datoteke se ne mijenjaju** nakon spremanja, pa nema sukoba. Isti sadržaj sprema se jednom.
- **Veličina:** fotografija troška smanji se na najviše 2048 piksela i spremi kao JPEG bez EXIF-a (mjesto snimanja), istim postupkom kao za AI. Procjena je 0,5–1 MB po slici, dakle 300 računa godišnje je do oko 300 MB **[nije provjereno]**. PDF-ovi i slike dodane u „Pristigli računi” ostaju u izvorniku.
- **Brisanje:** kad se obriše zadnja transakcija ili račun koji koristi datoteku, uređaj je makne iz `files/` tek nakon 30 dana. Uređaj koji je još treba, a ima je lokalno, ponovno je pošalje.

### Šifriranje

Datoteke imaju **vlastiti slučajni ključ (256 bita), spremljen u šifriranoj bazi**. S bazom dolazi i na druge uređaje.

- **Promjena lozinke ne šalje ponovno sve slike.** Prešifriraju se baza i paketi, a datoteke ostaju. Nove datoteke nakon promjene dobiju novi ključ.
- **Ograničenje:** tko je već imao staru lozinku i kopiju baze, može i dalje otvoriti stare račune. Zato „Promijeni” nudi i „Prešifriraj i sve račune”, za slučaj da je lozinka procurila.
- **Isti šifrirani oblik lokalno i na OneDriveu:** `bills/` na disku više nije čitljiv, a slanje je obično kopiranje. Format je isti kao za sync (poglavlje 3).
- **Imena datoteka** u `files/` su HMAC sažetka sadržaja. Ne otkrivaju izdavatelja ni datum, niti se može provjeriti ima li korisnik određeni dokument.
- **Bez lozinke** računi na OneDriveu su čitljivi, kao i ostatak mape. Postavljanje lozinke šifrira ih i pošalje ponovno, pa prvi put može potrajati.
- **Kopija baze** sadrži ključ, ali ne i račune. Vraćena kopija preuzme ih s OneDrivea, ako je sync uključen.

### Na što paziti

- **`PRIVACY.md`** danas kaže da se fotografija troška ne čuva, da se dodani računi nikamo ne šalju i da se podaci s Gmaila nikome ne prenose. Tekst treba promijeniti u istoj objavi, a prije toga provjeriti Googleova pravila (*Limited Use*) za PDF-ove s Gmaila u korisnikovu OneDriveu.
- **Mreža na mobitelu:** slike su male i šalju se odmah. Prvo slanje većeg broja datoteka treba prikazati napredak i nastaviti nakon prekida.
- **Dva računala s istim Gmailom** mogu dodati isti račun prije sinkronizacije. `file_sha256` je jedinstven, pa drugi zapis završi među sukobima. To postoji i danas, a sada je zgodno riješiti ga.

## Preporuka

**Jedna lozinka u Postavkama šifrira bazu (SQLCipher 4), sigurnosne kopije i datoteke na OneDriveu. Ključ se pamti u spremištu sustava, pa se aplikacija otvara bez upisa. Promjena lozinke preko synca samo zatraži novi upis na ostalim uređajima.**

Baza i sync mogu se raditi odvojeno, ali se **objavljuju zajedno**. Zaštićena baza uz čitljiv OneDrive ne ispunjava cilj. Ako faza 0 pokaže da OpenSSL ne prolazi na Androidu ili Windowsu, rezerva je SQLite3 Multiple Ciphers s istim formatom datoteke.

### Faze

| Faza | Sadržaj | Opseg |
|---|---|---|
| **0. Provjera** | Android backup isključen. Probni build sa SQLCipherom na sve tri platforme, veličina, `VACUUM INTO`, ručno izveden ključ prema običnoj lozinki, postojeće spremište (`secrets.rs`) na mobitelu, prikaz PDF-a i slike u Android aplikaciji. | mali: nekoliko redaka konfiguracije i probni testovi |
| **1. Šifrirana baza** | `db_open` i `db_unlock`, spremanje ključa, kartica u Postavkama, pretvorba s oporavkom od prekida | srednji: `db.ts`, `App.tsx`, `Settings.tsx`, novi Rust modul, CI, oko 1.000 redaka s testovima |
| **2. Šifriran sync** (objava zajedno s fazom 1) | šifriranje u Rustu, novi `group.json`, polje `app`, postavljanje, promjena, micanje i upis na drugom uređaju, snimka s jednokratnim ključem, testovi s dvije baze i s ponašanjem 0.1.8 | srednji: `sync.ts`, `sync.rs`, `onedrive.rs`, `SyncSettings.tsx`, oko 1.000 redaka s testovima |
| **3. Računi** | tablica `attachment`, spremanje fotografije troška, podmapa `files/`, slanje i preuzimanje, ključ datoteka, šifriranje postojećih, pregled u aplikaciji, brisanje, `PRIVACY.md` | srednji do velik: `sync.ts`, `schema.ts`, `bills.rs`, `onedrive.rs`, `AddExpenseDialog.tsx`, `Register.tsx`, `Bills.tsx`, novi preglednik, oko 1.200 redaka s testovima |
| **Po želji** | zaključavanje aplikacije lozinkom ili otiskom prsta za one koji to žele, zadano isključeno | nije dio ovog cilja |

**Gotovo je kad:**

- **Faza 0:** testna baza sa šifriranjem napravi se i otvori na Windowsima, Macu i Androidu, a ključ preživi ponovno pokretanje i ažuriranje. Baza bez lozinke radi kao i prije.
- **Faza 1:** aplikacija se nakon postavljanja lozinke otvara bez upisa, a kopirana `money.db` na drugom računalu bez lozinke ne. Prekid pretvorbe u svakom koraku ostavlja upotrebljivu bazu.
- **Faza 2:** cijeli primjer desktop i mobitel iz poglavlja 3 prolazi, uključujući odgođen upis, pogrešnu lozinku, promjenu, micanje i staru verziju. U mapi za sync nakon toga nema čitljivog iznosa, primatelja ni imena uređaja.
- **Faza 3:** račun slikan mobitelom otvori se na računalu, a PDF s Gmaila na mobitelu, i bez interneta nakon prvog otvaranja. Ni `bills/` ni `files/` ne sadrže čitljiv račun.

**Zašto računi iza faza 1 i 2:** kad bi na OneDrive krenuli prije šifriranja, čitljive kopije ostale bi u košu i povijesti datoteka. Faza 3 može u istu objavu ili odmah iza nje.

Ako kod piše Claude, pisanje po fazi traje reda 10–20 minuta. Tempo određuju buildovi za tri platforme i isprobavanje na stvarnim uređajima, a to ovdje nije procijenjeno. `PRIVACY.md`, upute i `THIRD_PARTY_NOTICES.md` dopunjeni su uz izradu.

### Rizici

| Rizik | Ublažavanje |
|---|---|
| Lozinka se zaboravi ili krivo upiše | upis dvaput i potvrda pri postavljanju, ranije kopije bez lozinke, nova lozinka s uređaja koji još otvara bazu |
| Izgubljen jedini uređaj i nepoznata lozinka: podaci su trajno izgubljeni | jasno upozorenje, savjet za upravitelj lozinki |
| Slaba lozinka pogodi se iz kopije | generirana lozinka kao prvi izbor, najmanje 12 znakova |
| Pretvorba ošteti bazu | nova datoteka uz staru, usporedba, brisanje tek nakon uspješnog otvaranja |
| Stara verzija pošalje otvorene podatke | promijenjeni ID grupe, test s ponašanjem 0.1.8, upozorenje na neažurirane uređaje |
| OpenSSL oteža ili produlji build | faza 0 prije ostalog posla, rezervna biblioteka |
| SQLCipher 5 mijenja format | izričito zadan format 4, kasniji prijelaz istom pretvorbom |
| Zakrpe za SQLCipher kasne zbog sqlx-a | pratiti izdanja; aplikacija otvara samo korisnikove vlastite baze |
| Računi zauzmu previše mjesta na OneDriveu | smanjene fotografije, prikaz zauzeća u Postavkama |
| Lažan osjećaj sigurnosti (računi do faze 3, stare kopije, OneDrive koš) | Postavke pišu što nije zaštićeno |

### Odluke

**Dogovoreno (22. 12. 2026.):**

- Aplikacija se na vlastitom uređaju otvara bez upisivanja lozinke.
- Jedna lozinka štiti bazu, sigurnosne kopije i OneDrive.

**Dogovoreno (23. 12. 2026.):**

- Fotografije troškova, dodani računi i PDF-ovi s Gmaila spremaju se u istu mapu na OneDriveu, šifrirani su i dostupni na svim povezanim uređajima.
- Fotografija troška sprema se uvijek, i kad OneDrive nije uključen. Tada ostaje samo na uređaju, a pošalje se ako se OneDrive uključi poslije.
- Čuva se smanjena fotografija troška (najviše 2048 piksela, JPEG bez EXIF-a), a ne izvornik.
- Postojeće kopije baze bez lozinke aplikacija ne šifrira i ne briše pri postavljanju. Redovito čišćenje smije ih s vremenom obrisati.

Otvorenih odluka za korisnika trenutačno nema.

## Što nije provjereno

- Build za macOS nije pokrenut, a za Android je građena samo Rust biblioteka, ne i cijeli APK.
- Stvarni OneDrive i rad s mobitelom nisu isprobani: test je koristio običnu mapu na disku.
- Google (*Limited Use*) dopušta prijenos podataka s Gmaila za vidljivu funkciju uz pristanak korisnika ([pravila](https://developers.google.com/terms/api-services-user-data-policy)), ali ne kaže izričito vrijedi li kopija u korisnikov vlastiti oblak kao prijenos. Zato to piše u `PRIVACY.md` i uz postavke Gmaila. Kod onoga tko već ima sync i Gmail PDF-ovi se nakon ažuriranja šalju bez posebnog pitanja.
- Prikaz računa u Android aplikaciji, veličina smanjenih fotografija i trajanje prvog slanja nisu isprobani.
- Spremanje ključa na Androidu i ponašanje Keychaina nakon ažuriranja nisu isprobani, kao ni potvrda PIN-om ili otiskom.
- Je li Googleov backup već poslao bazu s mobitela, nije provjereno. Vidi se u postavkama Google računa na mobitelu.
