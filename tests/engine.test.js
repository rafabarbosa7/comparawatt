import { test } from "node:test";
import assert from "node:assert/strict";
import { computeBill, splitKwh, snapPower, rankOffers, computeGasBill, gasEscalao, rankGasOffers } from "../shared/engine.js";
import { regulatoryFor } from "../server/regulatory.js";

const reg = regulatoryFor("2026-06-01");

test("tarifa regulada 3,45 kVA, 1900 kWh/ano — valor verificado à mão", () => {
  // Potência 0,1917×365 = 69,97; energia 1900×0,1711 = 325,09; IEC 1,90; DGEG 0,84; CAV 34,20
  // IVA 6%: TAR fixa 0,1718×365 = 62,71 + energia (1900 < 2433 kWh) + CAV = 421,99 -> 25,32
  // IVA 23%: (69,97-62,71) + 1,90 + 0,84 = 10,00 -> 2,30
  const b = computeBill({ tf: 0.1917, e1: 0.1711 }, { power: 3.45, metering: 1, kwh: 1900, days: 365 }, reg);
  assert.equal(b.totalNoVat, 432);
  assert.equal(b.vatReduced, 25.32);
  assert.equal(b.vatNormal, 2.3);
  assert.equal(b.total, 459.62);
});

test("acima de 6,9 kVA todo o IVA é 23%", () => {
  const b = computeBill({ tf: 0.5, e1: 0.17 }, { power: 10.35, metering: 1, kwh: 3000, days: 365 }, reg);
  assert.equal(b.vatReduced, Math.round(b.cav * 0.06 * 100) / 100);
});

test("limite de 200 kWh/30 dias a 6% é proporcional (e 300 para famílias numerosas)", () => {
  const p = { power: 6.9, metering: 1, kwh: 400, days: 30 };
  const a = computeBill({ tf: 0.3, e1: 0.2 }, p, reg);
  const f = computeBill({ tf: 0.3, e1: 0.2 }, { ...p, largeFamily: true }, reg);
  // metade da energia (200 de 400 kWh) a 6% vs. 3/4 (300) na família numerosa
  assert.ok(f.total < a.total);
  assert.equal(Math.round((a.total - f.total) * 100) / 100, Math.round(100 * 0.2 * (0.23 - 0.06) * 100) / 100);
});

test("contribuição audiovisual isenta abaixo de 400 kWh/ano ou se desativada", () => {
  assert.equal(computeBill({ tf: 0.2, e1: 0.15 }, { power: 3.45, metering: 1, kwh: 300, days: 365 }, reg).cav, 0);
  assert.equal(computeBill({ tf: 0.2, e1: 0.15 }, { power: 3.45, metering: 1, kwh: 3000, days: 365, includeCav: false }, reg).cav, 0);
});

test("descontos e reembolsos declarados são aplicados e podem ser desligados", () => {
  const offer = { refund_fixed: 14.76, refund_tw_pct: 0.1, newclient_fixed: 49.2 };
  const p = { power: 3.45, metering: 1, kwh: 2000, days: 365 };
  const full = computeBill({ tf: 0.3, e1: 0.15 }, p, reg, offer);
  const none = computeBill({ tf: 0.3, e1: 0.15 }, p, reg, offer, { applyRefunds: false, applyNewClient: false });
  assert.ok(full.total < none.total - 60);
  assert.equal(full.fixedCredits, 63.96);
});

test("bi-horário reparte consumo e usa os dois preços", () => {
  assert.deepEqual(splitKwh(100, 2, { vazio: 0.4 }), [60, 40]);
  const b = computeBill({ tf: 0.2, e1: 0.2, e2: 0.1 }, { power: 3.45, metering: 2, kwh: 100, days: 30, shares: { vazio: 0.4 } }, reg);
  assert.equal(b.energyNet, 16);
});

test("snapPower e ranking", () => {
  assert.equal(snapPower("6.90"), 6.9);
  assert.equal(snapPower(3.4), 3.45);
  const offers = [
    { code: "a", supplier_code: "X", price: { tf: 0.3, e1: 0.2 } },
    { code: "b", supplier_code: "X", price: { tf: 0.3, e1: 0.15 } },
    { code: "c", supplier_code: "Y", price: { tf: 0.3, e1: 0.17 } },
  ];
  const r = rankOffers(offers, { power: 3.45, metering: 1, kwh: 150, days: 30 }, reg, { bestPerSupplier: true }, { price: { tf: 0.3, e1: 0.19 } });
  assert.deepEqual(r.rows.map((x) => x.offer.code), ["b", "c"]);
  assert.ok(r.rows[0].diff < 0);
  assert.equal(Math.round(r.annualProfile.kwh), 1825);
});

test("já cliente do mesmo comercializador: sem desconto de boas-vindas", () => {
  const offer = { supplier_code: "EDPC", newclient_fixed: 50 };
  const p = { power: 3.45, metering: 1, kwh: 1500, days: 365 };
  const novo = computeBill({ tf: 0.2891, e1: 0.1671 }, p, reg, offer);
  const cliente = computeBill({ tf: 0.2891, e1: 0.1671 }, p, reg, offer, { currentSupplier: "EDPC" });
  assert.equal(Math.round((cliente.total - novo.total) * 100) / 100, 50);
});

test("gás: reproduz as faturas-tipo oficiais da ERSE (out. 2026) com ±0,5%", () => {
  const e1 = computeGasBill({ tf: 0.0959, tv: 0.0688 }, { kwh: 1610, days: 365 }, reg);
  const e2 = computeGasBill({ tf: 0.1378, tv: 0.0639 }, { kwh: 3407, days: 365 }, reg);
  assert.ok(Math.abs(e1.perMonth - 17.38) / 17.38 < 0.005, `1.º escalão ${e1.perMonth}`);
  assert.ok(Math.abs(e2.perMonth - 32.53) / 32.53 < 0.005, `2.º escalão ${e2.perMonth}`);
  assert.equal(gasEscalao(1610, reg), 1);
  assert.equal(gasEscalao(3407, reg), 2);
  assert.equal(gasEscalao(9000, reg), 3);
  assert.equal(gasEscalao(20000, reg), 4);
});

test("gás: ranking, TOS e créditos só em ofertas de gás", () => {
  const offers = [
    { code: "a", supplier_code: "X", supply: "GN", newclient_fixed: 30, price: { tf: 0.12, tv: 0.07 } },
    { code: "b", supplier_code: "Y", supply: "DUAL", newclient_fixed: 30, price: { tf: 0.12, tv: 0.07 } },
  ];
  const r = rankGasOffers(offers, { kwh: 300, days: 30, tos: 1 }, reg);
  assert.equal(r.rows[0].offer.code, "a");
  assert.ok(r.annualProfile.tos > 12);
  assert.equal(r.rows[1].bill.fixedCredits, 0);
});
