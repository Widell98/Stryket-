// Läser av en Stryktipset-kupong från en screenshot – helt i webbläsaren, utan AI-tjänst.
//  1) Tesseract.js (OCR) hittar tecknen "1 X 2" och lagnamnen med koordinater.
//  2) Pixelanalys av varje ruta avgör vilka tecken som är ifyllda (markerade).
// Tesseract laddas från CDN först när någon faktiskt läser in en bild.

const TESSERACT_URL = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
const SIGNS = ["1", "X", "2"];

let workerPromise = null;
function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.Tesseract) return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Kunde inte ladda OCR-motorn"));
    document.head.appendChild(s);
  });
}
async function getWorker(onProgress) {
  if (!workerPromise) {
    workerPromise = (async () => {
      await loadScript(TESSERACT_URL);
      const w = await window.Tesseract.createWorker("eng", 1, {
        logger: (m) => m.status === "recognizing text" && onProgress?.(m.progress),
      });
      await w.setParameters({ tessedit_pageseg_mode: "11" }); // gles text: hittar enstaka tecken
      return w;
    })();
  }
  return workerPromise;
}

// ---------- Bildhjälp ----------
async function fileToCanvas(file) {
  const bmp = await createImageBitmap(file);
  let scale = 1;
  if (bmp.width < 900) scale = 2; // små bilder skalas upp för bättre OCR
  if (bmp.width > 1800) scale = 1800 / bmp.width;
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}
function variant(src, mode) {
  const c = document.createElement("canvas");
  c.width = src.width; c.height = src.height;
  const ctx = c.getContext("2d");
  ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    let g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    if (mode === "invert") g = 255 - g;
    d[i] = d[i + 1] = d[i + 2] = g;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };

// Median-färg i en rektangel (robust mot själva siffran/bokstaven i rutan).
function regionColor(ctx, x0, y0, x1, y1) {
  const w = Math.max(1, Math.round(x1 - x0)), h = Math.max(1, Math.round(y1 - y0));
  const d = ctx.getImageData(Math.round(x0), Math.round(y0), w, h).data;
  const r = [], g = [], b = [];
  const step = Math.max(1, Math.floor((w * h) / 2000)) * 4;
  for (let i = 0; i < d.length; i += step) { r.push(d[i]); g.push(d[i + 1]); b.push(d[i + 2]); }
  return [median(r), median(g), median(b)];
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// ---------- Text ----------
const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
// Hur bra en OCR-rad matchar "Hemmalag - Bortalag" (0..1)
function nameScore(lineText, ev) {
  const line = norm(lineText);
  if (!line) return 0;
  const words = (s) => norm(s).split(" ").filter((w) => w.length >= 3);
  let score = 0;
  for (const team of [ev.home, ev.away, ...ev.desc.split(" - ")]) {
    const ws = words(team);
    if (!ws.length) continue;
    const hit = ws.filter((w) => line.includes(w.slice(0, Math.min(5, w.length)))).length / ws.length;
    score = Math.max(score, hit);
  }
  // Båda lagen på samma rad ger extra säkerhet
  const both = [ev.home, ev.away].filter((t) => words(t).some((w) => line.includes(w.slice(0, 5)))).length;
  return score * 0.6 + (both / 2) * 0.4;
}

// ---------- Huvudfunktion ----------
// files: en eller flera bilder (om kupongen inte får plats i en screenshot)
// draw: omgången från state.json (för lagnamn och matchordning)
export async function readCoupon(files, draw, onStatus = () => {}) {
  const picks = Array(13).fill("");
  const certainty = Array(13).fill(0);
  const worker = await getWorker((p) => onStatus(`Läser text… ${Math.round(p * 100)} %`));

  for (const [fi, file] of [...files].entries()) {
    onStatus(`Bild ${fi + 1}/${files.length}: förbereder…`);
    const canvas = await fileToCanvas(file);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const W = canvas.width;

    // --- 1. OCR: hitta textrader och koppla dem till matcher via lagnamnen ---
    const { data } = await worker.recognize(variant(canvas, "gray"));
    const words = (data.words ?? []).filter((w) => w.text?.trim()).map((w) => {
      const b = w.bbox;
      return { text: w.text, x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1, cy: (b.y0 + b.y1) / 2, h: b.y1 - b.y0 };
    });
    const textH = median(words.map((w) => w.h)) || 30;
    const lines = [];
    for (const w of [...words].sort((a, b) => a.cy - b.cy)) {
      const l = lines.find((l) => Math.abs(l.cy - w.cy) < textH * 0.6);
      if (l) { l.words.push(w); l.cy = median(l.words.map((x) => x.cy)); } else lines.push({ cy: w.cy, words: [w] });
    }
    lines.forEach((l) => { l.words.sort((a, b) => a.x0 - b.x0); l.text = l.words.map((w) => w.text).join(" "); });
    const pairs = [];
    lines.forEach((l, li) => draw.events.forEach((ev, ei) => pairs.push({ li, ei, s: nameScore(l.text, ev) })));
    pairs.sort((a, b) => b.s - a.s);
    const rows = [];
    const usedL = new Set(), usedE = new Set();
    for (const p of pairs) {
      if (p.s < 0.35 || usedL.has(p.li) || usedE.has(p.ei)) continue;
      usedL.add(p.li); usedE.add(p.ei);
      const l = lines[p.li];
      // Namnrad slutar där lagnamnen slutar (ignorera ord långt till höger, t.ex. tecken i rutorna)
      const nameWords = l.words.filter((w) => nameScore(w.text, draw.events[p.ei]) > 0 || w.x1 < W * 0.55);
      rows.push({ ei: p.ei, y: l.cy, nameEnd: Math.max(...nameWords.map((w) => w.x1)) });
    }
    if (window.__ocrDebug) console.log("OCR-rader:", JSON.stringify(lines.map((l) => [Math.round(l.cy), l.text])), "kopplade:", JSON.stringify(rows.map((r) => r.ei + 1)));
    if (!rows.length) throw new Error("Hittade inga lagnamn från omgången i bilden. Är det rätt omgång?");

    // --- 2. Pixelanalys: hitta ifyllda rutor längs varje rad ---
    const half = Math.max(3, Math.round(textH * 0.45));
    for (const r of rows) {
      const x0 = Math.round(Math.min(r.nameEnd + textH * 0.5, W - 1));
      const strip = ctx.getImageData(x0, Math.round(r.y - half), W - x0, half * 2).data;
      const sw = W - x0, sh = half * 2;
      const bg = regionColor(ctx, x0, r.y - half, W, r.y + half); // radens bakgrund (vanligast förekommande)
      const f = new Float32Array(sw);
      for (let x = 0; x < sw; x++) {
        let n = 0;
        for (let y = 0; y < sh; y++) {
          const i = (y * sw + x) * 4;
          if (dist([strip[i], strip[i + 1], strip[i + 2]], bg) > 70) n++;
        }
        f[x] = n / sh;
      }
      // Sammanhängande områden där nästan hela höjden avviker = ifylld ruta (vit text i rutan tolereras)
      const runs = [];
      let start = -1, holes = 0;
      for (let x = 0; x <= sw; x++) {
        const on = x < sw && f[x] > 0.55;
        if (on) { if (start < 0) start = x; holes = 0; }
        else if (start >= 0) {
          if (x < sw && ++holes < textH * 0.35) continue; // hoppa över siffran mitt i rutan
          const end = x - holes;
          // Täckningsgrad över hela området: ifylld ruta ≈ helt täckt, tom ruta med ram/siffra ≈ glest
          let fill = 0;
          for (let k = start; k < end; k++) fill += f[k];
          fill /= Math.max(1, end - start);
          if (end - start >= textH * 0.6 && fill > 0.72) runs.push({ cx: x0 + (start + end) / 2, w: end - start });
          start = -1; holes = 0;
        }
      }
      r.runs = runs;
    }

    // --- 3. Kolumnerna 1 / X / 2 = de tre positionerna där ifyllda rutor återkommer ---
    const all = rows.flatMap((r) => r.runs).sort((a, b) => a.cx - b.cx);
    if (!all.length) throw new Error("Hittade inga ifyllda rutor bredvid lagnamnen.");
    const boxW = median(all.map((r) => r.w));
    const clusters = [];
    for (const run of all) {
      const c = clusters[clusters.length - 1];
      if (c && run.cx - c.xs[c.xs.length - 1] < boxW * 0.6) c.xs.push(run.cx); else clusters.push({ xs: [run.cx] });
    }
    clusters.forEach((c) => (c.x = median(c.xs)));
    // Om fler än tre kluster (t.ex. annan grafik): välj de tre som bäst bildar ett jämnt avstånd och har flest träffar
    let cols = clusters.slice(-3);
    if (clusters.length > 3) {
      let best = -Infinity;
      for (let a = 0; a < clusters.length - 2; a++) {
        const [c1, c2, c3] = clusters.slice(a, a + 3);
        const even = 1 - Math.abs((c2.x - c1.x) - (c3.x - c2.x)) / (c3.x - c1.x);
        const score = even * 2 + (c1.xs.length + c2.xs.length + c3.xs.length) / rows.length;
        if (score > best) { best = score; cols = [c1, c2, c3]; }
      }
    }
    if (cols.length < 3) {
      // Något tecken är aldrig valt på hela kupongen – gissa positionen från avståndet mellan de andra
      const step = cols.length === 2 ? cols[1].x - cols[0].x : boxW * 1.3;
      const span = (cols.length === 2 && step > boxW * 1.9) ? "gap" : "edge";
      if (cols.length === 2 && span === "gap") cols = [cols[0], { x: cols[0].x + step / 2, xs: [] }, cols[1]];
      else while (cols.length < 3) cols = cols[cols.length - 1].x + step < W ? [...cols, { x: cols[cols.length - 1].x + step, xs: [] }] : [{ x: cols[0].x - step, xs: [] }, ...cols];
    }
    const colX = cols.map((c) => c.x);

    for (const r of rows) {
      const sel = SIGNS.filter((s, k) => r.runs.some((run) => Math.abs(run.cx - colX[k]) < boxW * 0.5));
      const stray = r.runs.filter((run) => !colX.some((cx) => Math.abs(run.cx - cx) < boxW * 0.5)).length;
      const pick = sel.join("");
      const conf = pick ? (stray ? 0.2 : 1) : 0;
      if (pick && (!picks[r.ei] || conf > certainty[r.ei])) { picks[r.ei] = pick; certainty[r.ei] = conf; }
    }
  }

  const found = picks.filter(Boolean).length;
  const unsure = certainty.map((c, i) => (picks[i] && c < 0.25 ? i + 1 : null)).filter(Boolean);
  return { picks, found, unsure };
}
