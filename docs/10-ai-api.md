# AI obrada fotografije računa preko API-ja

Datum: 2026-12-22. Status: izvedeno, u verziji 0.2.0; prijedlog bilješke dodan je nakon nje. Nastavak na [06-ai-racuni.md](06-ai-racuni.md) (lokalno čitanje: QR, OCR i pravila).

## Ukratko

- Neobavezno i **isključeno dok ga korisnik sam ne uključi**. Bez toga sve radi kao dosad, na uređaju.
- Korisnik u Postavkama upiše **vlastiti API ključ**. Za sada postoji samo OpenAI, model `gpt-6-luna`, `reasoning.effort: "none"`.
- Model dobije fotografiju računa, nazive kategorija i nazive primatelja. Vrati trgovca, primatelja, datum, iznos, način plaćanja, stavke s kategorijama i kratku bilješku, a aplikacija iz toga složi obrazac i po potrebi split.
- Lokalno čitanje uvijek radi usporedno: QR kod ima prednost za iznos i datum, a ako AI ne uspije, obrazac se popuni kao dosad i piše zašto.
- Trošak je oko **0,001 USD po računu** (procjena, vidi dolje).

## Što je provjereno u dokumentaciji OpenAI-ja (2026-12-22)

| Pitanje | Odgovor | Izvor |
|---|---|---|
| Naziv modela | `gpt-6-luna` (jedina snimka je isti naziv) | [model](https://developers.openai.com/api/docs/models/gpt-6-luna) |
| Slike na ulazu | da (`image_input`) | isto |
| Structured Outputs | da (`structured_outputs`), `strict: true` | isto |
| `reasoning.effort: "none"` | da; zadano je `medium`, pa se mora poslati | isto |
| Cijena za milijun tokena | ulaz 0,10 USD, ulaz iz cachea 0,01 USD, izlaz 0,50 USD | [cijene](https://developers.openai.com/api/docs/pricing) |
| Besplatna razina | ne za ovaj model: račun na OpenAI-ju mora imati uplaćen kredit | isto kao model, *Rate limits* |
| Učenje modela na podacima | ne, osim ako korisnik u svojem OpenAI računu to sam uključi | [podaci](https://developers.openai.com/api/docs/guides/your-data) |
| Zadržavanje | zapisi za nadzor zlouporabe do 30 dana; uz to bi se odgovor čuvao barem 30 dana kad se ne bi poslalo `store: false` | isto |
| Provjera slika | svaka se slika automatski provjerava na CSAM; samo takva se zadržava za ručni pregled | isto |

`store: false` isključuje spremanje odgovora, ali **ne** isključuje zapise za nadzor zlouporabe. Potpuno nezadržavanje (Zero Data Retention) OpenAI odobrava posebno, organizacijama. Zato u aplikaciji piše „do 30 dana”, a ne „ne čuva se”.

### Trošak po računu

Slika se broji u pločicama 32 × 32 piksela, puta 1,2. Dokumentacija taj faktor navodi za `gpt-6-astra` i `gpt-5.6-luna`, ali **ne izričito za `gpt-6-luna`**, pa je ovo procjena.

| Dio | Tokena | USD |
|---|---:|---:|
| slika 1536 × 2048 (48 × 64 pločice × 1,2) | 3.700 | 0,00037 |
| upute, shema, oko 150 kategorija, do 300 primatelja | 3.500 | 0,00035 |
| odgovor, oko 15 stavki | 700 | 0,00035 |
| **ukupno** | | **oko 0,001** |

Sto računa mjesečno je oko 0,10 USD. Dugačak račun s 80 stavki košta oko 0,003 USD. Stvarna potrošnja vidi se na platform.openai.com pod *Usage*.

## Drugi pružatelji, samo zbog sučelja

| | OpenAI | Anthropic | Google |
|---|---|---|---|
| Adresa | `POST api.openai.com/v1/responses` | `POST api.anthropic.com/v1/messages` | `POST generativelanguage.googleapis.com/v1beta/interactions` |
| Ključ | `Authorization: Bearer` | `x-api-key` uz `anthropic-version` | `x-goog-api-key` |
| Slika | `input_image`, data URL | `image`, `source.type: base64` | `image`, `data` i `mime_type` |
| JSON shema | `text.format` | `output_config.format` | `response_format` |
| Odgovor | `output[].content[].text` ili `refusal` | tekstni blok, provjeriti `stop_reason` | tekst odgovora |
| Podaci | ne uči, zapisi do 30 dana | ne uči bez dopuštenja | besplatna razina **uči** na sadržaju, plaćena ne |

Svi primaju isto: upute, tekst, jednu sliku i JSON shemu, i vraćaju JSON tekst. Razlikuju se samo adresa, zaglavlje, omotač zahtjeva i oblik greške. Zato je sučelje pružatelja u Rustu (`trait Provider` u `src-tauri/src/ai.rs`) svedeno upravo na to, a upute, shema i obrada odgovora su zajednički i ne znaju za pružatelja. Za Google bi u Postavkama trebalo posebno upozoriti na besplatnu razinu.

## Kako radi

```
fotografija ─┬─► QR + OCR sustava + pravila (na uređaju) ────────────┐
             │                                                       ├─► obrazac ─► korisnik potvrdi
             └─► smanjena JPEG slika + kategorije + primatelji ─► AI ┘
                 (samo kad je uključeno)
```

| Dio | Gdje |
|---|---|
| Upute modelu, JSON shema, čitanje odgovora, split | `packages/core/src/aiReceipt.ts` |
| Popis primatelja, prijedlog troška | `packages/db/src/receipts.ts` |
| Smanjivanje slike, usporedno čitanje, pad na lokalno | `apps/money/src/bills/aiReceipt.ts` |
| Naredbe i poruke o greškama | `apps/money/src/ai.ts` |
| Poziv pružatelja | `apps/money/src-tauri/src/ai.rs` |
| Sigurno spremište | `apps/money/src-tauri/src/secrets.rs`, na Androidu `SecretsPlugin.kt` |

### Što se šalje

- **Fotografija**, smanjena na najviše 2048 piksela po duljoj stranici i ponovno spremljena kao JPEG. Time otpadaju i EXIF podaci (mjesto i vrijeme snimanja, uređaj).
- **Nazivi kategorija**, svih vidljivih, s kratkim oznakama `c1`, `c2`…
- **Nazivi primatelja**, najviše 300 najčešćih kojima je nešto plaćeno, s oznakama `p1`, `p2`… Među njima mogu biti i imena osoba, pa to piše i u aplikaciji.

Ne šalju se salda, računi, transakcije ni interni ID-evi. Što odgovara kojoj oznaci zna samo aplikacija.

### Pravila

- Oznaka koje nema na popisu odbacuje se; stavka tada nema kategoriju.
- Shema je uvijek ista, a popis kategorija ide u tekst, ne u `enum`. OpenAI svaku novu shemu prvo obradi, što produlji prvi zahtjev, a `enum` ima ograničenje od 1.000 vrijednosti. Oznake se zato provjeravaju u aplikaciji.
- Stavke iste kategorije zbrajaju se u jednu liniju. Ako je kategorija samo jedna, nema splita.
- Popust na cijeli račun (negativan iznos bez kategorije) dijeli se razmjerno na sve linije. Stavka bez kategorije ostaje kao linija bez kategorije, koju korisnik mora odabrati prije spremanja.
- Zbroj linija uvijek je jednak iznosu računa u centima. Razliku nosi najveća linija, a razlika veća od 2 centa javlja se korisniku. Ako je razlika veća od petine računa, stavke nisu pouzdano pročitane: nema splita, uzima se samo najveća kategorija.
- Bilješka kratko kaže što je kupljeno, na jeziku računa: do 4 različite stavke model ih imenuje („kava i kroasan”), a za više ih ne nabraja, nego sažme („namirnice i sredstva za čišćenje”). Ta je granica samo u uputi modelu; aplikacija bilješku skraćuje na 80 znakova. U obrascu stoji ispred vremena i broja računa, a korisnik je može promijeniti.
- Primatelj kojeg je korisnik već odabrao za istog prodavatelja (OIB ili naziv) ima prednost pred prijedlogom modela.
- Tekst na računu modelu je podatak, ne uputa. Model nema alata, a odgovor može samo popuniti polja obrasca. Ništa se ne sprema bez potvrde.

### Ključ

- Upisuje se u Postavkama, odmah ide u Rust i nakon toga ga web prikaz više ne može dobiti: naredba za čitanje ne postoji, samo „ima li ključa”.
- Windows: Credential Manager; macOS: Keychain (isto kao prijava u Gmail). Android: AES-256-GCM s ključem iz Android Keystorea, šifrirani zapis u mapi koja ne ulazi u sigurnosnu kopiju telefona (`noBackupFilesDir`).
- Nije u bazi, `money.settings`, `prefs.json`, sinkronizaciji, sigurnosnoj kopiji ni zapisima. Poruke o greškama nose samo vrstu greške i kod, jer OpenAI u tekstu greške ponavlja dio ključa.
- Provjera ključa šalje jedan kratak upit bez korisnikovih podataka. Tako se provjeri i kredit i pristup modelu, što samo čitanje popisa modela ne bi pokazalo.
- Svaki uređaj ima svoj ključ i svoju postavku.

### Kad AI ne uspije

Nema mreže, istek vremena (10 s za spajanje, 60 s ukupno), odbijen ključ, potrošen kredit, ograničenje broja zahtjeva, nedostupan model, odbijanje modela, nepotpun ili neispravan odgovor: obrazac se popuni iz QR koda i lokalnog OCR-a, a iznad njega piše razlog. Nema automatskog ponavljanja.

## Što nije provjereno

- Kvaliteta na većem broju hrvatskih računa. Korisnik je čitanje isprobao s vlastitim ključem na Windowsu i radi, a testovi koriste izmišljene odgovore.
- Prijedlog bilješke sa stvarnim modelom.
- Točan broj slikovnih tokena za `gpt-6-luna`.
- Spremanje ključa na telefonu (`SecretsPlugin.kt`) i cijeli tok na Androidu. Release APK se gradi, a u njemu su nakon R8 i `SecretsPlugin` i `SecretArgs` s konstruktorima, ali nije pokrenut na uređaju.
- macOS: kod je isti kao na Windowsu, ali nije kompajliran ni pokrenut na Macu.

Isprobano je na demo bazi u pregledniku (širina za računalo i za mobitel) s izmišljenim pružateljem iz `apps/money/dev/fakeAi.ts`. On radi samo uz `pnpm --filter money dev:demo` i slične razvojne načine. Ključ u kojem piše npr. `-offline-` ili `-quota-` vraća tu grešku.
