// Körs av GitHub Actions när någon skapar ett "Kupong"-ärende.
// Läser rader från ärendet (manuellt ifyllda) eller från en bifogad screenshot (med Claude),
// och sparar kupongen i data/coupons/<omgång>.json.
import fs from "node:fs/promises";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { fetchOpenDraws, fetchDraw, loadDraw } from "./svenskaspel.mjs";

const root = path.resolve(import.meta.dirname, "..");
const config = JSON.parse(await fs.readFile(path.join(root, "config.json"), "utf8"));
const body = process.env.ISSUE_BODY ?? "";
const summaryFile = process.env.SUMMARY_FILE ?? path.join(root, "coupon-summary.md");

// ---------- Läs ärendets formulärfält ("### Rubrik\n\nvärde") ----------
function sections(text) {
  const out = {};
  const parts = text.split(/^###\s+/m).slice(1);
  for (const p of parts) {
    const [head, ...rest] = p.split("\n");
    const val = rest.join("\n").trim();
    out[head.trim().toLowerCase()] = val === "_No response_" ? "" : val;
  }
  return out;
}
const f = sections(body);
const field = (prefix) => Object.entries(f).find(([k]) => k.startsWith(prefix))?.[1] ?? "";

// ---------- Rotation ----------
function rotationPlayer(dateIso) {
  const anchor = new Date(config.rotationAnchor.date + "T12:00:00Z");
  const d = new Date(dateIso);
  const weeks = Math.round((d - anchor) / (7 * 864e5));
  const order = config.players;
  const i0 = order.indexOf(config.rotationAnchor.player);
  return order[(((i0 + weeks) % order.length) + order.length) % order.length];
}

// ---------- Rader ----------
const normPick = (s) => {
  const set = new Set(s.toUpperCase().replace(/[^1X2]/g, "").split(""));
  return ["1", "X", "2"].filter((o) => set.has(o)).join("");
};
function parseRows(text) {
  if (!text) return null;
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("```"));
  let tokens;
  if (lines.length >= 13) {
    tokens = lines.map((l) => l.replace(/^\d{1,2}\s*[.:)\-]\s*/, "")).map((l) => (l.match(/[1Xx2]{1,3}/g) ?? []).pop() ?? "");
  } else {
    tokens = lines.join(" ").split(/[\s,;|]+/).filter(Boolean);
  }
  const picks = tokens.map(normPick).filter(Boolean);
  return picks.length === 13 ? picks : null;
}

// ---------- Vilken omgång? ----------
async function resolveDrawNumber(explicit) {
  if (explicit) return explicit;
  const open = (await fetchOpenDraws()).sort((a, b) => a.drawNumber - b.drawNumber)[0];
  if (!open) throw new Error("Hittade ingen öppen omgång – ange omgångsnummer i ärendet.");
  // Lämnas kupongen in efter stängning (lördag kväll/söndag) gäller den förra omgången.
  const prev = await fetchDraw(open.drawNumber - 1);
  if (prev && Date.now() - new Date(prev.regCloseTime) < 36 * 3600e3) return prev.drawNumber;
  return open.drawNumber;
}

// ---------- Screenshot -> rader med Claude ----------
function imageUrls(text) {
  const urls = [...text.matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => m[1]);
  urls.push(...[...text.matchAll(/<img[^>]+src="(https?:\/\/[^"]+)"/g)].map((m) => m[1]));
  return [...new Set(urls)];
}

async function downloadImage(url) {
  const headers = {};
  if (process.env.GITHUB_TOKEN && /github(usercontent)?\.com/.test(new URL(url).hostname)) {
    headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  const res = await fetch(url, { headers, redirect: "follow" });
  if (!res.ok) throw new Error(`Kunde inte ladda ner bilden (HTTP ${res.status})`);
  let type = (res.headers.get("content-type") ?? "").split(";")[0];
  const buf = Buffer.from(await res.arrayBuffer());
  if (!/^image\/(png|jpeg|gif|webp)$/.test(type)) {
    const sig = buf.subarray(0, 4).toString("hex");
    type = sig.startsWith("89504e47") ? "image/png" : sig.startsWith("ffd8") ? "image/jpeg" : sig === "52494646" ? "image/webp" : "image/png";
  }
  if (buf.length > 5 * 1024 * 1024) throw new Error("Bilden är större än 5 MB – ta en mindre screenshot.");
  return { type, data: buf.toString("base64") };
}

const CouponSchema = z.object({
  isStryktipsetCoupon: z.boolean().describe("Om bilden faktiskt visar en Stryktipset-kupong"),
  weekOrDrawText: z.string().nullable().describe("Text om vecka/omgång som syns, t.ex. 'v 48', annars null"),
  rows: z
    .array(z.object({ eventNumber: z.number().int(), picks: z.array(z.enum(["1", "X", "2"])) }))
    .describe("En post per match 1-13 med de tecken som är markerade"),
  systemType: z.enum(["enkelrad", "M-system", "R-system", "U-system", "okänt"]),
  rowCount: z.number().int().nullable().describe("Antal rader enligt kupongen, om det syns"),
  costSek: z.number().nullable().describe("Insats/pris i kronor enligt kupongen, om det syns"),
  notes: z.string().describe("Kort kommentar om något var osäkert, annars tom sträng"),
});

async function parseScreenshot(urls, draw) {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY saknas som repo-secret, så screenshots kan inte läsas. Fyll i raderna manuellt istället.");
  }
  const images = [];
  for (const u of urls.slice(0, 3)) images.push(await downloadImage(u));
  const matchList = draw.events.map((e) => `${e.n}. ${e.home} - ${e.away}`).join("\n");
  const client = new Anthropic();
  const response = await client.beta.messages.parse({
    model: "claude-opus-5-5",
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: betaZodOutputFormat(CouponSchema) },
    messages: [
      {
        role: "user",
        content: [
          ...images.map((img) => ({ type: "image", source: { type: "base64", media_type: img.type, data: img.data } })),
          {
            type: "text",
            text:
              `Bilden/bilderna är en screenshot av en lagd Stryktipset-kupong från Svenska Spel.\n` +
              `Läs av vilka tecken (1, X, 2) som är markerade för var och en av de 13 matcherna. ` +
              `En match kan ha 1, 2 eller 3 markerade tecken (halv-/helgardering). ` +
              `Markerade tecken brukar vara ifyllda/färgade rutor; omarkerade är tomma eller gråa.\n\n` +
              `Matcherna i ${draw.name}:\n${matchList}\n\n` +
              `Koppla raderna till matchnummer enligt listan ovan (matcha på lagnamn om ordningen är otydlig).`,
          },
        ],
      },
    ],
  });
  if (response.stop_reason === "refusal") throw new Error("Claude kunde inte läsa bilden (avböjt).");
  const out = response.parsed_output;
  if (!out) throw new Error("Kunde inte tolka svaret från Claude.");
  if (!out.isStryktipsetCoupon) throw new Error("Bilden ser inte ut att vara en Stryktipset-kupong. " + out.notes);
  const byN = new Map(out.rows.map((r) => [r.eventNumber, normPick(r.picks.join(""))]));
  const picks = Array.from({ length: 13 }, (_, i) => byN.get(i + 1) ?? "");
  const missing = picks.map((p, i) => (p ? null : i + 1)).filter(Boolean);
  if (missing.length) throw new Error(`Kunde inte läsa match ${missing.join(", ")} från bilden. Fyll i raderna manuellt.`);
  return { picks, systemType: out.systemType, rowCount: out.rowCount, cost: out.costSek, notes: out.notes };
}

// ---------- Huvudflöde ----------
async function main() {
  const explicitDraw = Number((field("omgång").match(/\d{3,5}/) ?? [])[0]) || null;
  const drawNumber = await resolveDrawNumber(explicitDraw);
  const draw = await loadDraw(drawNumber);
  if (!draw) throw new Error(`Omgång ${drawNumber} finns inte hos Svenska Spel.`);

  let player = field("spelare").split("\n")[0].trim();
  const known = config.players.find((p) => p.toLowerCase() === player.toLowerCase());
  player = known ?? rotationPlayer(draw.regCloseTime);

  let parsed;
  const manual = parseRows(field("rader"));
  const urls = imageUrls(body);
  if (manual) {
    parsed = { picks: manual, systemType: null, rowCount: null, cost: null, notes: "", source: "manuell" };
  } else if (urls.length) {
    parsed = { ...(await parseScreenshot(urls, draw)), source: "screenshot" };
  } else {
    throw new Error("Hittade varken 13 ifyllda rader eller någon screenshot i ärendet.");
  }

  const rows = parsed.picks.reduce((acc, p) => acc * p.length, 1);
  const isReduced = parsed.systemType === "R-system" || parsed.systemType === "U-system" || (parsed.rowCount && parsed.rowCount < rows);
  const coupon = {
    drawNumber,
    drawName: draw.name,
    player,
    picks: parsed.picks,
    rows: isReduced && parsed.rowCount ? parsed.rowCount : rows,
    fullSystemRows: rows,
    reduced: Boolean(isReduced),
    cost: parsed.cost ?? (isReduced && parsed.rowCount ? parsed.rowCount : rows),
    source: parsed.source,
    screenshot: urls[0] ?? null,
    notes: parsed.notes || null,
    issue: Number(process.env.ISSUE_NUMBER) || null,
    submittedBy: process.env.ISSUE_USER || null,
    createdAt: new Date().toISOString(),
  };
  await fs.writeFile(path.join(root, "data/coupons", `${drawNumber}.json`), JSON.stringify(coupon, null, 2) + "\n");

  const table = draw.events
    .map((e, i) => `| ${e.n} | ${e.home} – ${e.away} | **${coupon.picks[i]}** |`)
    .join("\n");
  await fs.writeFile(
    summaryFile,
    `✅ Kupong sparad för **${draw.name}** (omgång ${drawNumber}) – spelare **${player}**.\n\n` +
      `Rader: ${coupon.rows} · Insats: ${coupon.cost} kr · Källa: ${coupon.source}${coupon.reduced ? " · reducerat system" : ""}\n\n` +
      `| # | Match | Tecken |\n|---|---|---|\n${table}\n\n` +
      (coupon.notes ? `> ${coupon.notes}\n\n` : "") +
      `Stämmer något inte? Redigera ärendet (fyll i fältet "Rader") så körs det igen.`,
  );
  console.log(`Sparade data/coupons/${drawNumber}.json för ${player}`);
}

try {
  await main();
} catch (err) {
  console.error(err);
  await fs.writeFile(summaryFile, `❌ Kunde inte spara kupongen: ${err.message}`);
  process.exitCode = 1;
}
