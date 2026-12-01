// Estatísticas de mercado calculadas a partir dos preços publicados (perfil de referência).
import { offersWithPrices, gasOffersWithPrices } from "../repo.js";
import { computeBill, computeGasBill, median, REFERENCE_PROFILE, GAS_REFERENCE_PROFILE } from "../../shared/engine.js";

export function computeMarketStats(db, reg, date) {
  const p = REFERENCE_PROFILE;
  const all = offersWithPrices(db, { power: p.power, metering: p.metering, date });
  const publicOffers = all.filter((o) => o.supply === "ELE" && !o.restricted);
  const costs = publicOffers.map((o) => ({ o, bill: computeBill(o.price, p, reg, o) })).sort((a, b) => a.bill.total - b.bill.total);
  const tur = all.find((o) => o.supplier_code === "TUR");
  const turBill = tur ? computeBill(tur.price, p, reg, tur) : null;
  const best = costs[0];
  const bySupplier = {};
  for (const c of costs) if (!bySupplier[c.o.supplier_code]) bySupplier[c.o.supplier_code] = { cost: c.bill.total, e1: c.o.price.e1, tf: c.o.price.tf, offer: c.o.code };

  // Gás natural (perfil de referência ERSE: 3407 kWh/ano, 2.º escalão)
  const gp = GAS_REFERENCE_PROFILE;
  const gasAll = gasOffersWithPrices(db, { escalao: gp.escalao, date });
  const gasPublic = gasAll.filter((o) => o.supply === "GN" && !o.restricted && o.segment !== "Ndom");
  const gasCosts = gasPublic.map((o) => ({ o, bill: computeGasBill(o.price, gp, reg, o) })).sort((a, b) => a.bill.total - b.bill.total);
  const cur = gasAll.find((o) => o.supplier_code === "CUR");
  const gasBySupplier = {};
  for (const c of gasCosts) if (!gasBySupplier[c.o.supplier_code]) gasBySupplier[c.o.supplier_code] = { cost: c.bill.total, tv: c.o.price.tv, tf: c.o.price.tf, offer: c.o.code };
  const gas = {
    profile: gp, offers: gasPublic.length,
    bestCost: gasCosts[0]?.bill.total ?? null, bestOffer: gasCosts[0] ? { code: gasCosts[0].o.code, supplier: gasCosts[0].o.supplier_code } : null,
    medianCost: median(gasCosts.map((c) => c.bill.total)),
    regulatedCost: cur ? computeGasBill(cur.price, gp, reg, cur).total : null,
    minEnergy: gasPublic.length ? Math.min(...gasPublic.map((o) => o.price.tv)) : null,
    medianEnergy: median(gasPublic.map((o) => o.price.tv)),
    bySupplier: gasBySupplier,
  };

  const totals = db.prepare("SELECT COUNT(*) n, COUNT(DISTINCT supplier_code) s, SUM(renewable) r, SUM(indexed) i FROM offers WHERE status='active' AND supply != 'GN' AND (valid_from IS NULL OR valid_from <= ?) AND (valid_to IS NULL OR valid_to >= ?)").get(date, date);
  return {
    date,
    profile: p,
    activeOffers: totals.n,
    suppliers: totals.s,
    renewableShare: totals.n ? totals.r / totals.n : 0,
    indexedShare: totals.n ? totals.i / totals.n : 0,
    publicOffersRef: publicOffers.length,
    bestCost: best?.bill.total ?? null,
    bestOffer: best ? { code: best.o.code, supplier: best.o.supplier_code } : null,
    medianCost: median(costs.map((c) => c.bill.total)),
    turCost: turBill?.total ?? null,
    minEnergy: Math.min(...publicOffers.map((o) => o.price.e1)),
    medianEnergy: median(publicOffers.map((o) => o.price.e1)),
    medianPowerTerm: median(publicOffers.map((o) => o.price.tf)),
    turEnergy: tur?.price.e1 ?? null,
    turPowerTerm: tur?.price.tf ?? null,
    bySupplier,
    gas,
  };
}
