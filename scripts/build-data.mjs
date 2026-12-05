// Bygger site/data/state.json: alla inlagda kuponger + matchdata/resultat från Svenska Spel.
// Körs av GitHub Actions (vid push, på schema under lördagar och manuellt).
import fs from "node:fs/promises";
import path from "node:path";
import { fetchDraw, fetchOpenDraws, loadDraw, normalizeDraw } from "./svenskaspel.mjs";

const root = path.resolve(import.meta.dirname, "..");
const couponDir = path.join(root, "data/coupons");
const outFile = path.join(root, "site/data/state.json");

const coupons = [];
for (const f of (await fs.readdir(couponDir)).filter((f) => f.endsWith(".json")).sort()) {
  coupons.push(JSON.parse(await fs.readFile(path.join(couponDir, f), "utf8")));
}

const draws = {};
let openDraw = null;
try {
  const open = (await fetchOpenDraws()).sort((a, b) => a.drawNumber - b.drawNumber)[0];
  if (open) {
    openDraw = normalizeDraw(open, null);
    draws[open.drawNumber] = openDraw;
  }
} catch (err) {
  console.warn("Kunde inte hämta öppen omgång:", err.message);
}

// Senaste stängda omgångarna – för live-läget efter spelstopp och för att kunna lägga in
// kuponger i efterhand. Mellan spelstopp och nästa öppning finns ingen öppen omgång,
// så då letar vi uppåt från senast kända omgång.
const wanted = new Set(coupons.map((c) => c.drawNumber));
let latest = openDraw ? openDraw.drawNumber - 1 : Math.max(0, ...wanted);
if (!openDraw && latest) {
  try {
    for (let n = latest + 1; n < latest + 10; n++) {
      if (!(await fetchDraw(n))) break;
      latest = n;
    }
  } catch (err) {
    console.warn("Kunde inte leta efter senaste omgång:", err.message);
  }
}
const RECENT = 4; // så många stängda omgångar bakåt går att lägga in kupong för
for (let n = latest; n > latest - RECENT && n > 0; n--) wanted.add(n);

for (const n of wanted) {
  if (draws[n]) continue;
  try {
    const d = await loadDraw(n);
    if (d) draws[n] = d;
  } catch (err) {
    console.warn(`Kunde inte hämta omgång ${n}:`, err.message);
  }
}

const state = { generatedAt: new Date().toISOString(), openDrawNumber: openDraw?.drawNumber ?? null, draws, coupons };
await fs.mkdir(path.dirname(outFile), { recursive: true });
await fs.writeFile(outFile, JSON.stringify(state));
await fs.copyFile(path.join(root, "config.json"), path.join(root, "site/config.json"));
console.log(`state.json: ${coupons.length} kuponger, ${Object.keys(draws).length} omgångar (öppen: ${state.openDrawNumber ?? "-"})`);
