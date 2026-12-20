// Gera uma versão estática de demonstração (HTML + data.json) a partir de um servidor a correr.
// Uso: node scripts/build-demo.mjs http://localhost:3001 <pasta-de-saída>
// A demo usa os dados reais recolhidos nesse momento, mas NÃO se atualiza sozinha.
import fs from "node:fs";
import zlib from "node:zlib";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Opções: --static  -> pasta pronta para alojamento estático (ex.: InfinityFree): index.html + dados em partes < 1 MB
//         --auto    -> o site é atualizado automaticamente (ex.: GitHub Actions de hora a hora); muda o aviso
const args = process.argv.slice(2);
const STATIC = args.includes("--static"), AUTO = args.includes("--auto");
const [base = "http://localhost:3001", out = path.join(root, "demo")] = args.filter((a) => !a.startsWith("--"));
const get = async (p) => (await fetch(base + "/api" + p)).json();
const POWERS = [1.15, 2.3, 3.45, 4.6, 5.75, 6.9, 10.35, 13.8, 17.25, 20.7, 27.6, 34.5, 41.4];

// ---------- dados ----------
const status = await get("/status");
const suppliers = (await get("/suppliers")).suppliers;
const data = {
  builtAt: new Date().toISOString(),
  status, regulatory: await get("/regulatory"), suppliers,
  dashboard: await get("/dashboard"), historyMarket: await get("/history/market"),
  changes: (await get("/changes?limit=500")).changes, historySupplier: {}, meta: {}, prices: [], gasPrices: [],
};
for (const s of suppliers) data.historySupplier[s.code] = await get(`/history/supplier/${encodeURIComponent(s.code)}`);
for (const p of POWERS) for (const m of [1, 2, 3]) {
  const { offers } = await get(`/offers?power=${p}&metering=${m}`);
  for (const o of offers) {
    const { price, tf, e1, e2, e3, price_first_seen, price_last_confirmed, price_detected_at, ...meta } = o;
    data.meta[o.code] ||= { ...meta, price_last_confirmed, price_detected_at, price_first_seen };
    data.prices.push([o.code, p, m, price.tf, price.e1, price.e2, price.e3]);
  }
}

for (const e of [1, 2, 3, 4]) {
  const { offers } = await get(`/gas/offers?escalao=${e}`);
  for (const o of offers) {
    const { price, tf, tv, ord, price_first_seen, price_last_confirmed, price_detected_at, ...meta } = o;
    data.meta[o.code] ||= { ...meta, price_last_confirmed, price_detected_at, price_first_seen };
    data.gasPrices.push([o.code, e, price.tf, price.tv]);
  }
}

// ---------- código ----------
const rd = (f) => fs.readFileSync(path.join(root, f), "utf8");
const strip = (s) => s.replace(/^import .*?;\s*$/gm, "").replace(/^export (?=(async )?function|const|let|class)/gm, "").replace(/^export \{[^}]*\};?\s*$/gm, "");
let ui = strip(rd("public/js/ui.js")).replace(/async function api\(path\) \{[\s\S]*?\n\}\n/, "");
let app = strip(rd("public/js/app.js")).replace('const { readInvoice } = await import("./invoice.js");', "");
const mock = `
let DATA = null;
const INLINE = document.getElementById("demo-data");
/** Lê uma parte dos dados: aceita ficheiros comprimidos (gzip) ou já descomprimidos pelo servidor. */
async function readPart(name) {
  const r = await fetch(name);
  if (!r.ok) throw new Error("parte em falta: " + name);
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
    return await new Response(stream).text();
  }
  return new TextDecoder().decode(buf);
}
async function loadParts(attempt = 0) {
  try {
    const idx = await fetch("dados-indice.json?t=" + Date.now(), { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error("sem índice"); return r.json(); });
    const parts = await Promise.all(idx.parts.map(readPart));
    return JSON.parse(parts.join(""));
  } catch (e) {
    // Uma atualização pode estar a meio: tenta de novo uma vez passados alguns segundos.
    if (attempt < 1) { await new Promise((res) => setTimeout(res, 4000)); return loadParts(attempt + 1); }
    throw e;
  }
}
const READY = (INLINE ? Promise.resolve(JSON.parse(INLINE.textContent)) : loadParts().catch(() => fetch("data.json").then((r) => r.json()))).then((d) => { DATA = d; });
async function api(p) {
  await READY;
  const u = new URL(p, "https://x.invalid");
  const q = u.searchParams, seg = u.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const fail = (m) => { throw new Error(m); };
  switch (seg[0]) {
    case "status": return DATA.status;
    case "regulatory": return DATA.regulatory;
    case "suppliers": return { suppliers: DATA.suppliers };
    case "dashboard": return DATA.dashboard;
    case "changes": return { changes: DATA.changes.filter((c) => !q.get("type") || c.type === q.get("type")) };
    case "gas": {
      const escalao = Number(q.get("escalao"));
      const offers = DATA.gasPrices.filter((r) => r[1] === escalao).map((r) => ({ ...DATA.meta[r[0]], price: { tf: r[2], tv: r[3] } }));
      return { escalao, freshness: DATA.status.freshness, offers };
    }
    case "offers": {
      const power = Number(q.get("power")), metering = Number(q.get("metering"));
      const offers = DATA.prices.filter((r) => r[1] === power && r[2] === metering)
        .map((r) => ({ ...DATA.meta[r[0]], price: { tf: r[3], e1: r[4], e2: r[5], e3: r[6] } }));
      return { power, metering, freshness: DATA.status.freshness, offers };
    }
    case "history": {
      if (seg[1] === "market") return DATA.historyMarket;
      if (seg[1] === "supplier") return DATA.historySupplier[seg[2]] || fail("Comercializador não encontrado.");
      if (seg[1] === "gas-offer") {
        const meta = DATA.meta[seg[2]] || fail("Oferta não encontrada.");
        const escalao = Number(q.get("escalao"));
        const r = DATA.gasPrices.find((x) => x[0] === seg[2] && x[1] === escalao);
        const history = r ? [{ tf: r[2], tv: r[3], effective_date: meta.valid_from, detected_from: meta.price_first_seen, detected_to: null, source_published_at: meta.source_published_at }] : [];
        return { offer: { ...meta, status: "active" }, escalao, history, changes: [] };
      }
      if (seg[1] === "offer") {
        const meta = DATA.meta[seg[2]] || fail("Oferta não encontrada.");
        const power = Number(q.get("power")), metering = Number(q.get("metering"));
        const r = DATA.prices.find((x) => x[0] === seg[2] && x[1] === power && x[2] === metering);
        const history = r ? [{ tf: r[3], e1: r[4], e2: r[5], e3: r[6], effective_date: meta.valid_from, detected_from: meta.price_first_seen, detected_to: null, source_published_at: meta.source_published_at }] : [];
        return { offer: { ...meta, status: "active" }, power, metering, history, changes: [] };
      }
    }
  }
  fail("Endpoint inexistente.");
}`;
const invoiceDemo = `
async function readInvoice(file, onProgress) {
  const isPdf = file.type === "application/pdf" || /\\.pdf$/i.test(file.name);
  if (!isPdf) throw new Error("Nesta demonstração só PDFs com texto são lidos. A leitura de fotografias (OCR) funciona na versão instalada no servidor.");
  if (file.size > 10 * 1024 * 1024) throw new Error("O ficheiro excede 10 MB.");
  const pdfjs = window.pdfjsLib;
  pdfjs.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
  onProgress({ stage: "A abrir o PDF…", pct: 0.1 });
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
  let doc;
  try { doc = await task.promise; } catch (e) { throw new Error(e && e.name === "PasswordException" ? "O PDF está protegido por palavra-passe." : "Não foi possível ler o PDF."); }
  let text = "";
  const n = Math.min(6, doc.numPages);
  for (let i = 1; i <= n; i++) {
    onProgress({ stage: "A ler texto (página " + i + " de " + n + ")…", pct: 0.1 + 0.8 * i / n });
    const c = await (await doc.getPage(i)).getTextContent();
    text += itemsToLines(c.items) + "\\n";
  }
  await task.destroy();
  const result = parseInvoiceText(text);
  if (text.replace(/\\s/g, "").length < 120) throw new Error("Este PDF parece digitalizado (sem texto). O OCR funciona na versão instalada no servidor.");
  return { result, method: "pdf-text", pages: n, text };
}`;
const itemsToLines = rd("public/js/invoice.js").match(/function itemsToLines[\s\S]*?\n\}\n/)[0];
const js = [strip(rd("shared/engine.js")), strip(rd("shared/invoice-parser.js")), ui, mock, strip(rd("public/js/charts.js")), itemsToLines, invoiceDemo, app].join("\n");

let html = rd("public/index.html");
const body = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));
const css = rd("public/css/app.css").replace(/@font-face \{[\s\S]*?\}\n/g, "");
const banner = AUTO
  ? `<div class="demo-banner" role="note"><div class="container">Preços oficiais da ERSE verificados automaticamente de hora a hora. Última atualização desta página: ${new Date(data.builtAt).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", dateStyle: "short", timeStyle: "short" })}.</div></div>`
  : `<div class="demo-banner" role="note"><div class="container"><strong>Demonstração</strong> com os preços oficiais da ERSE recolhidos a ${new Date(data.builtAt).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", dateStyle: "short", timeStyle: "short" })}. Esta cópia não se atualiza sozinha — a versão instalada no servidor verifica a ERSE de hora a hora.</div></div>`;
const page = `<meta charset="utf-8">
<title>ComparaWatt — eletricidade e gás</title>
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<link rel="icon" href="favicon-32.png" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<link rel="manifest" href="manifest.webmanifest">
<meta name="theme-color" content="#0b5bd3">
<meta name="description" content="Compare todas as ofertas de eletricidade em Portugal com preços oficiais da ERSE.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400..800&display=swap" rel="stylesheet">
<style>${css}
.demo-banner{background:var(--brand-soft);border-bottom:1px solid var(--border);font-size:13px;padding:8px 0;color:var(--text)}
</style>
${body.replace('<a class="skip-link"', banner + '\n  <a class="skip-link"')}
<script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
<script>
{
${js}
}
</script>`;
fs.mkdirSync(out, { recursive: true });
if (STATIC) {
  // Alojamento estático: HTML < 1 MB e dados divididos em partes de ~800 KB (limite de 1 MB por ficheiro na InfinityFree gratuita).
  const json = JSON.stringify(data);
  // Tudo na mesma pasta (sem subpastas): mais simples de enviar pelo gestor de ficheiros.
  const dir = out;
  for (const f of fs.readdirSync(out)) if (/^dados-/.test(f)) fs.rmSync(path.join(out, f));
  // Cada parte é comprimida (gzip, ~6x menor) e o nome inclui um resumo do conteúdo:
  //  - partes que não mudaram têm o mesmo nome e não voltam a ser enviadas;
  //  - partes novas têm nomes novos, por isso um envio interrompido nunca mistura versões:
  //    o índice (dados-indice.json) só aponta para elas quando também ele é substituído.
  const parts = [];
  let bytes = 0;
  for (let i = 0; i < json.length; i += 800_000) {
    const gz = zlib.gzipSync(Buffer.from(json.slice(i, i + 800_000), "utf8"), { level: 9 });
    const f = `dados-${crypto.createHash("sha1").update(gz).digest("hex").slice(0, 12)}.json.gz`;
    fs.writeFileSync(path.join(dir, f), gz);
    parts.push(f);
    bytes += gz.length;
  }
  fs.writeFileSync(path.join(dir, "dados-indice.json"), JSON.stringify({ version: Date.now(), builtAt: data.builtAt, parts }));
  const html = '<!doctype html>\n<html lang="pt-PT">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n' + page;
  fs.writeFileSync(path.join(out, "index.html"), html);
  for (const f of ["favicon.svg", "favicon-32.png", "favicon-192.png", "apple-touch-icon.png", "manifest.webmanifest", "robots.txt"]) fs.copyFileSync(path.join(root, "public", f), path.join(out, f));
  console.log("site estático:", out, Math.round(html.length / 1024) + " KB html,", parts.length, "partes de dados,", Math.round(bytes / 1024) + " KB comprimidos (" + Math.round(json.length / 1024) + " KB sem compressão)");
  process.exit(0);
}
fs.writeFileSync(path.join(out, "index.html"), page);
// Versão num só ficheiro (abre com duplo clique, sem servidor): dados embutidos no HTML.
const inlineJson = JSON.stringify(data).replace(/</g, "\\u003c");
fs.writeFileSync(path.join(out, "comparador-eletricidade-gas.html"), '<!doctype html>\n<html lang="pt-PT">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n' + page.replace("<script>\n{", `<script type="application/json" id="demo-data">${inlineJson}</script>\n<script>\n{`));
fs.writeFileSync(path.join(out, "data.json"), JSON.stringify(data));
console.log("demo:", out, Math.round(page.length / 1024) + " KB html,", Math.round(JSON.stringify(data).length / 1024) + " KB dados,", data.prices.length, "preços");
