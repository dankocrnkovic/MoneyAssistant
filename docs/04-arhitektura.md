# Arhitektura: prijedlog

Datum: 2026-12-19. Status: prihvaćeno (Tauri 2 + React + TypeScript + SQLite), kostur postavljen.

## Zahtjevi

- Instalabilna (nativna) aplikacija: prvo Windows desktop, zatim Android.
- Poznate tehnologije: TypeScript + React za UI, C# / .NET za backend.
- Podaci ostaju lokalno; jedan korisnik; offline rad.
- Brz unos u registar tipkovnicom (desktop) i jednostavan unos/pregled na mobitelu.

## Usporedba opcija

| | **Tauri 2 + React + TS** | React Native (+ RN Windows) | .NET MAUI / Avalonia |
|---|---|---|---|
| Windows desktop | ✅ odlično, mali instalacijski paket (~10 MB) | ⚠️ RN Windows radi, ali slab ekosustav (gridovi, biblioteke) | ✅ (Avalonia odlično, MAUI slabije) |
| Android | ✅ isti projekt (`tauri android`) | ✅ odlično | ✅ |
| UI tehnologija | React (poznato) | React Native (slično, ali druge komponente) | XAML |
| Dijeljenje koda desktop ↔ mobitel | ~100 % logike, UI s dva layouta | logika + dio UI-ja | ~100 % |
| Gusti grid/registar za tipkovnicu | ✅ bogat izbor (TanStack Table, AG Grid…) | ⚠️ teško | ✅ |
| Što je novo za tebe | malo Rusta (tanka ljuska, većinom konfiguracija) | RN Windows specifičnosti | XAML |

"Nativno" ovdje znači instalabilna aplikacija s vlastitim prozorom, ikonom i pristupom datotečnom sustavu. UI se crta kroz sistemski WebView (WebView2 na Windowsu, Android System WebView). Ako ti je cilj doslovno nativne kontrole operacijskog sustava, onda je bolji izbor Avalonia (C#).

## Preporuka: Tauri 2 + React + TypeScript + SQLite

Najbolje pogađa kombinaciju "React mi je blizak", "prvo desktop" i "isti kod kasnije na Androidu", a desktop registar dobiva najjači ekosustav gridova.

### Struktura (monorepo, pnpm workspaces)

```
apps/
  money/                 Tauri 2 aplikacija (React + Vite); isti projekt gradi Windows i Android
packages/
  core/                  domena u čistom TS-u: računi, transakcije, split, prijenosi, saldo,
                         ponavljajuće stavke (raspored, sljedeći rok), budžet; bez UI-ja, s testovima
  db/                    SQLite shema + migracije + repozitoriji
  import-mny/            uvoz iz data/money_raw.sqlite u novu shemu (koristi dekodirana pravila iz docs/02, 03)
tools/mny-export/        postojeći izvoz iz .mny (Java/Jackcess)
server/ (kasnije)        ASP.NET Core sinkronizacija desktop ↔ Android, samo ako bude potrebna
```

### Ključne odluke

- **Iznosi kao cijeli brojevi u centima** (`INTEGER`), nikad float. Valuta po računu (ISO kod), tečajevi u zasebnoj tablici.
- **Svaka transakcija ima stabilni UUID**, ne autoincrement. To je preduvjet za kasniju sinkronizaciju između uređaja.
- **Domenska logika u `packages/core`**, pokrivena testovima koji koriste tvoje potvrđene brojke (saldi, rokovi ponavljajućih stavki, budžet za 11/2026) kao "zlatni" rezultat.
- **Sinkronizacija desktop ↔ Android dolazi kasnije.** Opcije su vlastiti mali .NET API (tu dolazi C#) ili sinkronizacija datoteke preko clouda. Do tada je desktop izvor istine.

### Potrebni alati

| Alat | Stanje |
|---|---|
| Node 24, npm | ✅ instalirano |
| MSVC Build Tools 2022 | ✅ instalirano |
| WebView2 | ✅ instalirano |
| Rust (rustup) | ❌ treba instalirati (za Tauri) |
| pnpm | ❌ (npm install -g pnpm, ili corepack) |
| Android Studio / SDK / NDK | ❌ tek za Android fazu |

## Plan prve iteracije (MVP desktop)

1. Postaviti monorepo, Tauri 2 + React kostur, SQLite.
2. `core` + `db`: računi, kategorije, primatelji, transakcije (split, prijenos), saldo.
3. `import-mny`: uvoz iz `money_raw.sqlite`; test da se saldi poklapaju.
4. UI: popis računa sa saldima, registar s tekućim saldom (prvo samo prikaz).
5. Unos i uređivanje transakcija u registru (tipkovnica, autocomplete primatelja).
