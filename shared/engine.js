// Motor de cálculo partilhado (browser + servidor). Sem dependências.
//
// Convenções de preço (iguais às da ERSE):
//   tf  = termo de potência, €/dia sem IVA (já inclui a tarifa de acesso às redes)
//   Simples:      e1 = €/kWh
//   Bi-horária:   e1 = Fora de vazio, e2 = Vazio
//   Tri-horária:  e1 = Ponta, e2 = Cheias, e3 = Vazio

export const POWER_LEVELS = [1.15, 2.3, 3.45, 4.6, 5.75, 6.9, 10.35, 13.8, 17.25, 20.7, 27.6, 34.5, 41.4];
export const METERING_LABELS = { 1: "Simples", 2: "Bi-horária", 3: "Tri-horária" };
export const PERIOD_LABELS = { 1: ["Simples"], 2: ["Fora de vazio", "Vazio"], 3: ["Ponta", "Cheias", "Vazio"] };
export const DEFAULT_SHARES = { vazio: 0.4, ponta: 0.2 };
/** Perfil de referência usado no painel (o mesmo consumo anual por omissão do simulador da ERSE para 3,45 kVA). */
export const REFERENCE_PROFILE = { power: 3.45, metering: 1, kwh: 1900, days: 365, shares: DEFAULT_SHARES };

const round2 = (n) => Math.round(n * 100) / 100;
const clamp01 = (n) => Math.min(1, Math.max(0, Number(n) || 0));

/** Arredonda uma potência lida (ex. "6.90") para o escalão normalizado mais próximo. */
export function snapPower(kva) {
  const n = Number(kva);
  if (!Number.isFinite(n) || n <= 0) return null;
  return POWER_LEVELS.reduce((best, p) => (Math.abs(p - n) < Math.abs(best - n) ? p : best), POWER_LEVELS[0]);
}

/** Reparte o consumo pelos períodos horários. */
export function splitKwh(kwh, metering, shares = DEFAULT_SHARES) {
  const total = Math.max(0, Number(kwh) || 0);
  if (metering === 2) {
    const v = clamp01(shares.vazio);
    return [total * (1 - v), total * v];
  }
  if (metering === 3) {
    const v = clamp01(shares.vazio);
    const p = Math.min(clamp01(shares.ponta), 1 - v);
    return [total * p, total * (1 - p - v), total * v];
  }
  return [total];
}

/**
 * Calcula a fatura para um período.
 * @param price   {tf, e1, e2, e3}
 * @param profile {power, metering, kwh, days, shares, kwhByPeriod?, largeFamily?, includeCav?}
 * @param reg     parâmetros regulatórios (data/regulatory/AAAA.json)
 * @param offer   condições da oferta (descontos, reembolsos, serviços) — opcional
 * @param opts    {applyRefunds, applyNewClient, includeServices}
 */
export function computeBill(price, profile, reg, offer = null, opts = {}) {
  const { applyRefunds = true, applyNewClient = true, includeServices = true } = opts;
  const days = Math.max(1, Number(profile.days) || 365);
  const metering = Number(profile.metering) || 1;
  const kwhByPeriod = profile.kwhByPeriod && profile.kwhByPeriod.length === metering
    ? profile.kwhByPeriod.map((x) => Math.max(0, Number(x) || 0))
    : splitKwh(profile.kwh, metering, profile.shares || DEFAULT_SHARES);
  const kwh = kwhByPeriod.reduce((a, b) => a + b, 0);
  const energyPrices = [price.e1, price.e2, price.e3].slice(0, metering).map((x) => Number(x) || 0);
  const tf = Number(price.tf) || 0;
  const power = Number(profile.power);
  const yearFrac = days / 365;

  // Componentes sem IVA
  const powerGross = tf * days;
  const energyGross = kwhByPeriod.reduce((s, k, i) => s + k * energyPrices[i], 0);

  // Descontos percentuais / por kWh declarados à ERSE (frações: 0,02 = 2 %)
  let tfPct = 0, twPct = 0, wDisc = 0, fixedCredits = 0;
  // Descontos de boas-vindas não se aplicam a quem já é cliente do mesmo comercializador
  const isExisting = offer && opts.currentSupplier && offer.supplier_code === opts.currentSupplier;
  if (offer && applyRefunds) {
    tfPct += Number(offer.refund_tf_pct) || 0;
    twPct += Number(offer.refund_tw_pct) || 0;
    wDisc += Number(offer.refund_w) || 0;
    fixedCredits += (Number(offer.refund_fixed) || 0) * yearFrac;
  }
  if (offer && applyNewClient && !isExisting) {
    tfPct += Number(offer.newclient_tf_pct) || 0;
    twPct += Number(offer.newclient_tw_pct) || 0;
    wDisc += Number(offer.newclient_w) || 0;
    fixedCredits += (Number(offer.newclient_fixed) || 0) * yearFrac;
  }
  tfPct = clamp01(tfPct); twPct = clamp01(twPct);
  const powerNet = powerGross * (1 - tfPct);
  const energyNet = Math.max(0, energyGross * (1 - twPct) - wDisc * kwh);

  // Impostos e taxas
  const annualKwh = kwh * (365 / days);
  const months = days * 12 / 365;
  const iec = kwh * reg.iecEurKwh;
  const dgeg = reg.dgegEurMonth * months;
  const includeCav = profile.includeCav !== false && annualKwh >= (reg.cavExemptBelowAnnualKwh || 0);
  const cav = includeCav ? reg.cavEurMonth * months : 0;

  // IVA (regras ERSExplica / Lei 38/2024)
  const v = reg.vat;
  let powerReducedBase = 0;
  if (power <= v.reducedPowerTermMaxPowerKva) {
    const tar = reg.tarPowerEurDay?.[String(power)];
    if (tar != null) powerReducedBase = Math.min(tar, tf) * days * (1 - tfPct);
  }
  let energyReducedShare = 0;
  if (power <= v.reducedEnergyMaxPowerKva && kwh > 0) {
    const limit = (profile.largeFamily ? v.reducedKwhPer30DaysLargeFamily : v.reducedKwhPer30Days) * days / 30;
    energyReducedShare = Math.min(kwh, limit) / kwh;
  }
  const reducedBase = powerReducedBase + energyNet * energyReducedShare + cav;
  const normalBase = (powerNet - powerReducedBase) + energyNet * (1 - energyReducedShare) + iec + dgeg;
  const vatReduced = reducedBase * v.reduced;
  const vatNormal = normalBase * v.normal;

  const services = offer && includeServices ? (Number(offer.services_cost_vat) || 0) * yearFrac : 0;
  const totalNoVat = powerNet + energyNet + iec + dgeg + cav;
  const total = totalNoVat + vatReduced + vatNormal + services - fixedCredits;

  return {
    days, kwh: round2(kwh), kwhByPeriod: kwhByPeriod.map(round2),
    powerNet: round2(powerNet), energyNet: round2(energyNet),
    discounts: round2((powerGross - powerNet) + (energyGross - energyNet)),
    iec: round2(iec), dgeg: round2(dgeg), cav: round2(cav),
    vatReduced: round2(vatReduced), vatNormal: round2(vatNormal), vat: round2(vatReduced + vatNormal),
    services: round2(services), fixedCredits: round2(fixedCredits),
    totalNoVat: round2(totalNoVat),
    total: round2(total),
    perMonth: round2(total / months),
  };
}

/**
 * Ordena ofertas para um perfil anual.
 * @param offers [{...offer, price:{tf,e1,e2,e3}}]
 * @param current opcional {price} — contrato atual
 */
export function rankOffers(offers, profile, reg, opts = {}, current = null) {
  const annual = { ...profile, days: 365, kwh: annualKwh(profile) , kwhByPeriod: null };
  const currentBill = current ? computeBill(current.price, annual, reg, null, opts) : null;
  let rows = offers.map((o) => {
    const bill = computeBill(o.price, annual, reg, o, opts);
    return { offer: o, bill, diff: currentBill ? round2(bill.total - currentBill.total) : null };
  });
  rows.sort((a, b) => a.bill.total - b.bill.total);
  if (opts.bestPerSupplier) {
    const seen = new Set();
    rows = rows.filter((r) => (seen.has(r.offer.supplier_code) ? false : seen.add(r.offer.supplier_code)));
  }
  return { rows, currentBill, annualProfile: annual };
}

/** Converte o consumo do período faturado em consumo anual. */
export function annualKwh(profile) {
  const days = Math.max(1, Number(profile.days) || 365);
  return (Number(profile.kwh) || 0) * 365 / days;
}

export function median(arr) {
  const a = arr.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** Oferta está em vigor numa data (aaaa-mm-dd)? */
export function isOfferValidOn(offer, isoDate) {
  if (offer.valid_from && offer.valid_from > isoDate) return false;
  if (offer.valid_to && offer.valid_to < isoDate) return false;
  return true;
}

/* ===================================================================== Gás natural
   Preços ERSE: tf = termo fixo €/dia, tv = energia €/kWh (sem IVA), por escalão de consumo. */
export const GAS_REFERENCE_PROFILE = { kwh: 3407, days: 365, escalao: 2 };

/** Escalão (1–4) a partir do consumo anual em kWh. */
export function gasEscalao(annualKwh, reg) {
  const m3 = (Number(annualKwh) || 0) / (reg.gas?.kwhPerM3 || 11.67);
  const lim = reg.gas?.escaloesM3 || [220, 500, 1000, 10000];
  const i = lim.findIndex((x) => m3 <= x);
  return i === -1 ? 4 : i + 1;
}

/**
 * @param price   {tf, tv}
 * @param profile {kwh, days, tos?}  tos = taxa de ocupação do subsolo no período (€ sem IVA)
 */
export function computeGasBill(price, profile, reg, offer = null, opts = {}) {
  const { applyRefunds = true, applyNewClient = true, includeServices = true } = opts;
  const g = reg.gas;
  const days = Math.max(1, Number(profile.days) || 365);
  const kwh = Math.max(0, Number(profile.kwh) || 0);
  const yearFrac = days / 365;
  const powerGross = (Number(price.tf) || 0) * days;
  const energyGross = kwh * (Number(price.tv) || 0);
  const isExisting = offer && opts.currentSupplier && offer.supplier_code === opts.currentSupplier;
  let tfPct = 0, twPct = 0, wDisc = 0, fixedCredits = 0;
  if (offer && applyRefunds) {
    tfPct += Number(offer.gas_refund_tf_pct) || 0; twPct += Number(offer.gas_refund_tw_pct) || 0; wDisc += Number(offer.gas_refund_w) || 0;
    if (offer.supply === "GN") fixedCredits += (Number(offer.refund_fixed) || 0) * yearFrac;
  }
  if (offer && applyNewClient && !isExisting) {
    tfPct += Number(offer.gas_newclient_tf_pct) || 0; twPct += Number(offer.gas_newclient_tw_pct) || 0; wDisc += Number(offer.gas_newclient_w) || 0;
    if (offer.supply === "GN") fixedCredits += (Number(offer.newclient_fixed) || 0) * yearFrac;
  }
  tfPct = clamp01(tfPct); twPct = clamp01(twPct);
  const powerNet = powerGross * (1 - tfPct);
  const energyNet = Math.max(0, energyGross * (1 - twPct) - wDisc * kwh);
  const isp = kwh * g.ispEurKwh;
  const tos = Math.max(0, Number(profile.tos) || 0);
  const totalNoVat = powerNet + energyNet + isp + tos;
  const vat = totalNoVat * g.vat;
  const services = offer && includeServices && offer.supply === "GN" ? (Number(offer.services_cost_vat) || 0) * yearFrac : 0;
  const total = totalNoVat + vat + services - fixedCredits;
  const months = days * 12 / 365;
  return {
    days, kwh: round2(kwh), powerNet: round2(powerNet), energyNet: round2(energyNet),
    discounts: round2((powerGross - powerNet) + (energyGross - energyNet)),
    isp: round2(isp), tos: round2(tos), vat: round2(vat), vatNormal: round2(vat), vatReduced: 0,
    services: round2(services), fixedCredits: round2(fixedCredits),
    totalNoVat: round2(totalNoVat), total: round2(total), perMonth: round2(total / months),
  };
}

export function rankGasOffers(offers, profile, reg, opts = {}, current = null) {
  const annual = { ...profile, days: 365, kwh: annualKwh(profile), tos: (Number(profile.tos) || 0) * 365 / Math.max(1, Number(profile.days) || 365) };
  const currentBill = current ? computeGasBill(current.price, annual, reg, null, opts) : null;
  let rows = offers.map((o) => {
    const bill = computeGasBill(o.price, annual, reg, o, opts);
    return { offer: o, bill, diff: currentBill ? round2(bill.total - currentBill.total) : null };
  });
  rows.sort((a, b) => a.bill.total - b.bill.total);
  if (opts.bestPerSupplier) {
    const seen = new Set();
    rows = rows.filter((r) => (seen.has(r.offer.supplier_code) ? false : seen.add(r.offer.supplier_code)));
  }
  return { rows, currentBill, annualProfile: annual };
}
