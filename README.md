# Stryket ⚽

Sidan för vårt stryktipsgäng: vems tur det är, live-följning av veckans kupong, kassan och statistik.

**Rotation:** Erik → Wilmer → Jakob → Fredrik (en lördag var).

## Så funkar det

| Del | Hur |
|---|---|
| Sidan | Statisk sida i `site/`, publiceras med GitHub Pages via `.github/workflows/pages.yml`. |
| Matcher & liveresultat | `scripts/build-data.mjs` hämtar från Svenska Spels öppna API och bygger `site/data/state.json`. Körs var 5:e minut på lördagar (14–22) och två gånger per dag annars. |
| Lägga in kupong | På sidan: tryck **📸 Ladda upp screenshot** (eller fyll i tecknen och tryck **Skicka ifyllda rader**). Det öppnar ett färdigifyllt GitHub-ärende – klistra in screenshoten och tryck *Submit*. |
| Läsa screenshot | `.github/workflows/coupon.yml` kör `scripts/parse-coupon.mjs`, som läser av kupongen med Claude, sparar den i `data/coupons/<omgång>.json`, svarar i ärendet och stänger det. |
| Kassa | Räknas fram i `config.json` → `kassa`: 2 000 kr i nov 2026 och +2 000 kr den 1:a varje månad. Insatserna betalar var och en själv, så de påverkar inte kassan – men vinster läggs till (`addWinnings`). Engångsposter läggs i `adjustments`, t.ex. `{ "date": "2027-01-10", "amount": -500, "note": "Uttag" }`. |

## Engångsinställningar på GitHub

1. **Settings → Pages → Source: GitHub Actions.**
2. **Settings → Secrets and variables → Actions → New repository secret:** `ANTHROPIC_API_KEY` (behövs bara för screenshot-läsningen; ifyllda rader funkar utan).
3. **Settings → Collaborators:** lägg till Wilmer, Jakob och Fredrik. Bara ägare/collaborators kan lägga in kuponger.
4. Kör **Actions → Bygg och publicera sidan → Run workflow** första gången.

## Rätta en kupong

Redigera ärendet (fyll i fältet *Rader*) så körs det igen, eller ändra JSON-filen i `data/coupons/` direkt.
För reducerade system räknas vinsten ungefärligt (bästa raden). Rätt belopp kan sättas med `"payoutOverride": 1234` i kupongfilen.

## Lokalt

```bash
npm install
npm run serve   # bygger data och startar http://localhost:8080
```
