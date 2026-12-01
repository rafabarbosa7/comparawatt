import express from "express";
import crypto from "node:crypto";
import { config } from "./config.js";
import { offersWithPrices, gasOffersWithPrices, freshness, today, OFFER_PUBLIC_FIELDS, toOffer } from "./repo.js";
import { regulatoryFor } from "./regulatory.js";
import { runCollection } from "./collector/index.js";
import { computeBill, computeGasBill, POWER_LEVELS, REFERENCE_PROFILE, GAS_REFERENCE_PROFILE } from "../shared/engine.js";

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// --- validação de parâmetros -------------------------------------------------
const parsePower = (v, def = 3.45) => {
  if (v == null || v === "") return def;
  const n = Number(v);
  if (!POWER_LEVELS.includes(n)) throw new HttpError(400, "Potência inválida.");
  return n;
};
const parseMetering = (v, def = 1) => {
  if (v == null || v === "") return def;
  const n = Number(v);
  if (![1, 2, 3].includes(n)) throw new HttpError(400, "Opção horária inválida.");
  return n;
};
const parseCode = (v) => {
  const s = String(v || "");
  if (!/^[A-Za-z0-9 _.-]{1,64}$/.test(s)) throw new HttpError(400, "Código inválido.");
  return s;
};
const parseEscalao = (v, def = 2) => {
  if (v == null || v === "") return def;
  const n = Number(v);
  if (![1, 2, 3, 4].includes(n)) throw new HttpError(400, "Escalão inválido.");
  return n;
};
const parseLimit = (v, def, max) => Math.min(max, Math.max(1, Number.parseInt(v, 10) || def));
const CHANGE_TYPES = ["new_offer", "offer_removed", "price_change", "conditions_change", "new_supplier"];

export function createApi(db) {
  const r = express.Router();
  r.use(express.json({ limit: "10kb" }));
  r.use((req, res, next) => { res.set("Cache-Control", "no-store"); next(); });

  r.get("/status", (req, res) => {
    const reg = regulatoryFor();
    res.json({
      freshness: freshness(db),
      sources: db.prepare("SELECT id, name, kind, url, description FROM sources WHERE enabled = 1").all(),
      alerts: db.prepare("SELECT level, code, message, created_at FROM alerts WHERE resolved_at IS NULL AND level != 'info' ORDER BY id DESC LIMIT 10").all(),
      regulatory: { year: reg.year, validTo: reg.validTo, outdated: reg.outdated },
    });
  });

  r.get("/regulatory", (req, res) => res.json(regulatoryFor()));

  r.get("/offers", (req, res) => {
    const power = parsePower(req.query.power);
    const metering = parseMetering(req.query.metering);
    res.json({ power, metering, date: today(), freshness: freshness(db), offers: offersWithPrices(db, { power, metering }).filter((o) => o.supply !== "GN") });
  });

  r.get("/gas/offers", (req, res) => {
    const escalao = parseEscalao(req.query.escalao);
    res.json({ escalao, date: today(), freshness: freshness(db), offers: gasOffersWithPrices(db, { escalao }) });
  });

  r.get("/history/gas-offer/:code", (req, res) => {
    const code = parseCode(req.params.code);
    const escalao = parseEscalao(req.query.escalao);
    const offer = db.prepare(`SELECT ${OFFER_PUBLIC_FIELDS}, o.status FROM offers o JOIN suppliers s ON s.code = o.supplier_code WHERE o.code = ?`).get(code);
    if (!offer) throw new HttpError(404, "Oferta não encontrada.");
    const history = db.prepare(`SELECT tf, tv, ord, effective_date, detected_from, detected_to, source_published_at FROM gas_price_history
      WHERE offer_code = ? AND escalao = ? ORDER BY detected_from`).all(code, escalao);
    const firstOrd = history[0]?.ord ?? "";
    res.json({ offer, escalao, history: history.filter((h) => h.ord === firstOrd), changes: recentChanges(db, { offer: code, limit: 200 }) });
  });

  r.get("/offer/:code", (req, res) => {
    const code = parseCode(req.params.code);
    const row = db.prepare(`SELECT ${OFFER_PUBLIC_FIELDS}, o.status FROM offers o JOIN suppliers s ON s.code = o.supplier_code WHERE o.code = ?`).get(code);
    if (!row) throw new HttpError(404, "Oferta não encontrada.");
    const prices = db.prepare("SELECT power, metering, tf, e1, e2, e3, first_seen, last_confirmed FROM prices WHERE offer_code = ? ORDER BY metering, power").all(code);
    res.json({ offer: row, prices });
  });

  r.get("/dashboard", (req, res) => {
    const reg = regulatoryFor();
    const p = REFERENCE_PROFILE;
    const offers = offersWithPrices(db, { power: p.power, metering: p.metering });
    const tur = offers.find((o) => o.supplier_code === "TUR");
    const turBill = tur ? computeBill(tur.price, p, reg, tur) : null;
    const ranked = offers.filter((o) => o.supply === "ELE" && !o.restricted)
      .map((o) => ({ ...o, bill: computeBill(o.price, p, reg, o) }))
      .sort((a, b) => a.bill.total - b.bill.total);
    const seen = new Set();
    const bestPerSupplier = ranked.filter((o) => (seen.has(o.supplier_code) ? false : seen.add(o.supplier_code)));
    const latest = db.prepare("SELECT data FROM market_stats ORDER BY snapshot_id DESC LIMIT 1").get();
    const since = new Date(Date.now() - 30 * 86400_000).toISOString();
    const changes30 = db.prepare("SELECT type, COUNT(*) n FROM changes WHERE detected_at >= ? GROUP BY type").all(since);
    const gp = GAS_REFERENCE_PROFILE;
    const gasOffers = gasOffersWithPrices(db, { escalao: gp.escalao });
    const cur = gasOffers.find((o) => o.supplier_code === "CUR");
    const curBill = cur ? computeGasBill(cur.price, gp, reg, cur) : null;
    const gseen = new Set();
    const gasRanked = gasOffers.filter((o) => o.supply === "GN" && !o.restricted && o.segment !== "Ndom")
      .map((o) => ({ ...o, bill: computeGasBill(o.price, gp, reg, o) })).sort((a, b) => a.bill.total - b.bill.total)
      .filter((o) => (gseen.has(o.supplier_code) ? false : gseen.add(o.supplier_code)));
    res.json({
      freshness: freshness(db),
      gas: { profile: gp, regulatedBill: curBill, best: gasRanked[0] || null, opportunities: gasRanked.slice(0, 6) },
      profile: p,
      turBill,
      best: bestPerSupplier[0] || null,
      opportunities: bestPerSupplier.slice(0, 6).map((o) => ({ ...o, savingVsTur: turBill ? Math.round((turBill.total - o.bill.total) * 100) / 100 : null })),
      market: latest ? JSON.parse(latest.data) : null,
      changes30: Object.fromEntries(changes30.map((c) => [c.type, c.n])),
      recentChanges: recentChanges(db, { limit: 8 }),
    });
  });

  r.get("/suppliers", (req, res) => {
    const date = today();
    const rows = db.prepare(`SELECT s.code, s.name, s.website, s.first_seen,
        COUNT(o.code) AS offers,
        SUM(CASE WHEN o.supply IN ('GN','DUAL') THEN 1 ELSE 0 END) AS gas_offers,
        SUM(CASE WHEN o.supply IN ('ELE','DUAL') THEN 1 ELSE 0 END) AS ele_offers,
        SUM(CASE WHEN o.renewable = 1 THEN 1 ELSE 0 END) AS renewable,
        SUM(CASE WHEN o.indexed = 1 THEN 1 ELSE 0 END) AS indexed,
        MAX(o.last_confirmed) AS last_confirmed,
        (SELECT MAX(c.detected_at) FROM changes c WHERE c.supplier_code = s.code) AS last_change,
        (SELECT MIN(p.e1) FROM prices p JOIN offers o2 ON o2.code = p.offer_code
          WHERE o2.supplier_code = s.code AND o2.status='active' AND o2.restricted = 0 AND o2.supply='ELE' AND p.power = 3.45 AND p.metering = 1
          AND (o2.valid_from IS NULL OR o2.valid_from <= ?) AND (o2.valid_to IS NULL OR o2.valid_to >= ?)) AS min_energy
      FROM suppliers s
      LEFT JOIN offers o ON o.supplier_code = s.code AND o.status = 'active' AND (o.valid_from IS NULL OR o.valid_from <= ?) AND (o.valid_to IS NULL OR o.valid_to >= ?)
      GROUP BY s.code ORDER BY offers DESC, s.name`).all(date, date, date, date);
    res.json({ suppliers: rows.filter((r) => r.offers > 0) });
  });

  r.get("/history/market", (req, res) => {
    const rows = db.prepare("SELECT snapshot_id, source_published_at, computed_at, data FROM market_stats ORDER BY snapshot_id").all();
    res.json({ points: rows.map((r) => ({ snapshotId: r.snapshot_id, at: r.source_published_at || r.computed_at, ...JSON.parse(r.data) })) });
  });

  r.get("/history/offer/:code", (req, res) => {
    const code = parseCode(req.params.code);
    const power = parsePower(req.query.power);
    const metering = parseMetering(req.query.metering);
    const offer = db.prepare(`SELECT ${OFFER_PUBLIC_FIELDS}, o.status FROM offers o JOIN suppliers s ON s.code = o.supplier_code WHERE o.code = ?`).get(code);
    if (!offer) throw new HttpError(404, "Oferta não encontrada.");
    const history = db.prepare(`SELECT tf, e1, e2, e3, effective_date, detected_from, detected_to, source_published_at FROM price_history
      WHERE offer_code = ? AND power = ? AND metering = ? ORDER BY detected_from`).all(code, power, metering);
    res.json({ offer, power, metering, history, changes: recentChanges(db, { offer: code, limit: 200 }) });
  });

  r.get("/history/supplier/:code", (req, res) => {
    const code = parseCode(req.params.code);
    const supplier = db.prepare("SELECT code, name, website FROM suppliers WHERE code = ?").get(code);
    if (!supplier) throw new HttpError(404, "Comercializador não encontrado.");
    const offers = db.prepare("SELECT code, name, status, valid_from, valid_to, meterings, supply FROM offers WHERE supplier_code = ? ORDER BY status, name").all(code);
    const points = db.prepare("SELECT source_published_at, computed_at, data FROM market_stats ORDER BY snapshot_id").all()
      .map((r) => { const d = JSON.parse(r.data); return { at: r.source_published_at || r.computed_at, ...(d.bySupplier?.[code] || {}), market: d.medianCost, gas: d.gas?.bySupplier?.[code]?.cost ?? null, gasMarket: d.gas?.medianCost ?? null }; });
    res.json({ supplier, offers, points, changes: recentChanges(db, { supplier: code, limit: 200 }) });
  });

  r.get("/changes", (req, res) => {
    const type = req.query.type && CHANGE_TYPES.includes(req.query.type) ? req.query.type : null;
    const supplier = req.query.supplier ? parseCode(req.query.supplier) : null;
    res.json({ changes: recentChanges(db, { type, supplier, limit: parseLimit(req.query.limit, 100, 500), offset: Math.max(0, Number.parseInt(req.query.offset, 10) || 0) }) });
  });

  // --- administração (token no servidor; nunca no frontend) ---
  const requireAdmin = (req, res, next) => {
    const token = (req.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const ok = config.adminToken && token.length === config.adminToken.length &&
      crypto.timingSafeEqual(Buffer.from(token), Buffer.from(config.adminToken));
    if (!ok) return next(new HttpError(401, "Não autorizado."));
    next();
  };
  r.post("/admin/collect", requireAdmin, async (req, res, next) => {
    try { res.json(await runCollection(db, { trigger: "manual" })); } catch (e) { next(e); }
  });
  r.get("/admin/runs", requireAdmin, (req, res) => {
    res.json({
      runs: db.prepare("SELECT * FROM runs ORDER BY id DESC LIMIT 100").all(),
      snapshots: db.prepare("SELECT id, source_id, source_url, source_published_at, fetched_at, status, offers_count, prices_count, report FROM snapshots ORDER BY id DESC LIMIT 50").all(),
      alerts: db.prepare("SELECT * FROM alerts ORDER BY id DESC LIMIT 100").all(),
    });
  });

  r.use((req, res, next) => next(new HttpError(404, "Endpoint inexistente.")));
  // eslint-disable-next-line no-unused-vars
  r.use((err, req, res, next) => {
    const status = err.status || 500;
    if (status >= 500) console.error("[api]", err);
    res.status(status).json({ error: status >= 500 ? "Erro interno." : err.message });
  });
  return r;
}

function recentChanges(db, { type = null, supplier = null, offer = null, limit = 50, offset = 0 } = {}) {
  const where = [];
  const args = [];
  if (type) { where.push("c.type = ?"); args.push(type); }
  if (supplier) { where.push("c.supplier_code = ?"); args.push(supplier); }
  if (offer) { where.push("c.offer_code = ?"); args.push(offer); }
  return db.prepare(`SELECT c.id, c.detected_at, c.source_published_at, c.type, c.supplier_code, s.name AS supplier_name,
      c.offer_code, o.name AS offer_name, c.power, c.metering, c.field, c.old_value, c.new_value, c.effective_date
    FROM changes c LEFT JOIN suppliers s ON s.code = c.supplier_code LEFT JOIN offers o ON o.code = c.offer_code
    ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY c.id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
}

export { toOffer };
