import { readCoupon } from "./ocr.js";
import { decryptToken, checkAccess, savedCode, saveCode } from "./groupkey.js";

// Stryket – klientlogik. Läser config.json + data/state.json (byggs av GitHub Actions).
const $ = (id) => document.getElementById(id);
const kr = (n) => `${Math.round(n).toLocaleString("sv-SE")} kr`;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const SIGNS = ["1", "X", "2"];

let config, state;

// ---------- Rotation ----------
function rotationIndex(dateIso) {
  const anchor = new Date(config.rotationAnchor.date + "T12:00:00Z");
  const weeks = Math.round((new Date(dateIso) - anchor) / (7 * 864e5));
  const i0 = config.players.indexOf(config.rotationAnchor.player);
  const n = config.players.length;
  return (((i0 + weeks) % n) + n) % n;
}
const playerFor = (dateIso) => config.players[rotationIndex(dateIso)];

// Nästa lördag (eller idag om lördag) – används om API:t inte har någon öppen omgång.
function nextSaturday() {
  const d = new Date();
  d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7));
  d.setHours(15, 59, 0, 0);
  return d.toISOString();
}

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
  // Antal rader med k rätt (gäller fullständiga system), när alla matcher är avgjorda.
  let rowsByCorrect = null, payout = 0, best = correct;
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
    if (coupon.reduced) {
      payout = best >= 10 ? amount(best) : 0; // reducerat system: minst bästa raden (uppskattning)
    } else {
      for (let k = 10; k <= 13; k++) payout += (dp[k] ?? 0) * amount(k);
    }
    if (typeof coupon.payoutOverride === "number") payout = coupon.payoutOverride;
  }
  return { per, correct, decided, live, possible, allFinal, rowsByCorrect, payout, best };
}

// ---------- Kassa ----------
function monthsBetween(startYm, date) {
  const [y, m] = startYm.split("-").map(Number);
  return (date.getFullYear() - y) * 12 + (date.getMonth() + 1 - m);
}
function kassa(evals) {
  const k = config.kassa;
  const now = new Date();
  let months = monthsBetween(k.startMonth, now);
  if (now.getDate() < k.depositDay) months -= 1;
  months = Math.max(0, months);
  const deposits = k.startAmount + months * k.monthlyDeposit;
  const adj = (k.adjustments ?? []).reduce((s, a) => s + Number(a.amount || 0), 0);
  const spent = evals.reduce((s, e) => s + (e.coupon.cost ?? 0), 0);
  const won = evals.reduce((s, e) => s + (e.r.allFinal ? e.r.payout : 0), 0);
  const balance = deposits + adj + (k.addWinnings ? won : 0); // insatser betalas privat, vinster går in i kassan
  const next = new Date(now.getFullYear(), now.getMonth() + (now.getDate() >= k.depositDay ? 1 : 0), k.depositDay);
  return { deposits, adj, spent, won, balance, next };
}

// ---------- Render ----------
function renderTurn(currentDraw) {
  const close = state.draws[state.openDrawNumber]?.regCloseTime ?? nextSaturday();
  const idx = rotationIndex(close);
  const n = config.players.length;
  const queue = [1, 2, 3].map((i) => config.players[(idx + i) % n]);
  const closeDate = new Date(close);
  const open = state.draws[state.openDrawNumber];
  $("turn").innerHTML = `
    <div class="eyebrow">Veckans spelare</div>
    <div class="name">${esc(config.players[idx])}</div>
    <div class="meta">${esc(open?.name ?? "Stryktipset")} · stänger ${closeDate.toLocaleString("sv-SE", { timeZone: "Europe/Stockholm",  weekday: "long", hour: "2-digit", minute: "2-digit" })}</div>
    <div class="countdown" id="countdown"></div>
    <div class="queue">${queue.map((p, i) => `<span>${i === 0 ? "Nästa" : `Om ${i + 1} v`}: <b>${esc(p)}</b></span>`).join("")}</div>`;
  const tick = () => {
    const ms = closeDate - Date.now();
    const el = $("countdown");
    if (!el) return;
    if (ms <= 0) { el.textContent = "Spelstopp passerat"; return; }
    const d = Math.floor(ms / 864e5), h = Math.floor(ms / 36e5) % 24, m = Math.floor(ms / 6e4) % 60;
    el.textContent = `⏱ ${d ? d + " d " : ""}${h} h ${m} min kvar till spelstopp`;
  };
  tick();
  clearInterval(renderTurn.t);
  renderTurn.t = setInterval(tick, 30e3);
}

function renderKassa(k) {
  $("kassa").innerHTML = `
    <div class="eyebrow">Kassan</div>
    <div class="big num">${kr(k.balance)}</div>
    <dl class="kv">
      <dt>Insatt (${kr(config.kassa.monthlyDeposit)}/mån)</dt><dd>${kr(k.deposits)}</dd>
      ${k.adj ? `<dt>Justeringar</dt><dd>${kr(k.adj)}</dd>` : ""}
      ${config.kassa.addWinnings ? `<dt>Vinster</dt><dd>+${kr(k.won)}</dd>` : ""}
      <dt>Nästa insättning</dt><dd>${k.next.toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm",  day: "numeric", month: "short" })}</dd>
    </dl>`;
}

function signsHtml(pick, outcome) {
  return `<div class="signs">${SIGNS.map((s) => {
    const on = pick.includes(s);
    const cls = ["sign", on ? "on" : "", on && outcome ? (s === outcome ? "hit" : "miss") : "", !on && s === outcome ? "res" : ""];
    if (on && outcome && s !== outcome && pick.includes(outcome)) cls[2] = ""; // garderat: visa bara träffen
    return `<span class="${cls.join(" ")}">${s}</span>`;
  }).join("")}</div>`;
}

function scoreHtml(e) {
  if (!e) return `<div class="score"></div>`;
  if (e.status === "NotStarted" && !e.final) {
    const t = e.start ? new Date(e.start).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm",  weekday: "short", hour: "2-digit", minute: "2-digit" }) : "";
    return `<div class="score"><small>${esc(t)}</small></div>`;
  }
  const s = e.score ? `${e.score.h}–${e.score.a}` : "–";
  const live = !e.final;
  return `<div class="score ${live ? "live" : ""}">${s}<small>${esc(live ? e.statusText || "Pågår" : "Slut")}</small></div>`;
}

function pickCurrentDraw() {
  const open = state.openDrawNumber;
  const prev = state.draws[open - 1];
  if (prev && !prev.finished && Date.now() - new Date(prev.regCloseTime) < 36 * 36e5) return prev;
  if (prev && Date.now() - new Date(prev.regCloseTime) < 20 * 36e5) return prev; // visa resultatet lördag kväll
  return state.draws[open] ?? prev ?? null;
}

function renderLive(draw) {
  const el = $("live");
  if (!draw) { el.innerHTML = `<h2>Omgången</h2><div class="empty">Kunde inte hämta omgången från Svenska Spel.</div>`; return; }
  const coupon = state.coupons.find((c) => c.drawNumber === draw.drawNumber);
  const player = coupon?.player ?? playerFor(draw.regCloseTime);
  if (!coupon) {
    el.innerHTML = `<h2>${esc(draw.name)} <small>${esc(player)}s tur</small></h2>
      <div class="empty" style="margin-bottom:12px">Ingen kupong inlagd ännu. Lägg in den nedan så följer vi den live här.</div>
      <ul class="matches">${draw.events.map((e) => `
        <li class="match"><span class="n">${e.n}</span>
          <div class="teams">${esc(e.home)} – ${esc(e.away)}<small>${esc(e.league ?? "")}${e.folket ? ` · Folket ${e.folket["1"]}/${e.folket.X}/${e.folket["2"]}` : ""}</small></div>
          ${scoreHtml(e)}<span></span></li>`).join("")}</ul>`;
    return;
  }
  const r = evaluate(coupon, draw);
  const status = r.allFinal ? "Slutresultat" : r.decided || r.live ? "Live" : "Inte startad";
  el.innerHTML = `
    <h2>${esc(draw.name)} <small>${esc(player)}s kupong · ${status}</small></h2>
    <div class="summary">
      <div class="pill ${r.correct >= 10 ? "good" : ""}"><div class="v">${r.correct}</div><div class="l">rätt ${r.allFinal ? "" : "just nu"}</div></div>
      <div class="pill"><div class="v">${r.possible}</div><div class="l">max möjligt</div></div>
      <div class="pill"><div class="v">${r.decided}/13</div><div class="l">avgjorda</div></div>
      <div class="pill"><div class="v">${coupon.rows}</div><div class="l">rader · ${kr(coupon.cost)}</div></div>
      ${r.allFinal ? `<div class="pill ${r.payout ? "good" : ""}"><div class="v">${kr(r.payout)}</div><div class="l">vinst${coupon.reduced ? " (≈)" : ""}</div></div>` : ""}
    </div>
    ${r.rowsByCorrect ? `<p class="hint">Rader: ${[13, 12, 11, 10].map((k) => `${k} rätt × ${r.rowsByCorrect[k] ?? 0}`).join(" · ")}${draw.payouts?.length ? ` — utdelning ${draw.payouts.map((p) => `${p.correct}: ${kr(p.amount)}`).join(", ")}` : ""}</p>` : ""}
    <ul class="matches">${r.per.map(({ pick, event: e, hit }, i) => `
      <li class="match ${hit === true ? "ok" : hit === false ? "bad" : ""}">
        <span class="n">${i + 1}</span>
        <div class="teams">${esc(e?.home)} – ${esc(e?.away)}<small>${esc(e?.league ?? "")}</small></div>
        ${scoreHtml(e)}
        ${signsHtml(pick, e?.outcome)}
      </li>`).join("")}</ul>
    ${coupon.screenshot ? `<p class="hint"><a href="${esc(coupon.screenshot)}" target="_blank" rel="noopener">Visa screenshot</a></p>` : ""}`;
}

function repoSlug() {
  const m = location.hostname.match(/^([^.]+)\.github\.io$/);
  const seg = location.pathname.split("/").filter(Boolean)[0];
  return m && seg ? `${m[1]}/${seg}` : config.repo;
}

function renderSubmit() {
  const draw = state.draws[state.openDrawNumber];
  const el = $("submit");
  if (!draw) { el.innerHTML = `<h2>Lägg in kupong</h2><div class="empty">Ingen öppen omgång just nu.</div>`; return; }
  const existing = state.coupons.find((c) => c.drawNumber === draw.drawNumber);
  const picks = existing ? [...existing.picks] : Array(13).fill("");
  const defaultPlayer = existing?.player ?? playerFor(draw.regCloseTime);
  const base = `https://github.com/${repoSlug()}/issues/new?template=kupong.yml`;

  el.innerHTML = `
    <h2>Lägg in kupong <small>${esc(draw.name)}</small></h2>
    <p class="muted" style="margin-top:-4px">Ta en <b>screenshot</b> av kupongen i Svenska Spel-appen och läs in den här – tecknen fylls i automatiskt (bilden läses i din telefon, inget skickas iväg). Kontrollera och tryck <b>Skicka</b>. Du kan också trycka i tecknen själv.</p>
    <div class="form-row">
      <label for="who">Spelare</label>
      <select id="who">${config.players.map((p) => `<option ${p === defaultPlayer ? "selected" : ""}>${esc(p)}</option>`).join("")}</select>
    </div>
    <div class="actions" style="margin:0 0 6px">
      <label class="btn" for="shotFile">📸 Läs in screenshot</label>
      <input type="file" id="shotFile" accept="image/*" multiple hidden />
    </div>
    <p class="hint" id="ocrStatus" style="margin:0 0 14px">Får inte hela kupongen plats? Välj flera bilder samtidigt.</p>
    <ul class="matches picker">${draw.events.map((e, i) => `
      <li class="match"><span class="n">${e.n}</span>
        <div class="teams">${esc(e.home)} – ${esc(e.away)}<small>${e.odds ? `Odds ${e.odds["1"]} / ${e.odds.X} / ${e.odds["2"]}` : ""}</small></div>
        <div class="signs">${SIGNS.map((s) => `<span class="sign ${picks[i].includes(s) ? "on" : ""}" data-i="${i}" data-s="${s}" role="button" tabindex="0" aria-label="Match ${e.n} tecken ${s}">${s}</span>`).join("")}</div>
      </li>`).join("")}</ul>
    <div class="actions">
      <a class="btn" id="sendBtn" target="_blank" rel="noopener">✅ Skicka kupongen</a>
      <span class="hint" id="rowInfo"></span>
    </div>
    <p class="hint" id="sendStatus">${config.submit
      ? "Kupongen syns här inom ett par minuter."
      : "Knappen öppnar ett färdigifyllt ärende på GitHub – tryck <b>Submit</b> där."}${existing ? " En kupong finns redan för omgången – skickar du en ny ersätts den." : ""}</p>`;

  const update = () => {
    const who = $("who").value;
    const filled = picks.every((p) => p);
    const rows = picks.reduce((a, p) => a * Math.max(1, p.length), 1);
    $("rowInfo").textContent = filled ? `${rows} rader · ${kr(rows)}` : `${picks.filter(Boolean).length}/13 matcher ifyllda`;
    const title = encodeURIComponent(`Kupong ${draw.name.replace("Stryktipset ", "")} – ${who}`);
    const common = `${base}&title=${title}&spelare=${encodeURIComponent(who)}&omgang=${draw.drawNumber}`;
    const send = $("sendBtn");
    send.href = `${common}&rader=${encodeURIComponent(picks.map((p, i) => `${i + 1}. ${p}`).join("\n"))}`;
    send.setAttribute("aria-disabled", String(!filled));
  };

  // Skicka direkt från sidan med gruppkoden (inget GitHub-konto behövs)
  $("sendBtn").addEventListener("click", async (ev) => {
    if (!config.submit) return; // ingen gruppkod uppsatt: länken till GitHub används
    ev.preventDefault();
    const status = $("sendStatus"), btn = $("sendBtn");
    let code = savedCode() || prompt("Gängets kod:");
    if (!code) return;
    btn.setAttribute("aria-disabled", "true");
    status.textContent = "Skickar…";
    try {
      let token;
      try { token = await decryptToken(config.submit, code); }
      catch { throw new Error("Kunde inte låsa upp sändningen – admin behöver köra setup-sidan med samma kod som för sidan."); }
      const who = $("who").value;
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
      if (!res.ok) throw new Error(`GitHub svarade ${res.status}.`);
      const issue = await res.json();
      saveCode(code);
      status.innerHTML = `✅ Skickad! Kupongen syns här om ett par minuter. (<a href="${issue.html_url}" target="_blank" rel="noopener">detaljer</a>)`;
    } catch (err) {
      status.textContent = `❌ ${err.message}`;
    } finally {
      btn.setAttribute("aria-disabled", "false");
    }
  });
  el.querySelectorAll(".picker .sign").forEach((b) => {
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
  $("who").addEventListener("change", update);
  $("shotFile").addEventListener("change", async (ev) => {
    const files = [...ev.target.files];
    if (!files.length) return;
    const status = $("ocrStatus");
    status.textContent = "Laddar OCR-motorn…";
    try {
      const res = await readCoupon(files, draw, (t) => (status.textContent = t));
      res.picks.forEach((p, i) => { if (p) picks[i] = p; });
      el.querySelectorAll(".picker .sign").forEach((b) => b.classList.toggle("on", picks[b.dataset.i].includes(b.dataset.s)));
      el.querySelectorAll(".picker .match").forEach((m, i) => m.classList.toggle("bad", !res.picks[i] || res.unsure.includes(i + 1)));
      status.textContent = res.found === 13
        ? `Läste alla 13 matcher.${res.unsure.length ? ` Dubbelkolla match ${res.unsure.join(", ")} (rödmarkerade).` : " Kontrollera och skicka!"}`
        : `Läste ${res.found}/13 matcher – fyll i de rödmarkerade själv${files.length === 1 ? " eller välj en bild till" : ""}.`;
      update();
    } catch (err) {
      console.error(err);
      status.textContent = `Kunde inte läsa bilden: ${err.message} Fyll i tecknen själv istället.`;
    }
    ev.target.value = "";
  });
  update();
}

function renderStats(evals) {
  const done = evals.filter((e) => e.r.allFinal);
  const rows = config.players.map((p) => {
    const mine = done.filter((e) => e.coupon.player === p);
    const n = mine.length;
    const sum = (f) => mine.reduce((s, e) => s + f(e), 0);
    const picksTotal = n * 13;
    return {
      p, n,
      avg: n ? sum((e) => e.r.correct) / n : null,
      best: n ? Math.max(...mine.map((e) => e.r.correct)) : null,
      spent: sum((e) => e.coupon.cost),
      won: sum((e) => e.r.payout),
      wins: mine.filter((e) => e.r.payout > 0).length,
      hitRate: picksTotal ? sum((e) => e.r.correct) / picksTotal : null,
      spark: mine.slice(-12).map((e) => e.r.correct),
    };
  });
  const leader = rows.filter((r) => r.n).sort((a, b) => b.avg - a.avg)[0]?.p;
  const fmt = (v, d = 1) => (v == null ? "–" : v.toLocaleString("sv-SE", { timeZone: "Europe/Stockholm",  maximumFractionDigits: d, minimumFractionDigits: d }));
  $("stats").innerHTML = `
    <h2>Statistik <small>${done.length} avgjorda omgångar</small></h2>
    ${done.length ? "" : `<div class="empty" style="margin-bottom:12px">Statistiken fylls på när första kupongen är avgjord.</div>`}
    <div class="table-wrap"><table>
      <thead><tr><th>Spelare</th><th>Omg.</th><th>Snitt rätt</th><th>Bästa</th><th>Träff %</th><th>Vinster</th><th>Insats</th><th>Vinst</th><th>Netto</th></tr></thead>
      <tbody>${rows.map((r) => {
        const net = r.won - r.spent;
        return `<tr class="${r.p === leader ? "lead" : ""}"><td><b>${esc(r.p)}</b></td><td>${r.n}</td><td>${fmt(r.avg)}</td><td>${r.best ?? "–"}</td>
          <td>${r.hitRate == null ? "–" : Math.round(r.hitRate * 100) + "%"}</td><td>${r.wins}</td><td>${kr(r.spent)}</td><td>${kr(r.won)}</td>
          <td class="${net > 0 ? "pos" : net < 0 ? "neg" : ""}">${net > 0 ? "+" : ""}${kr(net)}</td></tr>`;
      }).join("")}</tbody>
    </table></div>
    <div class="bars">${rows.map((r) => `
      <div class="bar-card"><div class="who">${esc(r.p)}</div><div class="muted" style="font-size:12px">Rätt per omgång</div>
        <div class="spark">${r.spark.length ? r.spark.map((c) => `<i title="${c} rätt" style="height:${(c / 13) * 100}%"></i>`).join("") : `<span class="muted" style="font-size:12px">–</span>`}</div></div>`).join("")}
    </div>`;
}

function renderHistory(evals) {
  const list = [...evals].sort((a, b) => b.coupon.drawNumber - a.coupon.drawNumber);
  $("history").innerHTML = `
    <h2>Historik</h2>
    ${list.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Omgång</th><th>Spelare</th><th>Rätt</th><th>Rader</th><th>Insats</th><th>Vinst</th></tr></thead>
      <tbody>${list.map(({ coupon: c, r, draw }) => `<tr>
        <td>${esc((draw?.name ?? c.drawName ?? c.drawNumber).toString().replace("Stryktipset ", ""))}</td><td>${esc(c.player)}</td>
        <td>${r.correct}${r.allFinal ? "" : " (live)"}</td><td>${c.rows}</td><td>${kr(c.cost)}</td>
        <td class="${r.payout > 0 ? "pos" : ""}">${r.allFinal ? kr(r.payout) : "–"}</td></tr>`).join("")}</tbody>
    </table></div>` : `<div class="empty">Inga kuponger inlagda än.</div>`}`;
}

function render() {
  const evals = state.coupons.map((coupon) => {
    const draw = state.draws[coupon.drawNumber];
    return { coupon, draw, r: evaluate(coupon, draw) };
  });
  const current = pickCurrentDraw();
  renderTurn(current);
  renderKassa(kassa(evals));
  renderLive(current);
  if (!render.submitted) { renderSubmit(); render.submitted = true; } // rör inte formuläret vid uppdatering
  renderStats(evals);
  renderHistory(evals);
  const age = Math.round((Date.now() - new Date(state.generatedAt)) / 6e4);
  $("updated").textContent = `Uppdaterad ${age < 1 ? "nyss" : age < 90 ? `för ${age} min sedan` : new Date(state.generatedAt).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm" })}`;
  return current;
}

async function load() {
  const bust = `?t=${Date.now()}`;
  [config, state] = await Promise.all([
    fetch(`config.json${bust}`).then((r) => r.json()),
    fetch(`data/state.json${bust}`).then((r) => r.json()),
  ]);
  const current = render();
  const isLive = current?.events?.some((e) => e.status !== "NotStarted" && !e.final);
  setTimeout(() => load().catch(console.error), isLive ? 60e3 : 5 * 60e3);
}

// ---------- Låsskärm ----------
async function unlock() {
  const cfg = await fetch(`config.json?t=${Date.now()}`).then((r) => r.json());
  const open = () => document.body.classList.remove("locked");
  if (!cfg.access) return open(); // inget lås konfigurerat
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
        document.body.classList.remove("locked");
        resolve();
      } else {
        $("lockMsg").textContent = "Fel kod.";
        $("lockForm").classList.remove("shake"); void $("lockForm").offsetWidth; $("lockForm").classList.add("shake");
      }
    });
  });
}

unlock().then(load).catch((err) => {
  console.error(err);
  $("updated").textContent = "Kunde inte ladda data";
});
