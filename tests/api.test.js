import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../server/db.js";
import { createApp } from "../server/index.js";
import { runCollection } from "../server/collector/index.js";
import * as erse from "../server/sources/erse.js";
import { baseOffers, fakeSource } from "./helpers.js";

let server, base;
before(async () => {
  const db = openDb(":memory:");
  const state = { stamp: "20261130 092621", offers: baseOffers() };
  await runCollection(db, { trigger: "cli", source: fakeSource(erse, () => state) });
  server = createApp(db).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const get = async (p) => { const r = await fetch(base + p); return { status: r.status, headers: r.headers, body: r.headers.get("content-type")?.includes("json") ? await r.json() : await r.text() }; };

test("status com frescura e cabeçalhos de segurança", async () => {
  const r = await get("/api/status");
  assert.equal(r.status, 200);
  assert.equal(r.body.freshness.hasData, true);
  assert.equal(r.body.freshness.stale, false);
  assert.match(r.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
});

test("ofertas por potência / opção horária com origem e confirmação", async () => {
  const r = await get("/api/offers?power=3.45&metering=2");
  assert.equal(r.status, 200);
  assert.ok(r.body.offers.length >= 40);
  const o = r.body.offers[0];
  assert.ok(o.price.tf > 0 && o.price.e2 > 0);
  assert.ok(o.price_last_confirmed && o.source_published_at && o.source_url);
});

test("validação de parâmetros", async () => {
  assert.equal((await get("/api/offers?power=999")).status, 400);
  assert.equal((await get("/api/offers?metering=7")).status, 400);
  assert.equal((await get("/api/offer/%3Cscript%3E")).status, 400);
  assert.equal((await get("/api/nada")).status, 404);
});

test("admin protegido por token", async () => {
  const r = await fetch(base + "/api/admin/collect", { method: "POST" });
  assert.equal(r.status, 401);
});

test("dashboard, histórico e comercializadores", async () => {
  const d = await get("/api/dashboard");
  assert.ok(d.body.best && d.body.turBill && d.body.market);
  assert.equal((await get("/api/history/market")).body.points.length, 1);
  assert.ok((await get("/api/suppliers")).body.suppliers.length >= 6);
  const h = await get("/api/history/offer/EDPC_1?power=3.45&metering=1");
  assert.equal(h.body.history.length, 1);
});
