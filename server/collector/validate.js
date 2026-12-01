// Validação de um snapshot ANTES de ser publicado. Qualquer erro => snapshot rejeitado,
// os dados anteriores mantêm-se (marcados com a data da última confirmação) e é gerado um alerta.
import { config } from "../config.js";

export function validateSnapshot(parsed, previous = null) {
  const errors = [];
  const warnings = [];
  const { offers, prices, suppliers, missingColumns, stats } = parsed;

  if (missingColumns.length) errors.push(`Colunas obrigatórias em falta: ${missingColumns.join(", ")}`);
  if (offers.length < config.minOffers) errors.push(`Apenas ${offers.length} ofertas de eletricidade (mínimo ${config.minOffers}).`);
  if (suppliers.length < config.minSuppliers) errors.push(`Apenas ${suppliers.length} comercializadores (mínimo ${config.minSuppliers}).`);
  if (!offers.some((o) => o.supplier_code === "TUR")) warnings.push("Tarifa regulada (TUR) ausente do ficheiro.");

  const offerCodes = new Set(offers.map((o) => o.code));
  const withPrices = new Set();
  let outOfRange = 0;
  for (const p of prices) {
    withPrices.add(p.offer_code);
    const energies = [p.e1, p.e2, p.e3].filter((x) => x != null);
    const badEnergy = energies.some((e) => !(e > 0 && e <= 2));
    const badTf = !(p.tf >= 0 && p.tf <= 10);
    if (badEnergy || badTf) outOfRange++;
  }
  if (outOfRange) {
    const share = outOfRange / Math.max(1, prices.length);
    (share > 0.01 ? errors : warnings).push(`${outOfRange} linhas de preço fora do intervalo plausível (energia 0–2 €/kWh, potência 0–10 €/dia).`);
  }
  let gasBad = 0;
  for (const g of parsed.gasPrices || []) { withPrices.add(g.offer_code); if (!(g.tv > 0 && g.tv <= 1 && g.tf >= 0 && g.tf <= 5)) gasBad++; }
  if (gasBad) {
    const share = gasBad / Math.max(1, (parsed.gasPrices || []).length);
    (share > 0.01 ? errors : warnings).push(`${gasBad} preços de gás fora do intervalo plausível (energia 0–1 €/kWh, termo fixo 0–5 €/dia).`);
  }
  const noPrice = [...offerCodes].filter((c) => !withPrices.has(c));
  if (noPrice.length) warnings.push(`${noPrice.length} ofertas sem preços completos de eletricidade (ignoradas no ranking).`);

  // Sanidade: tarifa regulada a 3,45 kVA simples deve existir e ser plausível
  const tur = prices.find((p) => p.offer_code === "TUR" && p.power === 3.45 && p.metering === 1);
  if (tur && !(tur.tf > 0.05 && tur.tf < 1 && tur.e1 > 0.05 && tur.e1 < 0.6)) {
    errors.push(`Preço da tarifa regulada implausível (TF=${tur.tf}, energia=${tur.e1}).`);
  }

  // Proteção contra ficheiros parciais: desaparecimento massivo de ofertas
  if (previous && previous.activeOffers > 0) {
    const removed = previous.activeCodes.filter((c) => !offerCodes.has(c)).length;
    const share = removed / previous.activeOffers;
    if (share > config.maxRemovedShare) {
      errors.push(`${removed} de ${previous.activeOffers} ofertas desapareceram (${Math.round(share * 100)}%) — possível ficheiro incompleto.`);
    } else if (removed) warnings.push(`${removed} ofertas deixaram de constar no ficheiro oficial.`);
  }

  const unknown = suppliers.filter((s) => !s.known).map((s) => s.code);
  if (unknown.length) warnings.push(`Comercializadores sem nome comercial configurado: ${unknown.join(", ")}`);

  return { ok: errors.length === 0, errors, warnings, stats: { ...stats, offers: offers.length, prices: prices.length, gasPrices: (parsed.gasPrices || []).length, suppliers: suppliers.length } };
}
