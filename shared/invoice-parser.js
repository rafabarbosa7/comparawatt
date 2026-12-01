// Extração de dados de faturas de eletricidade portuguesas a partir de texto
// (texto do PDF via pdf.js ou texto de OCR via Tesseract). Funciona no browser e em Node.
// Nunca extrai/guarda dados pessoais (nome, morada, NIF, CPE).
import { snapPower } from "./engine.js";

const SUPPLIER_PATTERNS = [
  ["EDPC", /edp\s+comercial/gi], ["EDPC", /\bedp\b(?!\s+distribui)/gi],
  ["END", /endesa/gi], ["GOLD", /goldenergy/gi], ["REPSOL", /repsol/gi], ["IBD", /iberdrola/gi],
  ["GALP", /\bgalp\b/gi], ["MEOENERGIA", /meo\s+energia/gi], ["ENIPLENITUDE", /plenitude/gi],
  ["LUZBOA", /luzboa|rockwatt/gi], ["TUR", /su\s+eletricidade|servi[çc]o\s+universal/gi],
  ["COOP", /coop[ée]rnico/gi], ["YESENERGY", /yes\s+energy/gi], ["AUDAX", /audax/gi],
  ["IBELECTRA", /ibelectra/gi], ["EZUENERGIA", /\bezu\b/gi], ["NOSSAENERGIA", /nossa\s+energia/gi],
  ["ALFAENERGIA", /alfa\s+energia/gi], ["DOUROGAS", /dourog[áa]s/gi], ["LUZIGAS", /luzig[áa]s/gi],
  ["ELERGONE", /elergone/gi], ["JAFPLUS", /jaf\s*plus/gi], ["NABALIAENERGIA", /nabalia/gi],
];

const NUM = String.raw`\d{1,3}(?:[ .]\d{3})*(?:,\d+)?|\d+(?:[.,]\d+)?`;
// Quantidades (kWh): sem espaço como separador de milhares, para não colar o ano ("2026 125 kWh").
const QTY = String.raw`(?<![\d.,])(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?`;

export function toNumber(s) {
  if (s == null) return null;
  let t = String(s).trim().replace(/\s/g, "");
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, "");
  t = t.replace(",", ".");
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function normalize(text) {
  return String(text || "")
    .replace(/ /g, " ")
    .replace(/[“”]/g, '"')
    .replace(/€\s*\/\s*/g, "€/")
    .replace(/EUR\s*\/\s*/gi, "€/")
    .replace(/kwh/gi, "kWh")
    .replace(/kva/gi, "kVA")
    .replace(/[ \t]+/g, " ");
}

function parseDate(d, m, y) {
  const yy = y.length === 2 ? 2000 + Number(y) : Number(y);
  const dt = new Date(Date.UTC(yy, Number(m) - 1, Number(d)));
  if (dt.getUTCDate() !== Number(d) || dt.getUTCMonth() !== Number(m) - 1) return null;
  return dt;
}
const iso = (d) => d.toISOString().slice(0, 10);

function periodLabel(line) {
  const l = line.toLowerCase();
  if (/fora\s+(de\s+)?vazio|\bf\.?\s?vazio/.test(l)) return "fv";
  if (/super\s*vazio|vazio/.test(l)) return "v";
  if (/\bponta\b/.test(l)) return "p";
  if (/\bcheias\b/.test(l)) return "c";
  return "s";
}

/**
 * @param rawText texto do PDF/OCR
 * @param opts.energy "ele" | "gas" — que secção ler numa fatura dual (por omissão: deteção automática)
 */
export function parseInvoiceText(rawText, opts = {}) {
  const text = normalize(rawText);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // --- Tipo de energia e secções (faturas duais têm eletricidade e gás no mesmo documento)
  const hasEle = /\d\s*kVA/i.test(text);
  const hasGas = /g[áa]s\s+natural/i.test(text) && /m\s?[3³]\b|escal[ãa]o|termo\s+fixo|\bisp\b/i.test(text);
  const energyMode = opts.energy || (hasEle ? "ele" : hasGas ? "gas" : "ele");
  const sections = [];
  let sec = hasEle ? "ele" : hasGas ? "gas" : "ele";
  for (const l of lines) {
    if (l.length < 60 && /^(?:[A-Z]\s+)?g[áa]s(\s+natural)?\b/i.test(l)) sec = "gas";
    else if (hasGas && /escal[ãa]o\s*\d|termo\s+fixo/i.test(l)) sec = "gas";
    else if (l.length < 60 && /^(?:[A-Z]\s+)?(eletricidade|energia\s+el[ée]trica)\b/i.test(l)) sec = "ele";
    else if (/pot[êe]ncia\s*\(?\s*\d+[.,]?\d*\s*kVA/i.test(l)) sec = "ele";
    sections.push(sec);
  }
  const inMode = (i) => !(hasEle && hasGas) || sections[i] === energyMode;

  const fields = { energyType: energyMode };
  if (hasEle && hasGas) fields.dual = true;
  const confidence = {};
  const evidence = {};
  const set = (k, v, conf, ev) => {
    if (v == null || (typeof v === "number" && !Number.isFinite(v))) return;
    fields[k] = v; confidence[k] = conf; if (ev) evidence[k] = ev.slice(0, 140);
  };

  // --- Comercializador
  const score = {};
  for (const [code, re] of SUPPLIER_PATTERNS) {
    const n = (text.match(re) || []).length;
    if (n) score[code] = (score[code] || 0) + n;
  }
  const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
  if (best) set("supplier", best[0], best[1] >= 2 ? "alta" : "média");

  // --- Potência contratada
  let m = null;
  if (energyMode === "ele") m = new RegExp(String.raw`pot[êe]ncia(?:\s+contratada)?[^\d\n]{0,30}(${NUM})\s*kVA`, "i").exec(text);
  if (m) set("power", snapPower(toNumber(m[1])), "alta", m[0]);
  else if (energyMode === "ele" && (m = new RegExp(String.raw`(${NUM})\s*kVA`, "i").exec(text))) set("power", snapPower(toNumber(m[1])), "média", m[0]);

  // --- Período de faturação (dd/mm/aaaa ou "19 set a 18 out 2026" / "19 de setembro a 18 de outubro 2026")
  const ranges = [];
  const addRange = (a, b, index, ev) => {
    if (!a || !b || b < a) return;
    const days = Math.round((b - a) / 86400000) + 1;
    if (days < 5 || days > 400) return;
    const ctx = text.slice(Math.max(0, index - 60), index).toLowerCase();
    ranges.push({ a, b, days, labelled: /per[íi]odo|fatura[çc][ãa]o|consumo|de\s*$/.test(ctx), ev });
  };
  const rangeRe = /(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\s*(?:a|até|ate|-|–|—|to)\s*(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/gi;
  for (const r of text.matchAll(rangeRe)) addRange(parseDate(r[1], r[2], r[3]), parseDate(r[4], r[5], r[6]), r.index, r[0]);
  const MON = "jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez";
  const monRe = new RegExp(String.raw`(\d{1,2})\s+(?:de\s+)?(${MON})[a-zç]*\.?(?:\s+(?:de\s+)?(\d{4}))?\s*(?:a|até|ate|-|–|—)\s*(\d{1,2})\s+(?:de\s+)?(${MON})[a-zç]*\.?\s+(?:de\s+)?(\d{4})`, "gi");
  const monNum = (x) => MON.split("|").indexOf(x.toLowerCase().slice(0, 3)) + 1;
  for (const r of text.matchAll(monRe)) {
    const m1 = monNum(r[2]), m2 = monNum(r[5]), y2 = Number(r[6]);
    const y1 = r[3] ? Number(r[3]) : (m1 > m2 ? y2 - 1 : y2);
    addRange(parseDate(r[1], m1, String(y1)), parseDate(r[4], m2, String(y2)), r.index, r[0]);
  }
  const range = ranges.find((r) => r.labelled) || ranges.sort((x, y) => y.days - x.days)[0];
  if (range) {
    set("periodStart", iso(range.a), range.labelled ? "alta" : "média", range.ev);
    set("periodEnd", iso(range.b), range.labelled ? "alta" : "média", range.ev);
    set("days", range.days, range.labelled ? "alta" : "média", range.ev);
  } else if ((m = /(\d{1,3})\s*dias/i.exec(text))) {
    const d = Number(m[1]);
    if (d >= 5 && d <= 400) set("days", d, "média", m[0]);
  }

  // --- Linhas de energia e de potência. Formatos suportados:
  //   "Energia Vazio 100 kWh 0,1102 €/kWh 11,02 €"            (preço com unidade)
  //   "19 set a 18 out 2026 125 kWh 0,1671 € 20,89 € 16,71 €" (quantidade × preço = valor … total, ex. EDP)
  //   "Termo de potência 30 dias 0,2891 €/dia" ou "30 dias 0,2891 € 8,67 € 6,94 €"
  // Quando a linha tem um total após desconto, usa-se o preço efetivo (total ÷ quantidade).
  const energy = {}; // label -> {kwh, cost}
  const tar = {};
  const discounts = [];
  const NOT_UNIT = String.raw`(?![^\d\s]{0,2}\s*\/)`;
  const priceRe = new RegExp(String.raw`(\d+[.,]\d{3,6})\s*(?:€|eur)?[^\d\s/]{0,2}\s*/\s*kWh`, "i"); // tolera ruído de OCR ("€&/KWh")
  const qtyPriceRe = new RegExp(String.raw`(${QTY})\s*kWh\s+(?:x\s+)?(\d+[.,]\d{3,6})\s*€${NOT_UNIT}`, "i");
  const qtyRe = new RegExp(String.raw`(${QTY})\s*kWh(?!\s*\))`, "gi");
  const dayPriceRe = new RegExp(String.raw`(\d{1,3})\s*dias\s+(?:x\s+)?(\d+[.,]\d{3,6})\s*€${NOT_UNIT}`, "i");
  const eurAmounts = (str) => [...str.matchAll(/(\(?)\s*(-?\d{1,3}(?:[ .]\d{3})*,\d{2})\s*€/g)].filter((x) => !x[1]).map((x) => toNumber(x[2]));
  /** Preço efetivo quando a linha mostra valor bruto e total após desconto. */
  const effective = (qty, price, rest) => {
    const am = eurAmounts(rest);
    if (qty && am.length >= 2) {
      const value = am[0], total = am[am.length - 1];
      if (Math.abs(value - qty * price) <= Math.max(0.03, value * 0.01) && total > 0 && total < value - 0.005) {
        discounts.push(1 - total / value);
        return total / qty;
      }
    }
    return price;
  };
  const powers = [];
  let powerEv = null;
  lines.forEach((line, i) => {
    const lower = line.toLowerCase();
    const prev = (lines[i - 1] || "").toLowerCase();
    if (/\(\s*\d+[.,]\d{3,6}\s*€\s*x/i.test(line)) return; // fórmulas explicativas "(0,0607 € x 125kWh)"
    if (!inMode(i)) return;
    const isTax = /\b[1il|]ec\b|\bisp\b|imposto|audiovisual|dgeg|taxa|subsolo/.test(lower);
    const isTar = /acesso|redes|\btar\b/.test(lower);

    // Potência
    if (!isTax && !isTar && /pot[êe]ncia|termo\s+fixo|\btf\b|\bfixo\b/.test(lower + " " + prev)) {
      let pm = /(\d+[.,]\d{3,6})\s*(?:€|eur)?[^\d\s/]{0,2}\s*\/\s*dia/i.exec(line);
      let days = null, price = null, restFrom = 0;
      if (pm) { price = toNumber(pm[1]); restFrom = pm.index + pm[0].length; const d = /(\d{1,3})\s*dias/i.exec(line); days = d ? Number(d[1]) : null; }
      else if ((pm = dayPriceRe.exec(line))) { days = Number(pm[1]); price = toNumber(pm[2]); restFrom = pm.index + pm[0].length; }
      if (price > 0 && price < 5) {
        powers.push({ days: days || 1, price: effective(days, price, line.slice(restFrom)) });
        powerEv ||= line;
        return;
      }
    }

    // Energia
    let qty = null, price = null, restFrom = 0;
    let pm = priceRe.exec(line);
    if (pm) {
      price = toNumber(pm[1]); restFrom = pm.index + pm[0].length;
      for (const q of line.matchAll(qtyRe)) {
        if (line.slice(Math.max(0, q.index - 2), q.index).includes("/")) continue;
        if (line.slice(q.index + q[0].length, q.index + q[0].length + 1) === "/") continue;
        const v = toNumber(q[1]);
        if (v != null && v !== price) { qty = v; break; }
      }
    } else if ((pm = qtyPriceRe.exec(line))) {
      qty = toNumber(pm[1]); price = toNumber(pm[2]); restFrom = pm.index + pm[0].length;
    } else return;
    if (isTax) return;
    if (!(price >= 0.03 && price < 2)) return; // exclui IEC (0,001 €/kWh) e afins mal lidos por OCR
    price = effective(qty, price, line.slice(restFrom));
    const label = periodLabel(line + " " + (/(vazio|ponta|cheias|simples)/i.test(line) ? "" : lines[i - 1] || ""));
    const bucket = isTar ? tar : energy;
    const b = (bucket[label] ||= { kwh: 0, cost: 0, n: 0, ev: line });
    b.n++;
    if (qty != null) { b.kwh += qty; b.cost += qty * price; } else if (!b.kwh) { b.cost = price; }
  });

  const labels = Object.keys(energy);
  let metering = 1;
  if (labels.includes("p") || labels.includes("c")) metering = 3;
  else if (labels.includes("fv") || labels.includes("v")) metering = 2;
  else if (labels.length) metering = 1;
  else if (/tri[\s-]?hor[áa]ri/i.test(text)) metering = 3;
  else if (/bi[\s-]?hor[áa]ri/i.test(text)) metering = 2;
  if (energyMode === "ele") set("metering", metering, labels.length ? "alta" : /hor[áa]ri/i.test(text) ? "média" : "baixa");

  const order = metering === 3 ? ["p", "c", "v"] : metering === 2 ? ["fv", "v"] : ["s"];
  const priceOf = (b) => (b ? (b.kwh ? b.cost / b.kwh : b.cost) : null);
  const prices = order.map((k) => {
    let p = priceOf(energy[k] || (metering === 1 ? energy[labels[0]] : null));
    const t = priceOf(tar[k]);
    if (p != null && t != null) p += t; // faturas que separam energia e acesso às redes
    return p != null ? Math.round(p * 10000) / 10000 : null;
  });
  if (prices.some((p) => p != null)) set("energyPrices", prices, prices.every((p) => p != null) ? "alta" : "média", (energy[order[0]] || {}).ev);
  const kwhs = order.map((k) => (energy[k]?.kwh ? Math.round(energy[k].kwh) : null));
  if (kwhs.every((k) => k != null)) set("kwhByPeriod", kwhs, "alta", (energy[order[0]] || {}).ev);
  if (powers.length) {
    const d = powers.reduce((a, x) => a + x.days, 0);
    set("powerPrice", Math.round((powers.reduce((a, x) => a + x.days * x.price, 0) / d) * 10000) / 10000, "alta", powerEv);
  }
  if (discounts.length) fields.discountPct = Math.round(Math.max(...discounts) * 100);

  // --- Consumo total: o faturado (soma das linhas de energia) tem prioridade sobre textos explicativos
  if (fields.kwhByPeriod) set("kwhTotal", fields.kwhByPeriod.reduce((a, b) => a + b, 0), "alta");
  else if ((m = new RegExp(String.raw`(?:consumo\s+total|total\s+de\s+consumo|energia\s+consumida|consumo)[^\d\n]{0,40}(${NUM})\s*kWh`, "i").exec(text))) {
    set("kwhTotal", Math.round(toNumber(m[1])), "média", m[0]);
  }

  // --- Gás natural: escalão, m3, fator de conversão, TOS
  if (energyMode === "gas") {
    if ((m = /escal[ãa]o(?:\s+de\s+consumo)?\s*:?\s*(\d)\b/i.exec(text)) && +m[1] >= 1 && +m[1] <= 4) set("escalao", Number(m[1]), "alta", m[0]);
    else if ((m = /\b([1-4])\.?\s*[ºo°]?\s*escal[ãa]o/i.exec(text))) set("escalao", Number(m[1]), "alta", m[0]);
    if ((m = /(\d{1,2}[.,]\d{2,5})\s*kWh\s*\/\s*m\s?[3³]/i.exec(text)) || (m = /fator\s+de\s+convers[ãa]o[^\d]{0,30}(\d{1,2}[.,]\d+)/i.exec(text))) {
      const f = toNumber(m[1]);
      if (f > 8 && f < 14) set("kwhPerM3", f, "alta", m[0]);
    }
    const m3 = lines.map((l, i) => (inMode(i) ? new RegExp(String.raw`(${QTY})\s*m\s?[3³](?![\/\w])`, "i").exec(l) : null)).find(Boolean);
    if (m3) { const v = toNumber(m3[1]); if (v > 0 && v < 20000) set("m3", v, "média", m3[0]); }
    if (!fields.kwhTotal && fields.m3 && fields.kwhPerM3) set("kwhTotal", Math.round(fields.m3 * fields.kwhPerM3), "média");
    let tos = 0, tosEv = null;
    lines.forEach((l, i) => {
      if (!inMode(i) || !/subsolo|\bTOS\b/i.test(l)) return;
      const am = eurAmounts(l);
      if (am.length) { tos += am[am.length - 1]; tosEv ||= l; }
    });
    if (tos > 0 && tos < 100) set("tos", Math.round(tos * 100) / 100, "alta", tosEv);
  }

  // --- Consumo medido por período (contadores bi/tri-horários mesmo em tarifa simples)
  const measured = {};
  for (const r of text.matchAll(new RegExp(String.raw`(${QTY})\s*kWh[^.;\n]{0,30}?\bem\s+(fora\s+de\s+vazio|vazio|ponta|cheias)`, "gi"))) {
    const k = r[2].toLowerCase().startsWith("fora") ? "foraVazio" : r[2].toLowerCase();
    measured[k] ??= toNumber(r[1]);
  }
  if (Object.keys(measured).length >= 2) fields.measuredByPeriod = measured;

  // --- Total faturado (pode estar na linha seguinte: "Quanto tenho a pagar?" … "28,64 €")
  const totalPatterns = [
    String.raw`(?:total\s+a\s+pagar|valor\s+a\s+pagar|montante\s+a\s+pagar|total\s+da\s+fatura|total\s+fatura)[^\d\n]{0,40}(${NUM})\s*€?`,
    String.raw`\ba\s+pagar\??[^\d]{0,30}?(\d{1,4}(?:[ .]\d{3})*,\d{2})\s*€`,
    String.raw`valor\s+total[^\d\n]{0,40}(${NUM})\s*€?`,
  ];
  for (const pat of totalPatterns) {
    if ((m = new RegExp(pat, "i").exec(text))) { set("totalAmount", toNumber(m[1]), "alta", m[0]); break; }
  }

  // --- IVA nos preços? (faturas mostram por vezes preços c/ IVA)
  if (/pre[çc]os?\s+(?:unit[áa]rios?\s+)?(?:s\/|sem)\s*iva/i.test(text)) fields.pricesIncludeVat = false;
  else if (/pre[çc]os?\s+(?:unit[áa]rios?\s+)?(?:c\/|com)\s*iva/i.test(text)) fields.pricesIncludeVat = true;

  const found = Object.keys(fields).filter((k) => !["pricesIncludeVat", "discountPct", "measuredByPeriod", "energyType", "dual"].includes(k)).length;
  return { fields, confidence, evidence, found, textLength: text.length, hasEle, hasGas };
}
