import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseCsv, ptNumber, ptDate } from "../server/collector/csv.js";
import { parseCsvs } from "../server/sources/erse.js";
import { parseInvoiceText } from "../shared/invoice-parser.js";
import { buildCsvs, baseOffers } from "./helpers.js";

const fx = (f) => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");

test("CSV: BOM, aspas, CRLF, vazios", () => {
  const rows = parseCsv('﻿a;b;c\r\n1;"x;y";\r\n"di ""z""";2;3');
  assert.deepEqual(rows, [["a", "b", "c"], ["1", "x;y", ""], ['di "z"', "2", "3"]]);
  assert.equal(ptNumber("0,1711"), 0.1711);
  assert.equal(ptNumber("2E-05"), 0.00002);
  assert.equal(ptNumber("1.795,8"), 1795.8);
  assert.equal(ptNumber(""), null);
  assert.equal(ptDate("01/10/2026"), "2026-10-01");
});

test("ERSE: mapeia colunas, filtros e opções horárias", () => {
  const offers = baseOffers();
  offers.push({ com: "GOLD", code: "GOLD_DD", e1: 0.14, tf: 0.3, fat: "10", pag: "100" });
  offers.push({ com: "GOLD", code: "GOLD_NDOM", e1: 0.1, tf: 0.3, segment: "Ndom" });
  offers.push({ com: "GOLD", code: "GOLD_GN", e1: 0.1, tf: 0.3, supply: "GN" });
  const { cond, prices } = buildCsvs(offers);
  const r = parseCsvs(cond, prices, { GOLD: "Goldenergy" });
  assert.deepEqual(r.missingColumns, []);
  const dd = r.offers.find((o) => o.code === "GOLD_DD");
  assert.equal(dd.dd_required, 1);
  assert.equal(dd.efatura_required, 1);
  assert.ok(!r.offers.some((o) => o.code === "GOLD_NDOM"), "segmento não doméstico excluído");
  assert.equal(r.offers.find((o) => o.code === "GOLD_GN").supply, "GN", "ofertas só de gás incluídas (comparador de gás)");
  const bi = r.prices.find((p) => p.offer_code === "TUR" && p.metering === 2 && p.power === 3.45);
  assert.equal(bi.e1, 0.2011); // fora de vazio
  assert.equal(bi.e2, 0.1211); // vazio
  assert.equal(r.suppliers.find((s) => s.code === "GOLD").name, "Goldenergy");
});

test("ERSE: deteta colunas em falta", () => {
  const r = parseCsvs("COM;COD_Proposta\nX;Y", "COM;Pot_Cont\nX;1", {});
  assert.ok(r.missingColumns.length > 5);
});

test("Fatura bi-horária (texto de PDF)", () => {
  const { fields } = parseInvoiceText(fx("fatura-exemplo-bi.txt"));
  assert.equal(fields.supplier, "EDPC");
  assert.equal(fields.power, 6.9);
  assert.equal(fields.metering, 2);
  assert.equal(fields.days, 31);
  assert.equal(fields.periodStart, "2026-10-01");
  assert.deepEqual(fields.energyPrices, [0.1923, 0.1102]);
  assert.deepEqual(fields.kwhByPeriod, [150, 100]);
  assert.equal(fields.powerPrice, 0.3456);
  assert.equal(fields.kwhTotal, 250);
  assert.equal(fields.totalAmount, 63.47);
  assert.equal(fields.pricesIncludeVat, false);
});

test("Fatura simples com milhares e datas com hífen", () => {
  const { fields } = parseInvoiceText(fx("fatura-exemplo-simples.txt"));
  assert.equal(fields.supplier, "GOLD");
  assert.equal(fields.power, 3.45);
  assert.equal(fields.metering, 1);
  assert.equal(fields.days, 30);
  assert.deepEqual(fields.energyPrices, [0.1499]);
  assert.equal(fields.kwhTotal, 1234);
  assert.equal(fields.powerPrice, 0.2891);
  assert.equal(fields.totalAmount, 245.1);
});

test("Fatura: tolera ruído típico de OCR", () => {
  const { fields } = parseInvoiceText("Energia Fora de Vazio 150 kWh 0,1923 €/KWh\nEnergia Vazio 100 kWh 0,1102 €&/KWh\n1EC 250 kWh 0,001 €/KWh\nTermo de Potência 0,3456 €/dia");
  assert.deepEqual(fields.energyPrices, [0.1923, 0.1102]);
  assert.equal(fields.powerPrice, 0.3456);
});

test("Fatura tri-horária e acesso às redes separado", () => {
  const t = "Iberdrola\nPotência contratada 4,6 kVA\nPeríodo 01/09/2026 a 30/09/2026\nEnergia Ponta 50 kWh 0,1500 €/kWh\nEnergia Cheias 100 kWh 0,1300 €/kWh\nEnergia Vazio 80 kWh 0,0900 €/kWh\nAcesso às redes Ponta 50 kWh 0,0500 €/kWh\nTermo potência 0,2500 €/dia";
  const { fields } = parseInvoiceText(t);
  assert.equal(fields.metering, 3);
  assert.deepEqual(fields.energyPrices, [0.2, 0.13, 0.09]);
  assert.equal(fields.power, 4.6);
});

test("Fatura EDP real (formato 'quantidade x preço = valor', desconto, meses por extenso)", () => {
  // Excerto anonimizado de uma fatura real (sem nome, morada, NIF nem CPE).
  const { fields } = parseInvoiceText(fx("fatura-edp-formato-real.txt"));
  assert.equal(fields.supplier, "EDPC");
  assert.equal(fields.power, 3.45);
  assert.equal(fields.metering, 1);
  assert.equal(fields.periodStart, "2026-09-19");
  assert.equal(fields.days, 30);
  assert.equal(fields.kwhTotal, 125, "consumo faturado, não o texto explicativo (38 kWh)");
  assert.deepEqual(fields.energyPrices, [0.1337], "preço efetivo após 20% de desconto");
  assert.equal(fields.powerPrice, 0.2313, "ignora as linhas de acesso às redes");
  assert.equal(fields.discountPct, 20);
  assert.deepEqual(fields.measuredByPeriod, { vazio: 38, ponta: 27, cheias: 60 });
  assert.equal(fields.totalAmount, 28.64);
});

test("Fatura de gás: escalão, m3, fator de conversão, termo fixo, energia, TOS", () => {
  const { fields } = parseInvoiceText(fx("fatura-gas-exemplo.txt"));
  assert.equal(fields.energyType, "gas");
  assert.equal(fields.supplier, "GALP");
  assert.equal(fields.escalao, 2);
  assert.equal(fields.days, 30);
  assert.equal(fields.kwhTotal, 293);
  assert.equal(fields.m3, 25);
  assert.equal(fields.kwhPerM3, 11.712);
  assert.deepEqual(fields.energyPrices, [0.095], "ISP não é confundido com o preço da energia");
  assert.equal(fields.powerPrice, 0.125, "termo fixo do gás (não a TOS)");
  assert.equal(fields.tos, 0.36);
  assert.equal(fields.totalAmount, 44.62);
  assert.equal(fields.power, undefined);
});

test("Fatura dual: lê só a secção pedida", () => {
  const ele = parseInvoiceText(fx("fatura-dual-exemplo.txt"), { energy: "ele" }).fields;
  assert.equal(ele.dual, true);
  assert.equal(ele.power, 4.6);
  assert.deepEqual(ele.energyPrices, [0.15]);
  assert.equal(ele.powerPrice, 0.31);
  assert.equal(ele.kwhTotal, 200);
  const gas = parseInvoiceText(fx("fatura-dual-exemplo.txt"), { energy: "gas" }).fields;
  assert.equal(gas.escalao, 1);
  assert.deepEqual(gas.energyPrices, [0.105]);
  assert.equal(gas.powerPrice, 0.095);
  assert.equal(gas.kwhTotal, 150);
});
