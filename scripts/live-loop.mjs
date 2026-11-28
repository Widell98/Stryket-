// Live-läge: körs som ett långt GitHub Actions-jobb under matcheftermiddagen.
// Varje minut: hämta senaste kuponger + resultat, bygg state.json och lägg den på grenen "live".
// Sidan läser den filen direkt (raw.githubusercontent.com) – oberoende av GitHubs schemaläggning.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const stateFile = path.join(root, "site/data/state.json");
const INTERVAL = 60e3;
const MAX_MINUTES = Number(process.env.LIVE_MAX_MINUTES ?? 340);
const started = Date.now();
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "pipe", encoding: "utf8", ...opts });

function relevantDraw(state) {
  // Omgången som har matcher nära i tid (från 3 h sedan till 4 h framåt)
  const now = Date.now();
  return Object.values(state.draws).find((d) =>
    d.events.some((e) => e.start && new Date(e.start) - now < 4 * 36e5 && now - new Date(e.start) < 3 * 36e5),
  );
}

function publish() {
  const repo = process.env.GITHUB_REPOSITORY, token = process.env.GITHUB_TOKEN;
  if (!repo || !token) { console.log("(lokalt läge – publicerar inte)"); return; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-"));
  fs.copyFileSync(stateFile, path.join(tmp, "state.json"));
  const git = (...a) => sh("git", a, { cwd: tmp });
  git("init", "-q");
  git("checkout", "-q", "-b", "live");
  git("-c", "user.name=stryket-bot", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com", "add", "state.json");
  git("-c", "user.name=stryket-bot", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com", "commit", "-q", "-m", "Livedata");
  git("push", "-q", "-f", `https://x-access-token:${token}@github.com/${repo}.git`, "live");
  fs.rmSync(tmp, { recursive: true, force: true });
}

for (let round = 1; ; round++) {
  try { sh("git", ["pull", "-q", "--ff-only", "origin", "main"], { cwd: root }); } catch { /* lokalt eller ingen ändring */ }
  try {
    sh("node", ["scripts/build-data.mjs"], { cwd: root });
  } catch (err) {
    console.warn("Bygget misslyckades:", err.message);
  }
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  const draw = relevantDraw(state);
  if (!draw) { console.log("Inga matcher nära i tid – avslutar."); break; }
  const live = draw.events.filter((e) => e.status !== "NotStarted" && !e.final).length;
  const done = draw.events.filter((e) => e.final).length;
  try { publish(); } catch (err) { console.warn("Kunde inte publicera:", err.message); }
  console.log(`#${round} ${new Date().toISOString()} ${draw.name}: ${live} pågår, ${done}/13 klara`);
  if (done === draw.events.length) { console.log("Alla matcher klara – avslutar."); break; }
  if ((Date.now() - started) / 6e4 > MAX_MINUTES) { console.log("Tidsgräns – avslutar."); break; }
  await new Promise((r) => setTimeout(r, INTERVAL));
}
