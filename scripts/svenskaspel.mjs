// Hjälpfunktioner mot Svenska Spels öppna (odokumenterade) API för Stryktipset.
const BASE = "https://api.spela.svenskaspel.se/draw/1/stryktipset";

async function getJson(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { accept: "application/json" } });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} för ${url}`);
      return await res.json();
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

export const fetchOpenDraws = async () => (await getJson(`${BASE}/draws`))?.draws ?? [];
export const fetchDraw = async (n) => (await getJson(`${BASE}/draws/${n}`))?.draw ?? null;
export const fetchResult = async (n) => (await getJson(`${BASE}/draws/${n}/result`))?.result ?? null;

const outcomeFromScore = (h, a) => (h > a ? "1" : h === a ? "X" : "2");
const num = (s) => (s == null || s === "" ? null : Number(String(s).replace(",", ".")));

// Gör om API-svaret till ett kompakt format som sidan använder.
export function normalizeDraw(draw, result) {
  const resultByEvent = new Map((result?.events ?? []).map((e) => [e.eventNumber, e]));
  const events = (draw.drawEvents ?? []).map((ev) => {
    const m = ev.match ?? {};
    const [home, away] = [
      m.participants?.find((p) => p.type === "home"),
      m.participants?.find((p) => p.type === "away"),
    ];
    const current = (m.result ?? []).find((r) => r.sportEventResultType === "Current")
      ?? (m.result ?? []).find((r) => r.sportEventResultType === "Fulltime");
    const official = resultByEvent.get(ev.eventNumber);
    let score = current ? { h: Number(current.home), a: Number(current.away) } : null;
    if (!score && official?.outcomeScore) score = { h: official.outcomeScore.home, a: official.outcomeScore.away };
    const status = m.sportEventStatus ?? "NotStarted";
    const final = Boolean(official?.outcome) || status === "Ended";
    const outcome = official?.outcome ?? (score ? outcomeFromScore(score.h, score.a) : null);
    const dist = ev.betMetrics?.values ?? [];
    const pct = (o) => num(dist.find((v) => v.outcome === o)?.distribution?.distribution);
    const odds = ev.odds ?? ev.startOdds ?? null;
    return {
      n: ev.eventNumber,
      desc: ev.eventDescription,
      home: home?.name ?? ev.eventDescription?.split(" - ")[0] ?? "?",
      away: away?.name ?? ev.eventDescription?.split(" - ")[1] ?? "?",
      league: m.league?.name ?? null,
      start: m.matchStart ?? null,
      status, // NotStarted | Ended | (övriga = pågår)
      statusText: m.status ?? null,
      cancelled: Boolean(ev.cancelled),
      score,
      outcome: status === "NotStarted" && !official?.outcome ? null : outcome,
      final,
      odds: odds ? { "1": num(odds.one), X: num(odds.x), "2": num(odds.two) } : null,
      folket: dist.length ? { "1": pct("1"), X: pct("X"), "2": pct("2") }
        : ev.svenskaFolket ? { "1": num(ev.svenskaFolket.one), X: num(ev.svenskaFolket.x), "2": num(ev.svenskaFolket.two) } : null,
      // Tio tidningars tips (expertis) – publiceras inte alltid av Svenska Spel
      tidningar: ev.tioTidningarsTips && typeof ev.tioTidningarsTips === "object"
        ? { "1": num(ev.tioTidningarsTips.one), X: num(ev.tioTidningarsTips.x), "2": num(ev.tioTidningarsTips.two) } : null,
    };
  });
  const payouts = (result?.distribution ?? []).map((d) => ({
    correct: Number(String(d.name).match(/\d+/)?.[0]),
    amount: num(d.amount),
    winners: d.winners,
  }));
  return {
    drawNumber: draw.drawNumber,
    name: draw.drawComment ?? `Omgång ${draw.drawNumber}`,
    regCloseTime: draw.regCloseTime,
    state: draw.drawState,
    turnover: num(draw.currentNetSale),
    events,
    payouts,
    finished: Boolean(result?.events?.length) && events.every((e) => e.final),
  };
}

export async function loadDraw(n) {
  const draw = await fetchDraw(n);
  if (!draw) return null;
  let result = null;
  if (draw.drawState !== "Open") {
    try { result = await fetchResult(n); } catch { result = null; }
  }
  return normalizeDraw(draw, result);
}
