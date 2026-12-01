import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../server/db.js";
import { runCollection } from "../server/collector/index.js";
import * as erse from "../server/sources/erse.js";
import { offersWithPrices } from "../server/repo.js";
import { rankOffers } from "../shared/engine.js";
import { regulatoryFor } from "../server/regulatory.js";
import { baseOffers, fakeSource } from "./helpers.js";

function setup() {
  const db = openDb(":memory:");
  const state = { stamp: "20261130 092621", offers: baseOffers(), fail: false };
  const source = fakeSource(erse, () => state);
  return { db, state, run: () => runCollection(db, { trigger: "cli", source }) };
}

test("primeira recolha publica os dados como linha de base (sem 'alterações')", async () => {
  const { db, run } = setup();
  const r = await run();
  assert.equal(r.status, "published");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM offers").get().n, 51);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM gas_prices").get().n, 8);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM changes").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM market_stats").get().n, 1);
  // URL perigoso vindo da fonte é descartado
  assert.equal(db.prepare("SELECT link_sheet FROM offers WHERE code='EDPC_1'").get().link_sheet, null);
});

test("mesma publicação => 'unchanged' e reconfirma a data dos preços", async () => {
  const { db, run } = setup();
  await run();
  const before = db.prepare("SELECT last_confirmed FROM prices LIMIT 1").get().last_confirmed;
  await new Promise((r) => setTimeout(r, 5));
  const r = await run();
  assert.equal(r.status, "unchanged");
  const after = db.prepare("SELECT last_confirmed FROM prices LIMIT 1").get().last_confirmed;
  assert.ok(after > before);
});

test("EDP altera o kWh de 0,1500 € para 0,1600 € => alteração detetada, histórico e ranking atualizados", async () => {
  const { db, state, run } = setup();
  const edp = state.offers.find((o) => o.code === "EDPC_1");
  edp.e1 = 0.15;
  await run();
  const reg = regulatoryFor("2026-06-01");
  const profile = { power: 3.45, metering: 1, kwh: 2500, days: 365 };
  const rank1 = rankOffers(offersWithPrices(db, { power: 3.45, metering: 1, date: "2026-12-01" }), profile, reg).rows;
  const posBefore = rank1.findIndex((r) => r.offer.code === "EDPC_1");

  // A EDP publica o novo preço
  state.offers = structuredClone(state.offers);
  state.offers.find((o) => o.code === "EDPC_1").e1 = 0.16;
  state.stamp = "20261201 101500";
  const r = await run();
  assert.equal(r.status, "published");

  const ch = db.prepare("SELECT * FROM changes WHERE type='price_change' AND offer_code='EDPC_1' AND power=3.45 AND metering=1 AND field='e1'").get();
  assert.ok(ch, "alteração registada");
  assert.equal(Number(ch.old_value), 0.15);
  assert.equal(Number(ch.new_value), 0.16);
  assert.ok(ch.detected_at);
  assert.equal(ch.source_published_at, "2026-12-01T10:15:00.000Z");

  const price = db.prepare("SELECT e1 FROM prices WHERE offer_code='EDPC_1' AND power=3.45 AND metering=1").get();
  assert.equal(price.e1, 0.16);

  const hist = db.prepare("SELECT e1, detected_to FROM price_history WHERE offer_code='EDPC_1' AND power=3.45 AND metering=1 ORDER BY id").all();
  assert.equal(hist.length, 2);
  assert.equal(hist[0].e1, 0.15);
  assert.ok(hist[0].detected_to, "versão anterior fechada");
  assert.equal(hist[1].e1, 0.16);
  assert.equal(hist[1].detected_to, null);

  const rank2 = rankOffers(offersWithPrices(db, { power: 3.45, metering: 1, date: "2026-12-01" }), profile, reg).rows;
  const posAfter = rank2.findIndex((r) => r.offer.code === "EDPC_1");
  assert.ok(posAfter > posBefore, "a oferta desce no ranking após a subida");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM market_stats").get().n, 2);
});

test("novas ofertas, ofertas retiradas e campanhas são registadas", async () => {
  const { db, state, run } = setup();
  await run();
  state.offers = state.offers.filter((o) => o.code !== "GALP_8");
  state.offers.push({ com: "MEOENERGIA", code: "MEOENERGIA_01", name: "Nova", e1: 0.15, tf: 0.27 });
  state.offers.find((o) => o.code === "END_1").refundFixed = 50;
  state.stamp = "20261202 080000";
  await run();
  const types = db.prepare("SELECT type, offer_code, field FROM changes").all();
  assert.ok(types.some((c) => c.type === "offer_removed" && c.offer_code === "GALP_8"));
  assert.ok(types.some((c) => c.type === "new_offer" && c.offer_code === "MEOENERGIA_01"));
  assert.ok(types.some((c) => c.type === "new_supplier"));
  assert.ok(types.some((c) => c.type === "conditions_change" && c.offer_code === "END_1" && c.field === "refund_fixed"));
  assert.equal(db.prepare("SELECT status FROM offers WHERE code='GALP_8'").get().status, "removed");
});

test("ficheiro incompleto é rejeitado e os dados anteriores mantêm-se", async () => {
  const { db, state, run } = setup();
  await run();
  state.offers = state.offers.slice(0, 47); // desaparecem 4 de 51 — aceitável
  state.stamp = "20261203 080000";
  assert.equal((await run()).status, "published");
  state.offers = state.offers.slice(0, 15); // ficheiro parcial: desaparecem 2/3
  state.stamp = "20261204 080000";
  const r = await run();
  assert.equal(r.status, "rejected");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM offers WHERE status='active'").get().n, 47);
  assert.ok(db.prepare("SELECT * FROM alerts WHERE code='snapshot_rejected' AND resolved_at IS NULL").get());
});

test("preço implausível rejeita o snapshot", async () => {
  const { db, state, run } = setup();
  state.offers.forEach((o) => { o.e1 = 15; }); // 15 €/kWh
  const r = await run();
  assert.equal(r.status, "rejected");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM offers").get().n, 0);
});

test("falha da fonte gera alerta e não apaga dados", async () => {
  const { db, state, run } = setup();
  await run();
  state.fail = true;
  const r = await run();
  assert.equal(r.status, "failed");
  assert.ok(db.prepare("SELECT * FROM alerts WHERE code='collect_failed' AND resolved_at IS NULL").get());
  assert.equal(db.prepare("SELECT COUNT(*) n FROM offers WHERE status='active'").get().n, 51);
  state.fail = false;
  await run();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM alerts WHERE code='collect_failed' AND resolved_at IS NULL").get().n, 0);
});

test("ofertas fora do período de validade não entram na comparação", async () => {
  const { db, state, run } = setup();
  state.offers.find((o) => o.code === "IBD_1").to = "30/11/2026";
  state.offers.find((o) => o.code === "IBD_2").from = "15/12/2026";
  await run();
  const codes = offersWithPrices(db, { power: 3.45, metering: 1, date: "2026-12-01" }).map((o) => o.code);
  assert.ok(!codes.includes("IBD_1"));
  assert.ok(!codes.includes("IBD_2"));
  assert.ok(codes.includes("IBD_3"));
});

test("só aceita URLs da ERSE (proteção SSRF)", () => {
  assert.throws(() => erse.assertTrustedUrl("https://evil.example.com/x.zip"));
  assert.throws(() => erse.assertTrustedUrl("http://simuladorprecos.erse.pt/x.zip"));
  assert.ok(erse.assertTrustedUrl("https://simuladorprecos.erse.pt/Admin/csvs/a.zip"));
});

test("data de publicação lida do nome do ficheiro (hora de Lisboa)", () => {
  assert.equal(erse.publishedAtFromPath("https://x/Admin/csvs/20261130 092621 CSV.zip"), "2026-11-30T09:26:21.000Z");
  assert.equal(erse.publishedAtFromPath("https://x/Admin/csvs/20260715%20120000%20CSV.zip"), "2026-07-15T11:00:00.000Z"); // verão: UTC+1
});

test("gás: alteração de preço por escalão é detetada e guardada no histórico", async () => {
  const { db, state, run } = setup();
  await run();
  state.offers = structuredClone(state.offers);
  state.offers.find((o) => o.code === "GALP_GAS").gas[1][2] = 0.1;
  state.stamp = "20261205 090000";
  await run();
  const ch = db.prepare("SELECT * FROM changes WHERE energy='gas' AND offer_code='GALP_GAS'").get();
  assert.equal(ch.escalao, 2);
  assert.equal(ch.field, "tv");
  assert.equal(Number(ch.old_value), 0.095);
  assert.equal(Number(ch.new_value), 0.1);
  const h = db.prepare("SELECT tv, detected_to FROM gas_price_history WHERE offer_code='GALP_GAS' AND escalao=2 ORDER BY id").all();
  assert.equal(h.length, 2);
  assert.ok(h[0].detected_to);
});

test("boas-vindas 'X €/mês durante N meses' é limitado a X × N", () => {
  assert.deepEqual(erse.welcomeCredit(100, "dividido em parcelas mensais de 5€ durante os primeiros 10 meses"), { newclient_fixed: 50, newclient_note: "5 €/mês × 10 meses (declarado: 100 €)" });
  assert.equal(erse.welcomeCredit(49.2, "1€/mes").newclient_fixed, 49.2);
});
