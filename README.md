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
| Gissad utdelning | Från spelstopp tills den officiella utdelningen finns visar kupongen "Slutar det som det står nu": antal rätt och ungefärlig vinst. Pågående matcher räknas enligt ställningen och ej startade som oddsens favorit. Antal vinnare i Sverige uppskattas från omsättningen och hur folket har spelat (`site/prognos.js`, kalibrerat mot omg. 4955–4982: oftast inom ±30 % för 10–12 rätt). Under 15 kr betalas inget ut. |
| Behöver gå in | Under kupongen: hur många av matcherna som är kvar som måste gå in för 10–13 rätt, vilka pågående matcher som måste vända (och hur många mål som behövs) och vilka som går in men där ett mål kan förstöra. |
| Kassa | Räknas fram i `config.json` → `kassa`: 2 000 kr i nov 2026 och +2 000 kr den 25:e varje månad. Insatserna betalar var och en själv, så de påverkar inte kassan – men vinster läggs till (`addWinnings`). Engångsposter läggs i `adjustments`, t.ex. `{ "date": "2027-01-10", "amount": -500, "note": "Uttag" }`. |

## Kod till sidan

Sidan är låst med gängets kod (just nu en saltad hash i `config.json` → `"access"`). Koden skrivs in en gång per telefon.
Det är ett lås på sidan, inte ett riktigt skydd: repot är publikt, så den som letar i koden kan se kuponger och statistik.
Byt kod: kör `node -e` -skriptet nedan med ny kod och ersätt `"access"`, och kör setup-sidan igen med samma kod.

```bash
node -e 'const c=require("crypto"),s=c.randomBytes(16);console.log(JSON.stringify({salt:s.toString("base64"),iterations:200000,hash:c.pbkdf2Sync(process.argv[1].trim().toLowerCase(),s,200000,32,"sha256").toString("base64")}))' NYKOD
```

## Engångsinställningar på GitHub

1. **Settings → Pages → Source: GitHub Actions.**
2. *(Valfritt)* **Settings → Secrets → Actions:** `ANTHROPIC_API_KEY` – bara som reserv om man skickar en bild utan rader. Behövs inte för vanlig användning.
3. **Skicka kuponger utan GitHub-konto:** öppna `https://widell98.github.io/Stryket-/setup.html` och följ stegen med **samma kod som till sidan**. Den skapar en krypterad nyckel som läggs i `config.json` under `"submit"`.
   *Nyckeln får bara skapa ärenden i det här repot. Ny nyckel: kör setup-sidan igen.*
4. Kör **Actions → Bygg och publicera sidan → Run workflow** första gången.

## Rätta en kupong

Redigera ärendet (fyll i fältet *Rader*) så körs det igen, eller ändra JSON-filen i `data/coupons/` direkt.
För reducerade system räknas vinsten ungefärligt (bästa raden). Rätt belopp kan sättas med `"payoutOverride": 1234` i kupongfilen.

## Lokalt

```bash
npm install
npm run serve   # bygger data och startar http://localhost:8080
```
