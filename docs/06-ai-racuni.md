# AI za račune na mobitelu: koji model radi na Androidu bez interneta

Datum: 2026-12-20. Status: istraživanje (faza 3), ništa nije implementirano ni dogovoreno. Nastavak na [05-pametni-racuni.md](05-pametni-racuni.md).

## Ukratko

- **Najvjerojatniji „model koji radi na mobitelu bez problema”** koji je spomenuo kolega je Googleov **Gemma** (danas **Gemma 4 E2B / E4B**, prije Gemma 3n) koji se vrti preko **LiteRT-LM** (bivši MediaPipe LLM Inference), ili **Gemini Nano** ugrađen u Pixel/Samsung telefone. Oba se mogu odmah isprobati: Gemma u besplatnoj aplikaciji [Google AI Edge Gallery](https://play.google.com/store/apps/details?id=com.google.ai.edge.gallery), a Gemini Nano samo na podržanim telefonima.
- **Preporuka:** prvo kodovi bez AI-ja (fiskalni QR, HUB3 PDF417), zatim **ML Kit OCR + Gemma 4 E2B** na uređaju za strukturu (JSON), s korisnikovom provjerom prije spremanja. **Gemini Nano** je opcionalno brži put na telefonima koji ga imaju. **Oblak** (Claude/Gemini) samo uz izričit pristanak, kao zadnja rezerva.
- Nijedan izvor ne navodi izmjerenu kvalitetu na **hrvatskim** računima. To treba izmjeriti na vlastitom uzorku (vidi Otvorena pitanja).

## Što treba izvući

| Vrsta | Polja |
|---|---|
| Fiskalni račun (kafić, restoran, trgovina) | trgovac (naziv, OIB), datum i vrijeme, ukupno, valuta, PDV po stopama, stavke (naziv, količina, cijena), način plaćanja, JIR/ZKI |
| Račun s HUB3 uplatnicom (režije) | primatelj, IBAN, model, poziv na broj, iznos, datum dospijeća, opis |

## Prvi prolaz bez AI-ja: kodovi na papiru

**Fiskalni QR kod.** Obavezan na računima od 1. 1. 2021. ([NN 70/2020](https://narodne-novine.nn.hr/eli/sluzbeni/2020/70/1390)), a od 1. 1. 2026. ga uređuje novi *Pravilnik o fiskalizaciji računa u krajnjoj potrošnji* ([NN 153/2025](https://narodne-novine.nn.hr/clanci/sluzbeni/2025_12_153_2278.html), čl. 17–18). QR „minimalno sadrži”: URL stranice Porezne uprave za provjeru računa, **JIR ili ZKI**, **datum i vrijeme izdavanja** i **ukupni iznos**, odvojene separatorima. **Nema** OIB-a ni naziva trgovca, stavki, PDV-a ni načina plaćanja. Provjera na [porezna.gov.hr](https://porezna.gov.hr/fiskalizacija/gotovinski-racuni/provjeri-fiskalni-racun) vraća samo je li račun evidentiran (uz „Nisam robot”), ne podatke o trgovcu. Točan zapis URL-a (nazivi parametara, format datuma i iznosa) pravilnik ne propisuje: treba ga očitati s nekoliko stvarnih računa.

Vrijednost za aplikaciju: QR daje **pouzdan iznos i datum-vrijeme** bez ikakvog modela, i služi kao **provjera** AI-ja (ako se AI-jev „ukupno” ne slaže s QR-om, polje se označi za provjeru). JIR je i dobar ključ protiv dvostrukog unosa istog računa.

**HUB3 PDF417** na papirnatim računima pokriva sve podatke za plaćanje (IBAN, model, poziv na broj, iznos, opis). Aplikacija ga već čita (`apps/money/src/bills/`, zxing-wasm + `parseHub3`). Datum dospijeća nije u barkodu i ostaje za tekst/AI. Na Androidu postoji i [ML Kit Barcode Scanning](https://developers.google.com/ml-kit/vision/barcode-scanning) (QR i PDF417, na uređaju), ali isti zxing-wasm u webviewu je dovoljan i zajednički s desktopom.

## Kandidati na uređaju

| Kandidat | Ulaz | Veličina / RAM | Uređaji | Brzina | Licenca | Desktop (Windows) |
|---|---|---|---|---|---|---|
| **Gemma 4 E2B** (LiteRT-LM) | slika + tekst, JSON uz ograničeno dekodiranje | `.litertlm` 2,58 GB; vršno ~1,7 GB (CPU) / ~0,7 GB (GPU) | bilo koji Android s dovoljno RAM-a (realno 8 GB+); nije vezan za proizvođača | S26 Ultra GPU: prefill 3808 tok/s, dekodiranje 52 tok/s, prvi token 0,3 s | **Apache 2.0** | da (LiteRT-LM na Windowsu, ili llama.cpp/LM Studio) |
| **Gemma 4 E4B** (LiteRT-LM) | isto, bolja kvaliteta | 3,66 GB; vršno ~3,3 GB (CPU) / ~0,7 GB (GPU) | jači telefoni, 12 GB+ RAM preporučljivo | S26 Ultra GPU: dekodiranje 22 tok/s (s MTP 37–49) | **Apache 2.0** | da |
| **Gemini Nano** (ML Kit GenAI Prompt API) | slika + tekst; strukturirani izlaz eksperimentalan | model dijeli sustav (AICore), aplikacija ne nosi model | Nano 4: Pixel 10/11, Galaxy S25/S26, Z Fold7/8, Z Flip7/8…; Nano 3: Pixel 9 | brzo (NPU), ali s kvotom po aplikaciji i samo u prvom planu | Googleovi uvjeti (nije otvoren model) | ne |
| **Gemma 3n E2B/E4B** | slika + tekst | 2,97 / 4,24 GB | kao Gemma 4 | sporija od Gemme 4 | Gemma Terms of Use | da |
| **ML Kit Text Recognition v2** (samo OCR) | slika → tekst s položajem redaka | ~4 MB (u APK-u) ili ~260 KB + Play Services | svi Android uređaji, minSdk 23 | ispod sekunde | besplatno, na uređaju | ne (na desktopu Windows OCR) |

Izvori za tablicu: [Gemma 4 model card](https://gemma.ai/models/gemma-4/model-card/), [LiteRT-LM pregled i mjerenja](https://developers.google.com/edge/litert-lm/overview), [Gemma 4 E4B na Hugging Faceu](https://huggingface.co/litert-community/gemma-4-E4B-it-litert-lm), [LiteRT-LM GitHub](https://github.com/google-ai-edge/LiteRT-LM), [ML Kit GenAI (popis uređaja)](https://developers.google.com/ml-kit/genai), [Prompt API za Android](https://developers.google.com/ml-kit/genai/prompt/android), [Gemma 3n](https://gemma.ai/models/gemma-3n/), [ML Kit Text Recognition v2](https://developers.google.com/ml-kit/vision/text-recognition/v2/android).

### Gemma 4 (E2B, E4B)

Objavljena 31. 3. 2026., svi modeli primaju sliku, kontekst 128K (E4B na uređaju do 32K). Učena na 140+ jezika, ali hrvatski nije posebno naveden. **Apache 2.0** znači da nema ograničenja za aplikaciju pod MIT licencom, a model se ionako preuzima zasebno. LiteRT-LM ima stabilan **Kotlin** API (`com.google.ai.edge.litertlm:litertlm-android`), GPU na Androidu i Windowsu, NPU u pretpregledu, te **ograničeno dekodiranje** (constrained decoding / function calling) kojim se izlaz drži u JSON shemi. Gemma 4 radi i kroz llama.cpp (`libmtmd` navodi Gemma 3/4 kao multimodalne), što na desktopu znači i LM Studio, koji je već spomenut u dokumentu 05.

Procjena brzine (vlastita, nije izmjerena): JSON za račun je 300–500 tokena, pa je E2B na GPU-u ~6–10 s dekodiranja plus kodiranje slike (vrijeme nije objavljeno) plus učitavanje modela pri prvom pozivu. E4B je otprilike dvostruko sporiji. Na srednjoj klasi i na CPU-u treba računati na desetke sekundi.

O točnosti na računima postoje samo neformalni podaci: jedan LoRA adapter za E4B mjeri F1 po poljima 79 % za osnovni model i 87 % nakon dotreniravanja, na samo 60 računa ([Hugging Face](https://huggingface.co/singhabhishekkk/apprentice-gemma4-e4b-lora-receipts)). To je red veličine, ne obećanje.

### Gemini Nano (ML Kit GenAI Prompt API)

Prompt API je **GA** za tekst i sliku, a strukturirani izlaz i function calling su još *Experimental*. Model drži sustavna usluga **AICore**, pa aplikacija ne preuzima gigabajte. Google za ovaj slučaj izričito preporučuje kombinaciju: prvo ML Kit OCR, pa tekst + slika u model („Intelligent document scanning” u [dokumentaciji](https://developers.google.com/ml-kit/genai/prompt/android)). Ograničenja: samo popisani uređaji (Pixel 9 i noviji, Samsung Galaxy S25 i noviji, preklopni Samsungovi), ovisno o RAM-u i ažuriranju AICore-a. Postoje kvota po aplikaciji (`PER_APP_BATTERY_USE_QUOTA_EXCEEDED`) i zabrana rada u pozadini (`BACKGROUND_USE_BLOCKED`). Nema ga na Windowsu. Dobar je kao **brži put** na telefonima koji ga imaju, ali ne kao jedini.

### ML Kit OCR + mali tekstni model ili pravila

[ML Kit Text Recognition v2](https://developers.google.com/ml-kit/vision/text-recognition/v2/languages) ima **hrvatski u najvišoj razini podrške** (latinično pismo). Dijakritike nisu posebno spomenute, pa ih treba provjeriti na uzorku. OCR daje retke s koordinatama. Na tome se mogu graditi pravila (regex za IBAN, iznose, datum, „UKUPNO”, „PDV 25 %”, „Način plaćanja: kartice”), kao što aplikacija već radi s tekstom PDF-a. Za stavke i nestandardne račune pravila su krhka, pa tu tekst ide u Gemmu ili Nano. Prednost ovog puta je da model dobiva **točan tekst** s dijakriticima i ne mora sam „čitati” zgužvan termalni papir. Ako se šalje i slika, kvaliteta je u pravilu još bolja.

### Ostali mali vizualni modeli (zašto ne kao prvi izbor)

- **MiniCPM-V 4.7 (1B)**, Apache 2.0, ima službene aplikacije za Android, ali nema objavljenih OCR rezultata ni brzine na Androidu. **MiniCPM-OCR 1.0** ima najjače OCR rezultate, ali je „primarno kineski i engleski” i za sad radi samo na iOS-u ([Hugging Face](https://huggingface.co/openbmb/MiniCPM-OCR-1.0)).
- **Qwen3-VL-2B** (Apache 2.0) navodi OCR na 32 jezika, ali nema službenog puta za mobitel ([kartica](https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct)).
- **SmolVLM2** (256M–2,2B, Apache 2.0) radi kroz llama.cpp, ali je **samo engleski** ([kartica](https://huggingface.co/HuggingFaceTB/SmolVLM2-2.2B-Instruct)).
- **PaliGemma 2** traži dotreniravanje i slabija je na dokumentima (DocVQA 73,6 za 3B na 448 px). **Florence-2** i **Donut** su stariji specijalizirani modeli bez puta za Android i bez višejezične podrške. **Phi-4-multimodal** (5,6B) je za GPU, a vid mu je samo engleski.

Izvor za llama.cpp: [docs/multimodal.md](https://github.com/ggml-org/llama.cpp/blob/master/docs/multimodal.md).

## Oblak kao opcija (samo uz pristanak)

Procjena za jednu fotografiju ~1500×2000 px i ~300 tokena JSON-a, cijene na dan 2026-12-20:

| Model | Približno po slici | Napomena |
|---|---|---|
| Claude Haiku 5.5 | ~0,0005 USD | 3888 tokena za sliku; [cijene](https://platform.claude.com/docs/en/about-claude/pricing), [vid](https://platform.claude.com/docs/en/build-with-claude/vision) |
| Claude Sonnet 5.5 | ~0,011 USD | za teške slučajeve |
| Gemini 2.5 Flash-Lite (plaćeni) | ~0,0003 USD | **besplatni sloj koristi podatke za poboljšanje proizvoda**, pa dolazi u obzir samo plaćeni ([cijene](https://aistudio.google.com/docs/pricing), [logovi](https://aistudio.google.com/docs/logs-policy): čuvanje do 55 dana) |
| OpenAI gpt-5.4-nano | ~0,001 USD | [cijene](https://developers.openai.com/api/docs/pricing) |

Cijena je zanemariva: tisuću računa godišnje je ispod 1 USD s Haiku. Smanjivanje slike na ~1000 px po dužoj strani prepolovljuje trošak. Točnost velikih modela na lošim fotografijama je osjetno bolja od modela na mobitelu (to je opće iskustvo, ne izmjereno na hrvatskim računima). Cijena u privatnosti je velika: slika računa otkriva gdje je korisnik bio, kada i što je kupio, a obećanje iz `PRIVACY.md` je da podaci ne napuštaju uređaj. Zato oblak može biti samo **isključen po zadanom**, s jasnim pristankom (po računu ili trajno u Postavkama), vlastitim API ključem korisnika i izmjenom `PRIVACY.md`. Uvjete čuvanja podataka kod Anthropica i OpenAI-ja treba provjeriti prije odluke (u ovom istraživanju nisu pročitani).

## Integracija u Tauri 2 Android

- **Plugin u Kotlinu** ([Tauri: mobilni pluginovi](https://v2.tauri.app/develop/plugins/develop-mobile/)): `@Command` metode `recognizeText(path)` (ML Kit), `extractReceipt(path, ocrText)` (LiteRT-LM ili Prompt API) i `modelStatus()`. Webview ih zove preko `invoke`, a rezultat je JSON koji parsira `@money/core`. Isti TS sloj koristi i desktop, s drugim izvorom OCR-a (Windows OCR) i modela.
- **Ovisnosti:** `com.google.mlkit:text-recognition` (u APK-u, radi bez Play Services), `com.google.ai.edge.litertlm:litertlm-android`, a po izboru `com.google.mlkit:genai-prompt`.
- **Model (2,6 GB) ne ide u APK.** Preuzima se na zahtjev korisnika (Postavke → „Preuzmi model za račune”, s prikazom veličine, samo na Wi-Fi) u privatnu mapu aplikacije (`context.filesDir`/`noBackupFilesDir`). Brisanje aplikacije ga briše. Preuzimanje s Hugging Facea je mrežni zahtjev bez korisničkih podataka, ali ga treba navesti u `PRIVACY.md`. Alternativa je Play Asset Delivery ako aplikacija ide na Google Play.
- **Tok:** kamera ili galerija → QR/PDF417 (zxing-wasm) → OCR → model (ako je preuzet) → obrazac s popunjenim poljima i označenim nesigurnim poljima → korisnik potvrđuje → transakcija. AI nikad ne sprema ništa sam.

## Windows desktop

Gemma 4 radi i na Windowsu (LiteRT-LM CPU/GPU, ili llama.cpp/LM Studio na `localhost`), pa **ista obitelj modela i isti prompt/shema** mogu služiti na obje platforme. ML Kit i Gemini Nano postoje samo na Androidu. Na desktopu je njihov ekvivalent Windows OCR, koji glavna sesija upravo uvodi, plus lokalna Gemma.

## Preporuka

**Primarni pipeline (offline, na uređaju):**
1. **Kodovi:** fiskalni QR (iznos, datum-vrijeme, JIR) i HUB3 PDF417 (podaci za plaćanje). Za režije je to često dovoljno, bez AI-ja.
2. **OCR:** ML Kit Text Recognition v2 (Android) / Windows OCR (desktop).
3. **Pravila** za česta polja (OIB, ukupno, PDV, način plaćanja, IBAN, dospijeće), kao postojeći regex nad tekstom PDF-a.
4. **Gemma 4 E2B** (LiteRT-LM, ograničeno dekodiranje u JSON shemu) za trgovca, stavke i sve što pravila ne nađu. Ulaz je OCR tekst + slika. E4B je opcija za jače telefone.
5. **Provjere:** zbroj stavki = ukupno = iznos iz QR-a. Što se ne slaže, ide korisniku na potvrdu.

**Rezerva:** Gemini Nano umjesto Gemme na Pixel 9+/Galaxy S25+ (bez preuzimanja modela, brže). Ako model nije preuzet ili je telefon preslab, vrijede samo koraci 1–3 i ručni unos. **Oblak** (Claude Haiku) je opcija tek uz izričit pristanak.

## Otvorena pitanja

1. Koji je model kolega mislio? Vjerojatno Gemma u AI Edge Gallery. Treba ga pitati i isprobati na 10–20 vlastitih računa.
2. **Mjerenje:** skup od ~30 stvarnih računa (kafić, restoran, trgovina, režije; termalni, zgužvani, loše svjetlo) s ručno upisanim točnim vrijednostima. Na njemu usporediti Gemmu 4 E2B/E4B, Nano i Haiku po točnosti polja, dijakriticima i vremenu.
3. Na kojem telefonu korisnik radi (model, RAM)? O tome ovisi E2B ili E4B i je li Nano uopće dostupan.
4. Točan zapis fiskalnog QR-a (nazivi parametara, format datuma i iznosa) treba očitati sa stvarnih računa.
5. Vrijeme kodiranja slike u Gemmi 4 na Androidu nije objavljeno. Treba ga izmjeriti, uz potrošnju baterije.
6. Je li oblak uopće prihvatljiv kao opcija, i ako jest, s čijim API ključem (preporuka: korisnikovim)?
7. Stavke računa: spremaju li se kao split transakcija po kategorijama ili samo kao bilješka?
