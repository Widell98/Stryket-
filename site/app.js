import { readCoupon } from "./ocr.js";
import { couponForecast, needList } from "./prognos.js";
import { decryptToken, checkAccess, savedCode, saveCode } from "./groupkey.js";

// Stryket – klientlogik. Läser config.json + data/state.json (byggs av GitHub Actions).
const $ = (id) => document.getElementById(id);
const kr = (n) => `${Math.round(n).toLocaleString("sv-SE")} kr`;
const num = (n) => Number(n).toLocaleString("sv-SE");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const SIGNS = ["1", "X", "2"];
const TZ = "Europe/Stockholm";
const genitive = (name) => (/[sxz]$/i.test(name) ? name : `${name}s`);
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};

let config, state;

// ---------- Spelare ----------
const avatarOf = (name) => config.avatars?.[name] ?? { emoji: name?.[0] ?? "?", color: "#888" };
const av = (name, size = "") => {
  const a = avatarOf(name);
  return `<span class="av ${size}" style="--c:${esc(a.color)}" title="${esc(name)}">${esc(a.emoji)}</span>`;
};

// ---------- Rotation ----------
function rotationIndex(dateIso) {
  const anchor = new Date(config.rotationAnchor.date + "T12:00:00Z");
  const weeks = Math.round((new Date(dateIso) - anchor) / (7 * 864e5));
  const i0 = config.players.indexOf(config.rotationAnchor.player);
  const n = config.players.length;
  return (((i0 + weeks) % n) + n) % n;
}
const playerFor = (dateIso) => config.players[rotationIndex(dateIso)];
// Nästa spelstopp (lördag 15:59) – används när ingen omgång är öppen, t.ex. lördag kväll.
function nextSaturday() {
  const d = new Date();
  d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7));
  d.setUTCHours(14, 59, 0, 0); // 15:59 svensk vintertid
  if (d <= new Date()) d.setDate(d.getDate() + 7);
  return d.toISOString();
}

// ---------- Odds & folket ----------
// Oddsen omräknade till sannolikhet (spelbolagens marginal borträknad) – "proffsens" bedömning.
function oddsPct(e) {
  if (!e?.odds) return null;
  const inv = SIGNS.map((s) => (e.odds[s] ? 1 / e.odds[s] : 0));
  const sum = inv.reduce((a, b) => a + b, 0);
  if (!sum) return null;
  return Object.fromEntries(SIGNS.map((s, i) => [s, Math.round((inv[i] / sum) * 100)]));
}
// Förväntat antal rätt för kupongens bästa rad enligt oddsen (summan av chansen att varje match går in).
// Jämför man faktiskt antal rätt med detta tar man hänsyn till hur mycket kupongen garderade.
function expectedCorrect(coupon, draw) {
  let sum = 0;
  for (const [i, pick] of coupon.picks.entries()) {
    const e = draw?.events?.[i];
    if (!e?.odds) return null;
    const inv = SIGNS.map((s) => (e.odds[s] ? 1 / e.odds[s] : 0));
    const tot = inv.reduce((a, b) => a + b, 0);
    if (!tot) return null;
    sum += SIGNS.reduce((a, s, k) => a + (pick.includes(s) ? inv[k] / tot : 0), 0);
  }
  return sum;
}
// Spelvärde: oddsen ger tecknet klart högre chans än vad folket har spelat det.
function valueSigns(e) {
  const o = oddsPct(e), f = e?.folket;
  if (!o || !f) return [];
  return SIGNS.filter((s) => o[s] - f[s] >= 8);
}
function insightHtml(e) {
  const o = oddsPct(e), f = e?.folket, t = e?.tidningar;
  if (!o && !f) return "";
  const row = (cls, label, vals) => vals
    ? `<span class="lbl ${cls}">${label}</span>${SIGNS.map((s) => `<span class="cell ${cls}"><span class="bar"><span style="width:${vals[s] ?? 0}%"></span></span>${vals[s] ?? "–"}%</span>`).join("")}`
    : "";
  return `<div class="vs">
    <span></span>${SIGNS.map((s) => `<span class="head">${s}</span>`).join("")}
    ${row("o", "Oddsen", o)}${row("f", "Folket", f)}${row("t", "Tidningar", t)}
  </div>`;
}
const legendHtml = () => `
  <details class="legend">
    <summary>Vad betyder Oddsen, Folket och 💎?</summary>
    <div><b class="o">Oddsen</b> – spelbolagens odds omräknade till chans i procent. Proffsens bedömning av hur troligt varje utfall är.</div>
    <div><b class="f">Folket</b> – hur stor andel av alla rader i Sverige som har tippat 1, X eller 2.</div>
    <div><b class="g">💎 Värde</b> – oddsen tror mer på tecknet än folket gör. Går det in delar färre på potten, så det ger mer pengar.</div>
  </details>`;

// ---------- Kupongberäkningar ----------
function evaluate(coupon, draw) {
  const ev = draw?.events ?? [];
  let correct = 0, decided = 0, live = 0, possible = 0;
  const per = coupon.picks.map((p, i) => {
    const e = ev[i];
    const out = e?.outcome ?? null;
    const hit = out ? p.includes(out) : null;
    if (e?.final) { decided++; if (hit) { correct++; possible++; } }
    else { possible++; if (out) { live++; if (hit) correct++; } }
    return { pick: p, event: e, hit };
  });
  let rowsByCorrect = null, payout = 0;
  const allFinal = ev.length === 13 && ev.every((e) => e.final);
  if (allFinal) {
    let dp = [1];
    per.forEach(({ pick, hit }) => {
      const right = hit ? 1 : 0, wrong = pick.length - right;
      const next = new Array(dp.length + 1).fill(0);
      dp.forEach((c, k) => { next[k] += c * wrong; next[k + 1] += c * right; });
      dp = next;
    });
    rowsByCorrect = dp;
    const amount = (k) => draw.payouts?.find((p) => p.correct === k)?.amount ?? 0;
    if (coupon.reduced) payout = correct >= 10 ? amount(correct) : 0; // reducerat: uppskattning
    else for (let k = 10; k <= 13; k++) payout += (dp[k] ?? 0) * amount(k);
    if (coupon.share) payout = Math.round(payout * coupon.share); // andelsspel: bara vår andel av vinsten
    if (typeof coupon.payoutOverride === "number") payout = coupon.payoutOverride;
  }
  return { per, correct, decided, live, possible, allFinal, rowsByCorrect, payout };
}
const isLive = (draw) => draw?.events?.some((e) => e.status !== "NotStarted" && !e.final);

// ---------- Kassa ----------
function kassa(evals) {
  const k = config.kassa;
  const now = new Date();
  const [y, m] = k.startMonth.split("-").map(Number);
  let months = (now.getFullYear() - y) * 12 + (now.getMonth() + 1 - m);
  if (now.getDate() < k.depositDay) months -= 1;
  months = Math.max(0, months);
  const deposits = k.startAmount + months * k.monthlyDeposit;
  const adj = (k.adjustments ?? []).reduce((s, a) => s + Number(a.amount || 0), 0);
  const won = evals.reduce((s, e) => s + (e.r.allFinal ? e.r.payout : 0), 0);
  const balance = deposits + adj + (k.addWinnings ? won : 0); // insatser betalas privat
  const next = new Date(now.getFullYear(), now.getMonth() + (now.getDate() >= k.depositDay ? 1 : 0), k.depositDay);
  return { deposits, adj, won, balance, next };
}

// ---------- Vilken omgång gäller just nu? ----------
function pickCurrentDraw() {
  const open = state.openDrawNumber;
  // Senast stängda omgång. Mellan spelstopp och att nästa omgång öppnar (lördag–söndag) finns ingen öppen omgång.
  const closed = Object.values(state.draws)
    .filter((d) => new Date(d.regCloseTime) <= Date.now())
    .sort((a, b) => b.drawNumber - a.drawNumber);
  const prev = state.draws[open - 1] ?? closed[0];
  if (prev && !prev.finished && Date.now() - new Date(prev.regCloseTime) < 36 * 36e5) return prev;
  if (prev && Date.now() - new Date(prev.regCloseTime) < 20 * 36e5) return prev; // resultatet på lördagskvällen
  return state.draws[open] ?? prev ?? null;
}

// ================= HEM =================
function renderHero(current) {
  const open = state.draws[state.openDrawNumber];
  const close = open?.regCloseTime ?? nextSaturday();
  const idx = rotationIndex(close);
  const name = config.players[idx];
  const hasCoupon = state.coupons.some((c) => c.drawNumber === (open ?? current)?.drawNumber);
  const order = config.players.map((_, i) => config.players[(idx + i) % config.players.length]);
  const closeDate = new Date(close);
  $("hero").innerHTML = `
    <div class="hero">
      <div class="hero-top">
        ${av(name, "lg")}
        <div>
          <div class="kicker">Veckans spelare</div>
          <h1>${esc(genitive(name))} tur!</h1>
          <div class="meta">${esc(open?.name ?? "Nästa omgång")} · spelstopp ${closeDate.toLocaleString("sv-SE", { timeZone: TZ, weekday: "long", hour: "2-digit", minute: "2-digit" })}</div>
        </div>
      </div>
      <div class="clock" id="clock"></div>
      <div class="lineup">${order.map((p, i) => `${i ? '<span class="arrow">→</span>' : ""}<span class="who ${i === 0 ? "now" : ""}">${av(p, "sm")}${esc(p)}</span>`).join("")}</div>
      ${hasCoupon ? "" : `<a class="btn sun" href="#lagg-in">➕ Lägg in kupongen</a>`}
    </div>`;
  const tick = () => {
    const el = $("clock");
    if (!el) return;
    const ms = closeDate - Date.now();
    if (ms <= 0) { el.innerHTML = `<div style="width:auto;padding:8px 14px"><b style="font-size:18px">Spelstopp passerat</b></div>`; return; }
    const d = Math.floor(ms / 864e5), h = Math.floor(ms / 36e5) % 24, m = Math.floor(ms / 6e4) % 60;
    el.innerHTML = [[d, "dagar"], [h, "tim"], [m, "min"]].map(([v, l]) => `<div><b>${v}</b><small>${l}</small></div>`).join("");
  };
  tick();
  clearInterval(renderHero.t);
  renderHero.t = setInterval(tick, 20e3);
}

function renderSnapshot(draw) {
  const el = $("snapshot");
  const coupon = draw && state.coupons.find((c) => c.drawNumber === draw.drawNumber);
  if (!coupon) {
    const who = draw ? playerFor(draw.regCloseTime) : "";
    el.innerHTML = `<div class="card">
      <h2>Veckans kupong</h2>
      <p class="sub">${esc(draw?.name ?? "")}</p>
      <div class="empty"><span class="ico">🎟️</span>Ingen kupong inlagd ännu.<br>${esc(who)} – ta en screenshot när du har spelat!</div>
      <a class="card-link" href="#lagg-in">Lägg in kupongen →</a>
    </div>`;
    return;
  }
  const r = evaluate(coupon, draw);
  const status = r.allFinal ? "Slutresultat" : isLive(draw) ? "Live" : r.decided ? "Pågår" : "Inte startad";
  el.innerHTML = `<div class="card">
    <h2>${av(coupon.player, "sm")} ${esc(genitive(coupon.player))} kupong <span class="badge ${status === "Live" ? "live" : ""}">${status}</span></h2>
    <p class="sub">${esc(draw.name)} · ${num(coupon.rows)} rader</p>
    <div class="big-num">${r.correct}<small> rätt${r.allFinal ? "" : " just nu"}</small></div>
    <div class="dots">${r.per.map(({ hit, event: e }) => `<i class="${hit === true ? "ok" : hit === false ? "bad" : ""} ${e && !e.final && e.status !== "NotStarted" ? "live" : ""}"></i>`).join("")}</div>
    <div class="hint">${r.allFinal && draw.payouts?.length ? (r.payout ? `🎉 Vinst ${kr(r.payout)}!` : "Ingen vinst den här gången.") : `Max möjligt: ${r.possible} rätt · ${r.decided}/13 avgjorda`}</div>
    ${(() => { const fc = showForecast(draw) && couponForecast(coupon, draw); return fc ? `<div class="hint">🔮 Slutar det så: ${fc.correct} rätt${fc.payout ? `, ca <b class="pos">${kr(fc.payout)}</b>` : ", ingen vinst"}</div>` : ""; })()}
    <a class="card-link" href="#kupongen">Följ kupongen →</a>
  </div>`;
}

function renderKassa(k) {
  $("kassa").innerHTML = `<div class="card kassa-card">
    <h2>🐷 Kassan</h2>
    <p class="sub">${kr(config.kassa.monthlyDeposit)} in varje månad + alla vinster</p>
    <div class="big-num">${Math.round(k.balance).toLocaleString("sv-SE")}<small> kr</small></div>
    <dl class="kv">
      <dt>Insatt</dt><dd>${kr(k.deposits)}</dd>
      ${k.adj ? `<dt>Justeringar</dt><dd>${kr(k.adj)}</dd>` : ""}
      ${config.kassa.addWinnings ? `<dt>Vunnet</dt><dd>+${kr(k.won)}</dd>` : ""}
      <dt>Nästa insättning</dt><dd>${k.next.toLocaleDateString("sv-SE", { timeZone: TZ, day: "numeric", month: "short" })}</dd>
    </dl>
  </div>`;
}

// ================= KUPONGEN =================
function signsHtml(pick, outcome) {
  return `<div class="signs">${SIGNS.map((s) => {
    const on = pick.includes(s);
    let cls = "sign";
    if (on) cls += " on" + (outcome ? (outcome === s ? " hit" : pick.includes(outcome) ? "" : " miss") : "");
    else if (s === outcome) cls += " res";
    return `<span class="${cls}">${s}</span>`;
  }).join("")}</div>`;
}
function scoreHtml(e) {
  if (!e) return `<div class="score"></div>`;
  if (e.status === "NotStarted" && !e.final) {
    const t = e.start ? new Date(e.start).toLocaleString("sv-SE", { timeZone: TZ, weekday: "short", hour: "2-digit", minute: "2-digit" }) : "";
    return `<div class="score"><small>${esc(t)}</small></div>`;
  }
  const s = e.score ? `${e.score.h}–${e.score.a}` : "–";
  return e.final
    ? `<div class="score">${s}<small>Slut</small></div>`
    : `<div class="score live">${s}<small>${esc(e.statusText || "Pågår")}</small></div>`;
}
const gemHtml = (e, pick) => {
  const v = valueSigns(e).filter((s) => !pick || pick.includes(s));
  return v.length ? `<span class="gem">💎 ${v.join("/")}</span>` : "";
};

// ---------- Gissad utdelning & behöver gå in ----------
// Visas från spelstopp (eller första avspark) tills den officiella utdelningen finns.
function showForecast(draw) {
  if (draw.payouts?.length && draw.events.every((e) => e.final)) return false;
  return new Date(draw.regCloseTime) <= Date.now() || draw.events.some((e) => e.status !== "NotStarted");
}

function forecastHtml(coupon, draw) {
  const fc = couponForecast(coupon, draw);
  if (!fc) return "";
  const allDone = draw.events.every((e) => e.final);
  const total = (k) => (fc.byK[k] ?? 0) * fc.levels[k].amount * (coupon.share ?? 1);
  return `<div class="forecast">
    <div class="fc-head">🔮 ${allDone ? "Gissad utdelning (officiell kommer snart)" : "Slutar det som det står nu"}</div>
    <div class="fc-main">${fc.payout
      ? `<b>${fc.correct} rätt</b> → ca <b class="pos">${kr(fc.payout)}</b>`
      : `<b>${fc.correct} rätt</b> → ingen vinst${fc.correct >= 10 ? " (för låg utdelning)" : ""}`}</div>
    <table class="fc-levels">
      <tr><th></th><th>per rad</th><th>våra rader</th><th>summa</th></tr>
      ${[13, 12, 11, 10].map((k) => `<tr class="${(fc.byK[k] ?? 0) ? "mine" : ""}">
        <td>${k} rätt</td>
        <td>${fc.levels[k].amount ? `~${kr(fc.levels[k].amount)}` : "0 kr"}</td>
        <td>${coupon.reduced ? "–" : num(fc.byK[k] ?? 0)}</td>
        <td>${!coupon.reduced && total(k) ? kr(total(k)) : "–"}</td>
      </tr>`).join("")}
    </table>
    <p class="hint">${fc.assumed ? `${fc.assumed} ${fc.assumed === 1 ? "match har" : "matcher har"} inte startat och räknas som oddsens favorit. ` : ""}Gissat från omsättningen och hur folket har spelat – brukar hamna inom ±30 % för 10–12 rätt${coupon.share ? ", vår andel" : ""}.${coupon.reduced ? " Reducerat system: räknat på bästa raden." : ""}</p>
  </div>`;
}

function needHtml(coupon, draw) {
  const n = needList(coupon, draw);
  if (!n.left) return "";
  const score = (e) => `${e.score.h}–${e.score.a}`;
  const item = (cls, { e, pick }, text) => `<li class="${cls}"><span class="n">${e.n}</span>
    <div><b>${esc(e.home)} – ${esc(e.away)}</b> <span class="sc">${score(e)}</span><small>Du har ${esc(pick)} · ${text}</small></div></li>`;
  const targets = n.targets.length
    ? n.targets.map((t) => `<span class="chip ${t.ok ? "ok" : ""}"><b>${t.k} rätt</b>${t.ok ? " går in nu" : ` ${t.need} av ${n.left} kvar`}</span>`).join("")
    : `<span class="chip dead">Inga vinstchanser kvar 😢</span>`;
  return `<div class="need">
    <div class="fc-head">🎯 Behöver gå in</div>
    <p class="hint">${n.finalHits} rätt och ${n.finalMiss} fel klara · ${n.left} matcher kvar. Så många av dem måste gå in:</p>
    <div class="chips">${targets}</div>
    ${n.turn.length ? `<h3>🔄 Måste vända</h3><ul class="need-list">${n.turn.map((x) => item("turn", x, `${esc(x.need.team)} behöver ${x.need.n} mål`)).join("")}</ul>` : ""}
    ${n.hold.length ? `<h3>😬 På gränsen</h3><ul class="need-list">${n.hold.map((x) => item("hold", x, "går in nu – ett mål kan förstöra")).join("")}</ul>` : ""}
    ${n.safe.length ? `<p class="hint">✅ Går in med marginal: ${n.safe.map((x) => `${x.e.n}. ${esc(x.e.home)}`).join(", ")}</p>` : ""}
    ${n.upcoming.length ? `<p class="hint">⏳ Inte startade: ${n.upcoming.map((x) => `${x.e.n}. ${esc(x.e.home)} (${esc(x.pick)})`).join(", ")}</p>` : ""}
  </div>`;
}

function renderLive(draw) {
  const el = $("live");
  if (!draw) { el.innerHTML = `<div class="card"><h2>Kupongen</h2><div class="empty">Kunde inte hämta omgången från Svenska Spel.</div></div>`; return; }
  const coupon = state.coupons.find((c) => c.drawNumber === draw.drawNumber);
  const mode = store.get("stryket.view") ?? "kompakt"; // Resultat är förvalt
  const showOdds = mode === "odds";
  const toggle = `<div class="toggle">
      <button data-mode="kompakt" class="${showOdds ? "" : "on"}">Resultat</button>
      <button data-mode="odds" class="${showOdds ? "on" : ""}">Oddsen vs Folket</button>
    </div>${showOdds ? legendHtml() : ""}`;

  let head, rows;
  if (!coupon) {
    head = `<h2>${esc(draw.name)}</h2>
      <p class="sub">${esc(genitive(playerFor(draw.regCloseTime)))} tur · ingen kupong inlagd än – <a href="#lagg-in">lägg in den</a> så följer vi den live här.</p>`;
    rows = draw.events.map((e) => `
      <li class="match"><span class="n">${e.n}</span>
        <div class="teams">${esc(e.home)} – ${esc(e.away)}<small>${esc(e.league ?? "")}${showOdds ? "" : gemHtml(e)}</small></div>
        <div class="right">${scoreHtml(e)}</div>
        ${showOdds ? `<div class="extra">${insightHtml(e)}</div>` : ""}
      </li>`).join("");
  } else {
    const r = evaluate(coupon, draw);
    const live = isLive(draw);
    head = `<h2>${av(coupon.player, "sm")} ${esc(genitive(coupon.player))} kupong ${live ? '<span class="badge live">Live</span>' : r.allFinal ? '<span class="badge">Slut</span>' : ""}</h2>
      <p class="sub">${esc(draw.name)} · ${num(coupon.rows)} rader · ${kr(coupon.cost)}${coupon.share ? " · andel" : ""}</p>
      ${r.allFinal && r.payout ? `<div class="banner">🎉 ${r.correct} rätt – vinst ${kr(r.payout)}${coupon.reduced ? " (ungefär)" : ""}!</div>` : ""}
      <div class="stats-row">
        <div class="stat ${r.correct >= 10 ? "good" : ""}"><b>${r.correct}</b><small>rätt${r.allFinal ? "" : " nu"}</small></div>
        <div class="stat"><b>${r.possible}</b><small>max möjligt</small></div>
        <div class="stat"><b>${r.decided}/13</b><small>avgjorda</small></div>
        <div class="stat ${r.payout ? "good" : ""}"><b>${r.allFinal ? kr(r.payout).replace(" kr", "") : "–"}</b><small>vinst kr</small></div>
      </div>
      ${showForecast(draw) ? forecastHtml(coupon, draw) + needHtml(coupon, draw) : ""}
      ${r.rowsByCorrect ? `<p class="hint">Rader med 13/12/11/10 rätt: ${[13, 12, 11, 10].map((k) => r.rowsByCorrect[k] ?? 0).join(" / ")}${draw.payouts?.length ? ` · Utdelning: ${draw.payouts.map((p) => `${p.correct} rätt ${kr(p.amount)}`).join(", ")}` : ""}</p>` : ""}`;
    rows = r.per.map(({ pick, event: e, hit }, i) => `
      <li class="match ${hit === true ? "ok" : hit === false ? "bad" : ""}">
        <span class="n">${i + 1}</span>
        <div class="teams">${esc(e?.home)} – ${esc(e?.away)}<small>${esc(e?.league ?? "")}${showOdds ? "" : gemHtml(e, pick)}</small></div>
        <div class="right">${scoreHtml(e)}${signsHtml(pick, e?.outcome)}</div>
        ${showOdds ? `<div class="extra">${insightHtml(e)}</div>` : ""}
      </li>`).join("");
  }
  el.innerHTML = `<div class="card">${head}${toggle}<ul class="matches">${rows}</ul></div>`;
  el.querySelectorAll(".toggle button").forEach((b) => b.addEventListener("click", () => {
    store.set("stryket.view", b.dataset.mode);
    renderLive(draw);
  }));
}

// ================= LÄGG IN =================
function repoSlug() {
  const m = location.hostname.match(/^([^.]+)\.github\.io$/);
  const seg = location.pathname.split("/").filter(Boolean)[0];
  return m && seg ? `${m[1]}/${seg}` : config.repo;
}

// Omgångar man kan lägga in kupong för: den öppna + de senaste stängda (i efterhand).
function submittableDraws() {
  return Object.values(state.draws)
    .filter((d) => d.drawNumber === state.openDrawNumber || new Date(d.regCloseTime) <= Date.now())
    .sort((a, b) => b.drawNumber - a.drawNumber)
    .slice(0, 5);
}

function renderSubmit(chosen) {
  const choices = submittableDraws();
  const el = $("submit");
  if (!choices.length) { el.innerHTML = `<div class="card"><h2>Lägg in kupong</h2><div class="empty">Hittade ingen omgång just nu.</div></div>`; return; }
  // Förval: den öppna omgången, annars den senaste stängda (lägg in i efterhand).
  const draw = state.draws[chosen] ?? state.draws[state.openDrawNumber] ?? choices[0];
  const shortName = (d) => d.name.replace("Stryktipset ", "").replace(/^v\. \d{4}-/, "v. ");
  const existing = state.coupons.find((c) => c.drawNumber === draw.drawNumber);
  const picks = existing ? [...existing.picks] : Array(13).fill("");
  let who = existing?.player ?? playerFor(draw.regCloseTime);
  const base = `https://github.com/${repoSlug()}/issues/new?template=kupong.yml`;

  el.innerHTML = `<div class="card">
    <h2>Lägg in kupong</h2>
    <div class="step first"><span>1</span>Vilken omgång?</div>
    <div class="draw-pick">${choices.map((d) => {
      const has = state.coupons.find((c) => c.drawNumber === d.drawNumber);
      const sub = d.drawNumber === state.openDrawNumber ? "Öppen" : has ? `✓ ${esc(has.player)}` : `${esc(playerFor(d.regCloseTime))} · saknas`;
      return `<button type="button" data-draw="${d.drawNumber}" class="${d === draw ? "on" : ""} ${has ? "" : "missing"}"><b>${esc(shortName(d))}</b><small>${sub}</small></button>`;
    }).join("")}</div>
    <p class="sub">${esc(draw.name)}${draw.drawNumber !== state.openDrawNumber ? " · spelstopp har varit, läggs in i efterhand" : ""}${existing ? ` · ${esc(genitive(existing.player))} kupong finns redan – skickar du en ny ersätts den` : ""}</p>

    <div class="step"><span>2</span>Vem har spelat?</div>
    <div class="who-pick">${config.players.map((p) => `<button type="button" data-who="${esc(p)}" class="${p === who ? "on" : ""}">${av(p)}${esc(p)}</button>`).join("")}</div>

    <div class="step"><span>3</span>Ladda upp screenshot</div>
    <label class="drop" for="shotFile">
      <span class="ico">📸</span>
      <b>Välj screenshot av kupongen</b>
      <span class="hint">Från Svenska Spel-appen. Läses av direkt i telefonen – får inte allt plats, välj flera bilder.</span>
    </label>
    <input type="file" id="shotFile" accept="image/*" multiple hidden />
    <p class="ocr-status" id="ocrStatus"></p>

    <div class="step"><span>4</span>Kolla tecknen och skicka</div>
    ${legendHtml()}
    <ul class="matches picker">${draw.events.map((e, i) => {
      const o = oddsPct(e), f = e.folket, v = valueSigns(e);
      return `<li class="match"><span class="n">${e.n}</span>
        <div class="teams">${esc(e.home)} – ${esc(e.away)}<small>${esc(e.league ?? "")}</small></div>
        <div class="signs">${SIGNS.map((s) => `
          <div class="pick ${picks[i].includes(s) ? "on" : ""} ${v.includes(s) ? "value" : ""}" data-i="${i}" data-s="${s}" role="button" tabindex="0" aria-label="Match ${e.n} tecken ${s}">
            <span class="sign">${s}</span>
            ${o ? `<small class="o">${o[s]}%</small>` : ""}${f ? `<small class="f">${f[s]}%</small>` : ""}
          </div>`).join("")}</div>
      </li>`;
    }).join("")}</ul>
    <p class="hint">Under varje tecken: <b style="color:var(--odds)">Oddsen</b> och <b style="color:var(--folk)">Folket</b> i procent. Lila ram = 💎 spelvärde.</p>
    <div class="send-bar">
      <span class="info" id="rowInfo"></span>
      <a class="btn big" id="sendBtn" target="_blank" rel="noopener">✅ Skicka kupongen</a>
    </div>
    <p class="hint" id="sendStatus"></p>
  </div>`;

  let sending = false, sent = false;
  const update = () => {
    if (sent) return;
    const filled = picks.every((p) => p);
    const rows = picks.reduce((a, p) => a * Math.max(1, p.length), 1);
    $("rowInfo").textContent = filled ? `${rows} rader · ${kr(rows)}` : `${picks.filter(Boolean).length}/13 klara`;
    const title = encodeURIComponent(`Kupong ${draw.name.replace("Stryktipset ", "")} – ${who}`);
    const send = $("sendBtn");
    send.href = `${base}&title=${title}&spelare=${encodeURIComponent(who)}&omgang=${draw.drawNumber}&rader=${encodeURIComponent(picks.map((p, i) => `${i + 1}. ${p}`).join("\n"))}`;
    send.setAttribute("aria-disabled", String(!filled));
  };
  const paint = () => el.querySelectorAll(".pick").forEach((b) => b.classList.toggle("on", picks[b.dataset.i].includes(b.dataset.s)));

  el.querySelectorAll(".draw-pick button").forEach((b) => b.addEventListener("click", () => {
    if (Number(b.dataset.draw) !== draw.drawNumber) renderSubmit(Number(b.dataset.draw));
  }));
  el.querySelectorAll(".who-pick button").forEach((b) => b.addEventListener("click", () => {
    who = b.dataset.who;
    el.querySelectorAll(".who-pick button").forEach((x) => x.classList.toggle("on", x === b));
    update();
  }));
  el.querySelectorAll(".pick").forEach((b) => {
    const toggle = () => {
      const i = Number(b.dataset.i), s = b.dataset.s;
      const set = new Set(picks[i].split("").filter(Boolean));
      set.has(s) ? set.delete(s) : set.add(s);
      picks[i] = SIGNS.filter((x) => set.has(x)).join("");
      b.classList.toggle("on", set.has(s));
      b.closest(".match").classList.remove("bad");
      update();
    };
    b.addEventListener("click", toggle);
    b.addEventListener("keydown", (ev) => { if (ev.key === " " || ev.key === "Enter") { ev.preventDefault(); toggle(); } });
  });

  $("shotFile").addEventListener("change", async (ev) => {
    const files = [...ev.target.files];
    if (!files.length) return;
    const status = $("ocrStatus");
    status.textContent = "⏳ Laddar bildläsaren…";
    try {
      const res = await readCoupon(files, draw, (t) => (status.textContent = `⏳ ${t}`));
      res.picks.forEach((p, i) => { if (p) picks[i] = p; });
      paint();
      el.querySelectorAll(".picker .match").forEach((m, i) => m.classList.toggle("bad", !picks[i] || res.unsure.includes(i + 1)));
      status.textContent = res.found === 13
        ? (res.unsure.length ? `⚠️ Läste alla 13 – dubbelkolla de rödmarkerade.` : "✅ Läste alla 13 matcher. Kolla att det stämmer och skicka!")
        : `⚠️ Läste ${res.found}/13 – fyll i de rödmarkerade själv${files.length === 1 ? " eller välj en bild till" : ""}.`;
      update();
      el.querySelector(".picker").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      console.error(err);
      status.textContent = `❌ Kunde inte läsa bilden: ${err.message} Tryck i tecknen själv istället.`;
    }
    ev.target.value = "";
  });

  // Skicka direkt från sidan med gängets kod (inget GitHub-konto behövs)
  $("sendBtn").addEventListener("click", async (ev) => {
    if (!config.submit) return; // ingen nyckel uppsatt: länken till GitHub används
    ev.preventDefault();
    if (sending || sent || $("sendBtn").getAttribute("aria-disabled") === "true") return;
    const status = $("sendStatus"), btn = $("sendBtn");
    const code = savedCode() || prompt("Gängets kod:");
    if (!code) return;
    sending = true;
    btn.setAttribute("aria-disabled", "true");
    status.textContent = "Skickar…";
    try {
      let token;
      try { token = await decryptToken(config.submit, code); }
      catch { throw new Error("Kunde inte låsa upp sändningen – admin behöver köra setup-sidan med samma kod som för sidan."); }
      const body = [
        "### Spelare", "", who, "",
        "### Omgång (valfritt)", "", String(draw.drawNumber), "",
        "### Rader", "", picks.map((p, i) => `${i + 1}. ${p}`).join("\n"), "",
        "### Screenshot", "", "_No response_", "",
        "_Skickad från sidan._",
      ].join("\n");
      const res = await fetch(`https://api.github.com/repos/${repoSlug()}/issues`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json" },
        body: JSON.stringify({ title: `Kupong ${draw.name.replace("Stryktipset ", "")} – ${who}`, body, labels: ["kupong"] }),
      });
      if (res.status === 401) throw new Error("Nyckeln har gått ut – säg till admin att göra en ny på setup-sidan.");
      if (res.status === 403) throw new Error("Nyckeln får inte skapa ärenden – admin behöver ge den rättigheten Issues: Read and write på GitHub.");
      if (!res.ok) throw new Error(`GitHub svarade ${res.status}: ${(await res.json().catch(() => ({}))).message ?? "okänt fel"}`);
      saveCode(code);
      sent = true; // skicka inte samma kupong två gånger
      status.innerHTML = draw.drawNumber === pickCurrentDraw()?.drawNumber
        ? `🎉 Skickad! Kupongen dyker upp under <a href="#kupongen">Kupongen</a> om ett par minuter.`
        : `🎉 Skickad! Kupongen dyker upp under <a href="#statistik">Statistik</a> om ett par minuter.`;
    } catch (err) {
      status.textContent = `❌ ${err.message}`;
    } finally {
      sending = false;
      update();
      if (sent) { btn.setAttribute("aria-disabled", "true"); btn.textContent = "✅ Skickad"; }
    }
  });
  update();
}

// ================= STATISTIK =================
function renderStats(evals) {
  const done = evals.filter((e) => e.r.allFinal).sort((a, b) => a.coupon.drawNumber - b.coupon.drawNumber);
  const fmt = (v) => (v == null ? "–" : v.toLocaleString("sv-SE", { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
  const signed = (v) => (v == null ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : "±"}${fmt(Math.abs(v))}`);
  const rows = config.players.map((p) => {
    const mine = done.filter((e) => e.coupon.player === p);
    const n = mine.length, sum = (f) => mine.reduce((s, e) => s + f(e), 0);
    const withExp = mine.filter((e) => e.exp != null);
    return {
      p, n,
      avg: n ? sum((e) => e.r.correct) / n : null,
      best: n ? Math.max(...mine.map((e) => e.r.correct)) : null,
      spent: sum((e) => e.coupon.cost), won: sum((e) => e.r.payout),
      wins: mine.filter((e) => e.r.payout > 0).length,
      // Rätt över/under vad oddsen förväntade sig – tar hänsyn till hur mycket man garderat
      vsOdds: withExp.length ? withExp.reduce((s, e) => s + e.r.correct - e.exp, 0) / withExp.length : null,
      spark: mine.slice(-12).map((e) => e.r.correct),
    };
  }).sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1) || (b.vsOdds ?? -99) - (a.vsOdds ?? -99));
  // Delad placering vid lika snitt
  rows.forEach((r, i) => { r.place = i && r.avg === rows[i - 1].avg ? rows[i - 1].place : i; });
  const medals = ["🥇", "🥈", "🥉"];

  const tot = { spent: done.reduce((s, e) => s + e.coupon.cost, 0), won: done.reduce((s, e) => s + e.r.payout, 0) };
  const best = done.reduce((b, e) => (!b || e.r.correct > b.r.correct ? e : b), null);
  const biggest = done.reduce((b, e) => (e.r.payout > (b?.r.payout ?? 0) ? e : b), null);
  const net = tot.won - tot.spent;
  const short = (e) => esc((e.draw?.name ?? e.coupon.drawName ?? "").replace("Stryktipset ", "").replace(/^v\. \d{4}-/, "v. "));

  $("stats").innerHTML = `<div class="card">
    <h2>Gänget totalt</h2>
    <p class="sub">${done.length} avgjorda omgångar</p>
    <div class="stats-row">
      <div class="stat"><b>${kr(tot.spent).replace(" kr", "")}</b><small>insats kr</small></div>
      <div class="stat ${tot.won ? "good" : ""}"><b>${kr(tot.won).replace(" kr", "")}</b><small>vinst kr</small></div>
      <div class="stat"><b class="${net > 0 ? "pos" : net < 0 ? "neg" : ""}">${net > 0 ? "+" : ""}${kr(net).replace(" kr", "")}</b><small>netto kr</small></div>
      <div class="stat"><b>${best ? best.r.correct : "–"}</b><small>bästa rätt</small></div>
    </div>
    ${best ? `<p class="hint">Bästa omgång: ${av(best.coupon.player, "sm")} ${esc(best.coupon.player)} ${best.r.correct} rätt (${short(best)})${biggest ? ` · Största vinst: ${esc(biggest.coupon.player)} ${kr(biggest.r.payout)} (${short(biggest)})` : ""}</p>` : ""}
  </div>
  <div class="card">
    <h2>Topplistan</h2>
    <p class="sub">Snitt antal rätt per omgång</p>
    ${done.length ? "" : `<div class="empty" style="margin-bottom:12px"><span class="ico">🏆</span>Topplistan fylls på när första kupongen är avgjord.</div>`}
    <div class="board">${rows.map((r) => {
      const net = r.won - r.spent;
      return `<div class="player ${r.n && r.place === 0 ? "first" : ""}">
        ${av(r.p)}
        <div>
          <div class="name">${esc(r.p)} ${r.n && r.place < 3 ? medals[r.place] : ""}</div>
          <div class="facts">${r.n} omg · bästa ${r.best ?? "–"} · mot oddsen <span class="${r.vsOdds > 0 ? "pos" : r.vsOdds < 0 ? "neg" : ""}">${signed(r.vsOdds)}</span>${r.wins ? ` · ${r.wins} vinst${r.wins === 1 ? "" : "er"}` : ""} · netto <span class="${net > 0 ? "pos" : net < 0 ? "neg" : ""}">${net > 0 ? "+" : ""}${kr(net)}</span></div>
          ${r.spark.length ? `<div class="spark" style="--c:${esc(avatarOf(r.p).color)}">${r.spark.map((c) => `<i title="${c} rätt" style="height:${(c / 13) * 100}%"></i>`).join("")}</div>` : ""}
        </div>
        <div class="score-big"><b>${fmt(r.avg)}</b><small>snitt rätt</small></div>
      </div>`;
    }).join("")}</div>
    <p class="hint"><b>Mot oddsen</b>: hur många fler (eller färre) rätt än oddsen förväntade sig för kupongens tecken, i snitt. Den som garderar mycket förväntas få fler rätt, så det här jämför lapparna mer rättvist än bara snittet.</p>
  </div>`;
}

function renderHistory(evals) {
  const list = [...evals].sort((a, b) => b.coupon.drawNumber - a.coupon.drawNumber);
  $("history").innerHTML = `<div class="card">
    <h2>Historik</h2>
    <p class="sub">Alla inlagda kuponger</p>
    ${list.length ? `<ul class="hist">${list.map(({ coupon: c, r, draw, exp }) => `
      <li>${av(c.player, "sm")}
        <div><b>${esc((draw?.name ?? c.drawName ?? "").replace("Stryktipset ", ""))}</b><div class="hint">${esc(c.player)} · ${num(c.rows)} rader · ${kr(c.cost)}${c.share ? " (andel)" : ""}${exp != null ? ` · oddsen väntade ${exp.toLocaleString("sv-SE", { maximumFractionDigits: 1 })} rätt` : ""}</div></div>
        <div class="r">${r.correct}<small class="${r.payout > 0 ? "pos" : ""}">${r.allFinal ? (r.payout ? `+${kr(r.payout)}` : "rätt") : "live"}</small></div>
      </li>`).join("")}</ul>` : `<div class="empty"><span class="ico">📜</span>Inga kuponger inlagda än.</div>`}
  </div>`;
}

// ================= Navigering =================
// En lång startsida (#hem, med ankare #kupongen / #lagg-in) + en egen statistiksida (#statistik).
function route() {
  const hash = location.hash.slice(1);
  const tab = hash === "statistik" ? "statistik" : "hem";
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.dataset.view === tab));
  document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("active", a.dataset.tab === tab));
  const target = tab === "hem" && hash && hash !== "hem" ? document.getElementById(hash) : null;
  if (target) requestAnimationFrame(() => target.scrollIntoView({ behavior: "smooth", block: "start" }));
  else window.scrollTo({ top: 0 });
}
window.addEventListener("hashchange", route);
// Klick på samma ankare igen (t.ex. "Lägg in kupongen" två gånger) ska också scrolla
document.addEventListener("click", (ev) => {
  const a = ev.target.closest('a[href^="#"]');
  if (a && a.getAttribute("href") === location.hash) route();
});

function render() {
  const evals = state.coupons.map((coupon) => {
    const draw = state.draws[coupon.drawNumber];
    return { coupon, draw, r: evaluate(coupon, draw), exp: expectedCorrect(coupon, draw) };
  });
  const current = pickCurrentDraw();
  renderHero(current);
  renderSnapshot(current);
  renderKassa(kassa(evals));
  renderLive(current);
  if (!render.submitted) { renderSubmit(); render.submitted = true; } // rör inte formuläret vid uppdatering
  renderStats(evals);
  renderHistory(evals);
  $("liveDot").hidden = !isLive(current);
  const age = Math.round((Date.now() - new Date(state.generatedAt)) / 6e4);
  $("updated").textContent = `Data från Svenska Spel · uppdaterad ${age < 1 ? "nyss" : age < 90 ? `för ${age} min sedan` : new Date(state.generatedAt).toLocaleString("sv-SE", { timeZone: TZ })}`;
  return current;
}

async function load() {
  let current = null;
  try {
    const bust = `?t=${Date.now()}`;
    const get = (u) => fetch(u + bust).then((r) => { if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`); return r.json(); });
    [config, state] = await Promise.all([get("config.json"), get("data/state.json")]);
    current = render();
  } catch (err) {
    // T.ex. dålig täckning eller mitt i en publicering – försök igen snart i stället för att sluta uppdatera
    console.error(err);
    if (!state) $("updated").textContent = "Kunde inte ladda data – försöker igen…";
  }
  clearTimeout(load.t);
  load.t = setTimeout(load, !current ? 30e3 : isLive(current) ? 60e3 : 5 * 60e3);
}
// Tillbaka till fliken (telefonen låst en stund): hämta direkt i stället för att vänta på nästa tick
document.addEventListener("visibilitychange", () => { if (!document.hidden && state) load(); });

// ---------- Låsskärm ----------
async function unlock() {
  const cfg = await fetch(`config.json?t=${Date.now()}`).then((r) => r.json());
  const open = () => document.body.classList.remove("locked");
  if (!cfg.access) return open();
  const saved = savedCode();
  if (saved && (await checkAccess(cfg.access, saved))) return open();
  $("lockCode").focus();
  await new Promise((resolve) => {
    $("lockForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const code = $("lockCode").value;
      $("lockMsg").textContent = "Kollar…";
      if (await checkAccess(cfg.access, code)) {
        saveCode(code.trim().toLowerCase());
        open();
        resolve();
      } else {
        $("lockMsg").textContent = "Fel kod 🙅";
        $("lockForm").classList.remove("shake"); void $("lockForm").offsetWidth; $("lockForm").classList.add("shake");
      }
    });
  });
}

route();
unlock().then(load).catch((err) => {
  console.error(err);
  $("updated").textContent = "Kunde inte ladda data";
});
