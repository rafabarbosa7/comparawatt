// Fonte oficial: dados abertos do Simulador de Preços de Energia da ERSE.
//
// Os comercializadores são legalmente obrigados a comunicar à ERSE as suas ofertas comerciais
// (trimestralmente e sempre que se alteram). A ERSE publica-as num ZIP com dois CSV:
//   csv/CondComerciais.csv  — condições comerciais (1 linha por oferta)
//   csv/Precos_ELEGN.csv    — preços (1 linha por oferta × potência × opção horária)
// O caminho do ZIP mais recente está em Settings.json -> csvPath (o nome inclui a data de publicação).
//
// Esquema verificado empiricamente no ficheiro de 30/11/2026 (ver docs/FONTES.md).
import crypto from "node:crypto";
import { unzipSync, strFromU8 } from "fflate";
import { parseCsvObjects, ptNumber, ptDate } from "../collector/csv.js";
import { config } from "../config.js";

export const SOURCE = {
  id: "erse-simulador",
  name: "ERSE — Simulador de Preços de Energia (dados abertos)",
  kind: "official-dataset",
  url: "https://simuladorprecos.erse.pt/",
  description:
    "Ofertas comerciais comunicadas pelos comercializadores à ERSE, publicadas em CSV. Preços sem IVA, incluindo tarifas de acesso às redes.",
};

export const REQUIRED_COND_COLUMNS = [
  "COM", "COD_Proposta", "NomeProposta", "Segmento", "TipoContagem", "Fornecimento", "DuracaoContrato",
  "Data ini", "Data fim", "FiltroContratacao", "Filtrofaturacao", "FiltroPagamento", "FiltroFidelização",
  "FiltroRenovavel_ELE", "FiltroRestrições", "FiltroPrecosIndex_ELE", "FiltroServicosAdic",
];
export const REQUIRED_PRICE_COLUMNS = ["COM", "Pot_Cont", "COD_Proposta", "Contagem", "TF", "TV|TVFV|TVP", "TVV|TVC", "TVVz"];

const MAX_ZIP_BYTES = 40 * 1024 * 1024;

async function fetchWithTimeout(url, { as = "json" } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), config.httpTimeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { "User-Agent": config.userAgent }, redirect: "follow" });
    if (!res.ok) throw new Error(`HTTP ${res.status} ao obter ${url}`);
    if (as === "json") return await res.json();
    const len = Number(res.headers.get("content-length") || 0);
    if (len > MAX_ZIP_BYTES) throw new Error(`Ficheiro demasiado grande (${len} bytes)`);
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > MAX_ZIP_BYTES) throw new Error("Ficheiro demasiado grande");
    return buf;
  } finally {
    clearTimeout(t);
  }
}

/** Garante que só descarregamos da ERSE (evita SSRF caso o Settings.json seja adulterado). */
export function assertTrustedUrl(raw) {
  const u = new URL(raw);
  if (u.protocol !== "https:" || u.hostname !== config.erseAllowedHost) {
    throw new Error(`URL fora da fonte oficial recusado: ${u.hostname}`);
  }
  return u.toString();
}

/** "…/20261130 092621 CSV.zip" -> ISO (hora de Lisboa convertida para UTC). */
export function publishedAtFromPath(p) {
  const m = /(\d{4})(\d{2})(\d{2})\D{1,3}(\d{2})(\d{2})(\d{2})/.exec(decodeURIComponent(p));
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  return lisbonToUtc(y, mo, d, h, mi, s).toISOString();
}

export function lisbonToUtc(y, mo, d, h, mi, s) {
  // Obtém o desfasamento de Europe/Lisbon para essa data (0 no inverno, +1h no verão).
  const guess = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Lisbon", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(guess);
  const g = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const asLisbon = Date.UTC(+g.year, +g.month - 1, +g.day, +g.hour, +g.minute, +g.second);
  return new Date(guess.getTime() - (asLisbon - guess.getTime()));
}

/** Passo 1 (barato): descobre o ZIP atual. */
export async function discover() {
  const settings = await fetchWithTimeout(config.erseSettingsUrl, { as: "json" });
  if (!settings || typeof settings.csvPath !== "string") throw new Error("Settings.json da ERSE sem campo csvPath");
  const url = assertTrustedUrl(settings.csvPath.replace(/ /g, "%20"));
  return { url, publishedAt: publishedAtFromPath(settings.csvPath) };
}

/** Passo 2: descarrega o ZIP. */
export async function download(url) {
  const buf = await fetchWithTimeout(assertTrustedUrl(url), { as: "buffer" });
  return { buf, sha256: crypto.createHash("sha256").update(buf).digest("hex") };
}

const flag = (v) => (String(v).trim().toUpperCase() === "S" ? 1 : 0);
const bits = (v, n) => String(v || "").trim().padEnd(n, "0").slice(0, n).split("").map((c) => c === "1");
const safeUrl = (v) => {
  let s = String(v || "").trim();
  if (!s || s === "NA") return null;
  if (!/^https?:\/\//i.test(s)) {
    if (/^www\.|^[a-z0-9-]+\.[a-z]{2,}/i.test(s)) s = "https://" + s;
    else return null;
  }
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
};
const text = (v, max = 2000) => {
  const s = String(v || "").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};

/**
 * Desconto de boas-vindas. Quando o texto diz "parcelas mensais de X € durante N meses", o valor
 * efetivamente creditado é X × N — usamos o menor dos dois (o valor declarado nem sempre coincide).
 */
export function welcomeCredit(declared, txt) {
  const m = /parcelas?\s+mensa(?:l|is)\s+de\s+(\d+(?:[.,]\d+)?)\s*€[^.]{0,60}?(\d{1,2})\s+(?:primeiros\s+)?meses/i.exec(txt || "")
    || /(\d+(?:[.,]\d+)?)\s*€\s*(?:por|\/)\s*m[êe]s[^.]{0,40}?(\d{1,2})\s+meses/i.exec(txt || "");
  if (declared > 0 && m) {
    const total = ptNumber(m[1]) * Number(m[2]);
    if (total > 0 && total < declared) return { newclient_fixed: total, newclient_note: `${m[1]} €/mês × ${m[2]} meses (declarado: ${declared} €)` };
  }
  return { newclient_fixed: declared, newclient_note: null };
}

/** Passo 3: interpreta o ZIP e devolve dados normalizados. Não grava nada. */
export function parseZip(buf, supplierNames = {}) {
  const files = unzipSync(buf);
  const byName = {};
  for (const [name, data] of Object.entries(files)) {
    byName[name.replace(/\\/g, "/").split("/").pop().toLowerCase()] = data;
  }
  const condRaw = byName["condcomerciais.csv"];
  const priceRaw = byName["precos_elegn.csv"];
  if (!condRaw || !priceRaw) throw new Error("ZIP da ERSE sem CondComerciais.csv ou Precos_ELEGN.csv");
  return parseCsvs(strFromU8(condRaw), strFromU8(priceRaw), supplierNames);
}

export function parseCsvs(condText, priceText, supplierNames = {}) {
  const cond = parseCsvObjects(condText, ";");
  const prices = parseCsvObjects(priceText, ";");
  const missing = [
    ...REQUIRED_COND_COLUMNS.filter((c) => !cond.header.includes(c)).map((c) => `CondComerciais:${c}`),
    ...REQUIRED_PRICE_COLUMNS.filter((c) => !prices.header.includes(c)).map((c) => `Precos_ELEGN:${c}`),
  ];
  const stats = { condRows: cond.records.length, priceRows: prices.records.length, skippedPriceRows: 0, invalidPriceRows: 0 };

  const offers = [];
  const suppliers = new Map();
  for (const r of cond.records) {
    if (!r.COD_Proposta || !r.COM) continue;
    if (r.COM === "U1") continue; // linha "A minha fatura" do simulador (não é uma oferta)
    if (!["ELE", "DUAL", "GN"].includes(r.Fornecimento)) continue; // eletricidade, gás natural e duais
    if (!["Dom", "Tod"].includes(r.Segmento)) continue; // segmento doméstico ou "todos"
    const fat = bits(r.Filtrofaturacao, 2); // [eletrónica, papel]
    const pag = bits(r.FiltroPagamento, 3); // [débito direto, multibanco, numerário/payshop/CTT]
    const con = bits(r.FiltroContratacao, 3); // [eletrónica, presencial, telefónica]
    const supplierWebsite = safeUrl(r.LinkCOM);
    if (!suppliers.has(r.COM)) {
      suppliers.set(r.COM, { code: r.COM, name: supplierNames[r.COM] || r.COM, website: supplierWebsite, known: !!supplierNames[r.COM] });
    }
    offers.push({
      code: r.COD_Proposta,
      supplier_code: r.COM,
      name: text(r.NomeProposta, 200) || r.COD_Proposta,
      segment: r.Segmento,
      supply: r.Fornecimento,
      meterings: String(r.TipoContagem || "").replace(/\D/g, ""),
      duration_months: ptNumber(r.DuracaoContrato),
      valid_from: ptDate(r["Data ini"]),
      valid_to: ptDate(r["Data fim"]),
      indexed: flag(r.FiltroPrecosIndex_ELE),
      renewable: flag(r.FiltroRenovavel_ELE),
      restricted: flag(r["FiltroRestrições"]),
      loyalty: flag(r["FiltroFidelização"]),
      social_tariff: flag(r.FiltroTarifaSocial),
      extra_services: flag(r.FiltroServicosAdic),
      services_cost_vat: ptNumber(r["CustoServicos_c/IVA (€/ano)"]) || 0,
      services_cost_novat: ptNumber(r["CustoServicos_s/IVA (€/ano)"]) || 0,
      dd_required: pag[0] && !pag[1] && !pag[2] ? 1 : 0,
      dd_accepted: pag[0] ? 1 : 0,
      efatura_required: fat[0] && !fat[1] ? 1 : 0,
      paper_available: fat[1] ? 1 : 0,
      contract_online: con[0] ? 1 : 0,
      contract_store: con[1] ? 1 : 0,
      contract_phone: con[2] ? 1 : 0,
      refund_fixed: ptNumber(r["ReembFixo (€/ano)"]) || 0,
      refund_tf_pct: ptNumber(r["ReembTF_ELE (%)"]) || 0,
      refund_tw_pct: ptNumber(r["ReembTW_ELE (%)"]) || 0,
      refund_w: ptNumber(r["ReembW_ELE (€/kWh)"]) || 0,
      ...welcomeCredit(ptNumber(r["DescontNovoCliente_c/IVA (€/ano)"]) || 0, [r.TxTReembolsos, r["DetalheOutrosDesc/benefi"], r.TxTOferta].join(" ")),
      gas_refund_tf_pct: ptNumber(r["ReembTF_GN (%)"]) || 0,
      gas_refund_tw_pct: ptNumber(r["ReembTW_GN (%)"]) || 0,
      gas_refund_w: ptNumber(r["ReembW_GN (€/kWh)"]) || 0,
      gas_newclient_tf_pct: ptNumber(r["Desc. TF_GN (%) - Novo Cliente"]) || 0,
      gas_newclient_tw_pct: ptNumber(r["Desc. TW_GN (%) - Novo Cliente"]) || 0,
      gas_newclient_w: ptNumber(r["Desc. W_GN (€/kWh) - Novo Cliente"]) || 0,
      newclient_tf_pct: ptNumber(r["Desc. TF_ELE (%) - Novo Cliente"]) || 0,
      newclient_tw_pct: ptNumber(r["Desc. TW_ELE (%) - Novo Cliente"]) || 0,
      newclient_w: ptNumber(r["Desc. W_ELE (€/kWh) - Novo Cliente"]) || 0,
      text_offer: text(r.TxTOferta),
      text_erse: text(r.TxTERSE),
      text_price_update: text(r.TxTAtualizaPrecos),
      text_restrictions: text([r.TxTRestricoesAdic, r["Detalhe restrições"]].filter(Boolean).join(" ")),
      text_loyalty: text(r["TxTFidelização"]),
      text_refunds: text([r.TxTReembolsos, r["DetalheOutrosDesc/benefi"]].filter(Boolean).join(" ")),
      text_billing: text([r.TxTFatura, r.TxTPagamento, r.TxTFaturacao].filter(Boolean).join(" · ")),
      link_supplier: supplierWebsite,
      link_offer: safeUrl(r.LinkOfertaCom),
      link_sheet: safeUrl(r.LinkFichaPadrao),
      link_conditions: safeUrl(r.LinkCondicoesGerais),
      link_contract: safeUrl(r.Contrat_Elect),
      phone: text(r.ContactoComercialTel, 60),
    });
  }

  const eligible = new Set(offers.map((o) => o.code));
  const priceMap = new Map();
  for (const r of prices.records) {
    if (!eligible.has(r.COD_Proposta)) continue;
    const power = ptNumber(r.Pot_Cont);
    const metering = Number(r.Contagem);
    if (!power || ![1, 2, 3].includes(metering)) continue; // linhas de gás natural
    const tf = ptNumber(r.TF);
    const e1 = ptNumber(r["TV|TVFV|TVP"]);
    const e2 = ptNumber(r["TVV|TVC"]);
    const e3 = ptNumber(r.TVVz);
    const complete = tf != null && e1 != null && (metering < 2 || e2 != null) && (metering < 3 || e3 != null);
    if (!complete) { stats.skippedPriceRows++; continue; } // ex.: potências não disponíveis nessa oferta
    const key = `${r.COD_Proposta}|${power}|${metering}`;
    if (priceMap.has(key)) continue; // linhas repetidas (escalões de gás na mesma linha)
    priceMap.set(key, {
      offer_code: r.COD_Proposta, power, metering, tf, e1,
      e2: metering >= 2 ? e2 : null, e3: metering >= 3 ? e3 : null,
    });
  }

  // Gás natural: preços por escalão de consumo (TFGN €/dia, TVGN €/kWh). As tarifas reguladas vêm
  // por operador de rede (COD_Proposta "CURLIS", "CURBEI", …) e pertencem à oferta "CUR".
  const gasMap = new Map();
  const curCode = offers.find((o) => o.supplier_code === "CUR")?.code;
  for (const r of prices.records) {
    const escalao = Number(r.Escalao);
    if (![1, 2, 3, 4].includes(escalao)) continue;
    let code = r.COD_Proposta, ord = (r.ORD || "").trim();
    if (!eligible.has(code) && curCode && code.startsWith("CUR")) code = curCode;
    if (!eligible.has(code)) continue;
    const tf = ptNumber(r.TFGN), tv = ptNumber(r.TVGN);
    if (tf == null || tv == null) continue;
    const key = `${code}|${escalao}|${ord}`;
    if (!gasMap.has(key)) gasMap.set(key, { offer_code: code, escalao, ord, tf, tv });
  }
  stats.gasPrices = gasMap.size;

  return { source: SOURCE, offers, prices: [...priceMap.values()], gasPrices: [...gasMap.values()], suppliers: [...suppliers.values()], missingColumns: missing, stats };
}
