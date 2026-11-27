# Stryket ⚽

Sidan för vårt stryktipsgäng: vems tur det är, live-följning av veckans kupong, kassan och statistik.

**Rotation:** Erik → Wilmer → Jakob → Fredrik (en lördag var).

## Så funkar det

| Del | Hur |
|---|---|
| Sidan | Statisk sida i `site/`, publiceras med GitHub Pages via `.github/workflows/pages.yml`. |
| Matcher & liveresultat | `scripts/build-data.mjs` hämtar från Svenska Spels öppna API och bygger `site/data/state.json`. Körs var 5:e minut på lördagar (14–22) och två gånger per dag annars. |
| Lägga in kupong | På sidan: tryck **📸 Läs in screenshot**. Bilden läses av direkt i webbläsaren (`site/ocr.js`) och tecknen fylls i. Kontrollera, tryck **✅ Skicka kupongen** → ett färdigifyllt GitHub-ärende öppnas → *Submit*. |
| Hur bilden läses | Gratis och lokalt, ingen AI-tjänst: **Tesseract.js (OCR)** läser lagnamnen för att veta vilken rad som är vilken match, och **pixelanalys** hittar de ifyllda rutorna. Kolumnerna 1/X/2 är de x-positioner där ifyllda rutor återkommer rad efter rad. |
| Spara | `.github/workflows/coupon.yml` kör `scripts/parse-coupon.mjs`, som sparar kupongen i `data/coupons/<omgång>.json`, svarar i ärendet och stänger det. (Valfritt: saknas rader men finns en bild och secret `ANTHROPIC_API_KEY`, läses bilden av med Claude som reserv.) |
| Kassa | Räknas fram i `config.json` → `kassa`: 2 000 kr i nov 2026 och +2 000 kr den 1:a varje månad. Insatserna betalar var och en själv, så de påverkar inte kassan – men vinster läggs till (`addWinnings`). Engångsposter läggs i `adjustments`, t.ex. `{ "date": "2027-01-10", "amount": -500, "note": "Uttag" }`. |

## Engångsinställningar på GitHub

1. **Settings → Pages → Source: GitHub Actions.**
2. *(Valfritt)* **Settings → Secrets → Actions:** `ANTHROPIC_API_KEY` – bara som reserv om man skickar en bild utan rader. Behövs inte för vanlig användning.
3. **Gruppkod (så att alla kan skicka kuponger utan GitHub-konto):** öppna `https://widell98.github.io/Stryket-/setup.html` och följ stegen. Den skapar en krypterad nyckel som läggs i `config.json` under `"submit"`. Dela gruppkoden i gruppchatten – första gången någon skickar en kupong frågar sidan efter den, sedan kommer telefonen ihåg den.
   *Nyckeln får bara skapa ärenden i det här repot. Byt gruppkod/nyckel genom att köra setup-sidan igen.*
4. Kör **Actions → Bygg och publicera sidan → Run workflow** första gången.

## Rätta en kupong

Redigera ärendet (fyll i fältet *Rader*) så körs det igen, eller ändra JSON-filen i `data/coupons/` direkt.
För reducerade system räknas vinsten ungefärligt (bästa raden). Rätt belopp kan sättas med `"payoutOverride": 1234` i kupongfilen.

## Lokalt

```bash
npm install
npm run serve   # bygger data och startar http://localhost:8080
```
