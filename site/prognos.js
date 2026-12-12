// Gissad utdelning och "behöver gå in" – rena beräkningar utan DOM, så de går att testa i Node.
const SIGNS = ["1", "X", "2"];

// Andel av omsättningen som går till varje vinstnivå. Avläst ur Svenska Spels utfall för
// omgång 4955–4982: 13 rätt 26,0 % (plus ev. jackpott), 12 rätt 9,7 %, 11 rätt 7,8 %, 10 rätt 16,2 %.
export const POT_SHARE = { 13: 0.26, 12: 0.097, 11: 0.078, 10: 0.162 };
export const MIN_PAYOUT = 15; // utdelning under 15 kr betalas inte ut
// Modellen (matcherna oberoende, folkets andelar) räknar med lite för många vinnare. Med 0,9 träffar
// den mitt i mot facit för omg. 4955–4982: median 0,97–1,05 av verklig utdelning för 10–12 rätt,
// oftast inom ±30 %. 13 rätt är osäkrare (jackpottar och få vinnare).
const CALIBRATION = 0.9;

const outcomeOf = (h, a) => (h > a ? "1" : h === a ? "X" : "2");

// Antal rätt-fördelning (index = antal rätt) när match i har sannolikheten p[i] att gå in.
function correctDist(ps) {
  let dp = [1];
  for (const p of ps) {
    const next = new Array(dp.length + 1).fill(0);
    dp.forEach((c, k) => { next[k] += c * (1 - p); next[k + 1] += c * p; });
    dp = next;
  }
  return dp;
}

// Scenariot "slutar det som det står nu": avgjorda och pågående matcher enligt ställningen,
// matcher som inte har startat enligt oddsens favorit (eller folkets, om odds saknas).
export function scenario(draw) {
  return draw.events.map((e) => {
    if (e.outcome) return { outcome: e.outcome, assumed: false };
    const src = e.odds ? Object.fromEntries(SIGNS.map((s) => [s, e.odds[s] ? -e.odds[s] : -Infinity])) : e.folket;
    if (!src) return { outcome: null, assumed: true };
    return { outcome: SIGNS.reduce((b, s) => ((src[s] ?? -Infinity) > (src[b] ?? -Infinity) ? s : b)), assumed: true };
  });
}

// Uppskattad utdelning per rad för 13/12/11/10 rätt om matcherna slutar med `outcomes`.
// Antal vinnare i Sverige ≈ omsättningen × chansen att en rad har k rätt, där varje match går in
// med den andel av folket som spelat utfallet. Vinsten per rad = potten delad med oss + övriga vinnare.
export function estimatePayouts(draw, outcomes) {
  if (!draw?.turnover || draw.events.length !== 13) return null;
  const ps = [];
  for (const [i, e] of draw.events.entries()) {
    const f = e.folket, o = outcomes[i];
    if (!f || !o) return null;
    const tot = SIGNS.reduce((s, x) => s + (f[x] ?? 0), 0);
    ps.push(tot ? (f[o] ?? 0) / tot : 0);
  }
  const dist = correctDist(ps);
  const rows = draw.turnover; // en rad kostar 1 kr
  const levels = {};
  for (const k of [13, 12, 11, 10]) {
    const pot = draw.turnover * POT_SHARE[k];
    const others = rows * dist[k] * CALIBRATION; // förväntat antal andra vinnare
    // Väntevärdet av pot / (1 + antal andra vinnare) när de är Poissonfördelade
    const perRow = others < 1e-9 ? pot : (pot * (1 - Math.exp(-others))) / others;
    const amount = Math.floor(perRow);
    levels[k] = { amount: amount < MIN_PAYOUT ? 0 : amount, winners: Math.round(others) };
  }
  return levels;
}

// Hur många rader på kupongen som får k rätt med givna utfall (index = antal rätt).
export function rowsByCorrect(picks, outcomes) {
  let dp = [1];
  picks.forEach((pick, i) => {
    const right = outcomes[i] && pick.includes(outcomes[i]) ? 1 : 0, wrong = pick.length - right;
    const next = new Array(dp.length + 1).fill(0);
    dp.forEach((c, k) => { next[k] += c * wrong; next[k + 1] += c * right; });
    dp = next;
  });
  return dp;
}

// Prognos för kupongen: antal rätt, rader per nivå och ungefärlig vinst i scenariot.
export function couponForecast(coupon, draw) {
  const sc = scenario(draw);
  const outcomes = sc.map((s) => s.outcome);
  const levels = estimatePayouts(draw, outcomes);
  if (!levels) return null;
  const byK = rowsByCorrect(coupon.picks, outcomes);
  const correct = coupon.picks.filter((p, i) => outcomes[i] && p.includes(outcomes[i])).length;
  let payout = 0;
  if (coupon.reduced) payout = correct >= 10 ? levels[correct].amount : 0; // reducerat: bästa raden
  else for (const k of [13, 12, 11, 10]) payout += (byK[k] ?? 0) * levels[k].amount;
  if (coupon.share) payout *= coupon.share;
  return { correct, payout: Math.round(payout), levels, byK, assumed: sc.filter((s) => s.assumed).length };
}

// Antal mål som behövs för att en ställning ska bli ett av tecknen i `pick`, och för vem.
export function goalsNeeded(score, pick, home, away) {
  const { h, a } = score;
  const opts = [...pick].map((s) => {
    if (s === "1") return { n: h > a ? 0 : a - h + 1, team: home };
    if (s === "2") return { n: a > h ? 0 : h - a + 1, team: away };
    return { n: Math.abs(h - a), team: h < a ? home : away };
  });
  return opts.reduce((b, o) => (o.n < b.n ? o : b));
}

// Ett mål till för något av lagen gör att tecknet inte längre går in?
export function atRisk(score, pick) {
  return [[1, 0], [0, 1]].some(([dh, da]) => !pick.includes(outcomeOf(score.h + dh, score.a + da)));
}

// Lista över matcher som inte är avgjorda: vilka som måste vända, vilka som är på gränsen,
// och hur många som behöver gå in för varje vinstnivå.
export function needList(coupon, draw) {
  const turn = [], hold = [], safe = [], upcoming = [];
  let finalHits = 0, finalMiss = 0;
  draw.events.forEach((e, i) => {
    const pick = coupon.picks[i];
    if (e.final) { if (e.outcome && pick.includes(e.outcome)) finalHits++; else finalMiss++; return; }
    const started = e.status !== "NotStarted" && e.score;
    if (!started) { upcoming.push({ i, e, pick }); return; }
    if (pick.length === 3) { safe.push({ i, e, pick }); return; }
    if (!pick.includes(e.outcome)) turn.push({ i, e, pick, need: goalsNeeded(e.score, pick, e.home, e.away) });
    else if (atRisk(e.score, pick)) hold.push({ i, e, pick });
    else safe.push({ i, e, pick });
  });
  const left = 13 - finalHits - finalMiss;
  const hitsNow = finalHits + hold.length + safe.length;
  const targets = [10, 11, 12, 13]
    .filter((k) => k <= finalHits + left)
    .map((k) => ({ k, need: Math.max(0, k - finalHits), ok: hitsNow >= k }));
  turn.sort((a, b) => a.need.n - b.need.n);
  return { turn, hold, safe, upcoming, finalHits, finalMiss, left, hitsNow, targets };
}
