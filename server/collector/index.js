// Orquestrador da recolha: descobrir -> descarregar -> interpretar -> validar -> comparar -> publicar.
import crypto from "node:crypto";
import fs from "node:fs";
import { config } from "../config.js";
import { tx, nowIso } from "../db.js";
import * as erse from "../sources/erse.js";
import { validateSnapshot } from "./validate.js";
import { raiseAlert, resolveAlerts } from "../alerts.js";
import { computeMarketStats } from "./stats.js";
import { regulatoryFor } from "../regulatory.js";

const TRACKED_FIELDS = [
  "name", "valid_from", "valid_to", "indexed", "renewable", "restricted", "loyalty", "dd_required",
  "efatura_required", "services_cost_vat", "refund_fixed", "refund_tf_pct", "refund_tw_pct", "refund_w",
  "newclient_fixed", "newclient_tf_pct", "newclient_tw_pct", "newclient_w", "duration_months", "text_offer",
];
const OFFER_COLUMNS = [
  "supplier_code", "name", "segment", "supply", "meterings", "duration_months", "valid_from", "valid_to",
  "indexed", "renewable", "restricted", "loyalty", "social_tariff", "extra_services", "services_cost_vat",
  "services_cost_novat", "dd_required", "dd_accepted", "efatura_required", "paper_available", "contract_online",
  "contract_store", "contract_phone", "refund_fixed", "refund_tf_pct", "refund_tw_pct", "refund_w",
  "newclient_fixed", "newclient_tf_pct", "newclient_tw_pct", "newclient_w", "newclient_note",
  "gas_refund_tf_pct", "gas_refund_tw_pct", "gas_refund_w", "gas_newclient_tf_pct", "gas_newclient_tw_pct", "gas_newclient_w", "text_offer", "text_erse",
  "text_price_update", "text_restrictions", "text_loyalty", "text_refunds", "text_billing", "link_supplier",
  "link_offer", "link_sheet", "link_conditions", "link_contract", "phone",
];

let running = null;

export function loadSupplierNames() {
  try {
    return JSON.parse(fs.readFileSync(config.suppliersFile, "utf8")).names || {};
  } catch {
    return {};
  }
}

const offerHash = (o) => crypto.createHash("sha1").update(JSON.stringify(OFFER_COLUMNS.map((k) => o[k] ?? null))).digest("hex");

/** Evita recolhas simultâneas. */
export function runCollection(db, opts = {}) {
  if (running) return running;
  running = doRun(db, opts).finally(() => { running = null; });
  return running;
}

async function doRun(db, { trigger = "schedule", source = erse } = {}) {
  db.prepare("INSERT OR IGNORE INTO sources (id, name, kind, url, description) VALUES (?, ?, ?, ?, ?)")
    .run(source.SOURCE.id, source.SOURCE.name, source.SOURCE.kind, source.SOURCE.url, source.SOURCE.description);
  const startedAt = nowIso();
  const runId = Number(db.prepare("INSERT INTO runs (source_id, trigger, started_at, status) VALUES (?, ?, ?, 'running')")
    .run(source.SOURCE.id, trigger, startedAt).lastInsertRowid);
  const finish = (status, message, snapshotId = null) => {
    db.prepare("UPDATE runs SET finished_at = ?, status = ?, message = ?, snapshot_id = ? WHERE id = ?")
      .run(nowIso(), status, message, snapshotId, runId);
    return { runId, status, message, snapshotId };
  };

  try {
    const { url, publishedAt } = await source.discover();
    const last = db.prepare("SELECT * FROM snapshots WHERE status = 'published' AND source_id = ? ORDER BY id DESC LIMIT 1").get(source.SOURCE.id);

    if (last && last.source_url === url) {
      confirmAll(db, last.id);
      resolveAlerts(db, ["collect_failed", "data_stale"]);
      const res = finish("unchanged", `Fonte sem alterações (publicação de ${publishedAt || "data desconhecida"}). Preços reconfirmados.`, last.id);
      await checkHousekeeping(db);
      return res;
    }

    const { buf, sha256 } = await source.download(url);
    if (last && last.sha256 === sha256) {
      db.prepare("UPDATE snapshots SET source_url = ?, source_published_at = ? WHERE id = ?").run(url, publishedAt, last.id);
      confirmAll(db, last.id);
      resolveAlerts(db, ["collect_failed", "data_stale"]);
      return finish("unchanged", "Novo ficheiro com conteúdo idêntico. Preços reconfirmados.", last.id);
    }

    const parsed = source.parseZip(buf, loadSupplierNames());
    const activeCodes = db.prepare("SELECT code FROM offers WHERE status = 'active' AND source_id = ?").all(source.SOURCE.id).map((r) => r.code);
    const report = validateSnapshot(parsed, last ? { activeOffers: activeCodes.length, activeCodes } : null);

    if (!report.ok) {
      const snapId = Number(db.prepare(`INSERT INTO snapshots (source_id, source_url, source_published_at, fetched_at, sha256, status, offers_count, prices_count, report)
        VALUES (?, ?, ?, ?, ?, 'rejected', ?, ?, ?)`).run(source.SOURCE.id, url, publishedAt, nowIso(), sha256,
        parsed.offers.length, parsed.prices.length, JSON.stringify(report)).lastInsertRowid);
      await raiseAlert(db, { level: "critical", code: "snapshot_rejected", message: `Dados da ERSE rejeitados na validação: ${report.errors.join(" | ")}` });
      return finish("rejected", report.errors.join(" | "), snapId);
    }

    const snapId = publish(db, source.SOURCE.id, url, publishedAt, sha256, parsed, report);
    resolveAlerts(db, ["collect_failed", "data_stale", "snapshot_rejected"]);
    const unknown = parsed.suppliers.filter((s) => !s.known).map((s) => s.code);
    if (unknown.length) await raiseAlert(db, { level: "info", code: "unknown_supplier", message: `Novos códigos de comercializador sem nome configurado: ${unknown.join(", ")} (editar data/suppliers.json).` });
    const changes = db.prepare("SELECT COUNT(*) n FROM changes WHERE snapshot_id = ?").get(snapId).n;
    const res = finish("published", `Publicado: ${report.stats.offers} ofertas, ${report.stats.prices} preços de eletricidade, ${report.stats.gasPrices || 0} de gás, ${changes} alterações detetadas.`, snapId);
    await checkHousekeeping(db);
    return res;
  } catch (e) {
    await raiseAlert(db, { level: "warning", code: "collect_failed", message: `Falha na recolha (${source.SOURCE.id}): ${e.message}${e.cause ? ` (${e.cause.code || e.cause.message})` : ""}` });
    const res = finish("failed", e.message);
    await checkHousekeeping(db);
    return res;
  }
}

function confirmAll(db, snapshotId) {
  const now = nowIso();
  db.prepare("UPDATE offers SET last_confirmed = ? WHERE status = 'active'").run(now);
  db.prepare("UPDATE prices SET last_confirmed = ? WHERE offer_code IN (SELECT code FROM offers WHERE status = 'active')").run(now);
  db.prepare("UPDATE gas_prices SET last_confirmed = ? WHERE offer_code IN (SELECT code FROM offers WHERE status = 'active')").run(now);
  return snapshotId;
}

/** Grava o snapshot validado, deteta alterações e atualiza o histórico — tudo numa transação. */
export function publish(db, sourceId, url, publishedAt, sha256, parsed, report) {
  const now = nowIso();
  return tx(db, () => {
    const snapId = Number(db.prepare(`INSERT INTO snapshots (source_id, source_url, source_published_at, fetched_at, sha256, status, offers_count, prices_count, report)
      VALUES (?, ?, ?, ?, ?, 'published', ?, ?, ?)`).run(sourceId, url, publishedAt, now, sha256,
      parsed.offers.length, parsed.prices.length, JSON.stringify(report)).lastInsertRowid);
    const isFirst = db.prepare("SELECT COUNT(*) n FROM snapshots WHERE status = 'published' AND source_id = ?").get(sourceId).n === 1;

    const addChange = db.prepare(`INSERT INTO changes (detected_at, snapshot_id, source_published_at, type, energy, escalao, supplier_code, offer_code, power, metering, field, old_value, new_value, effective_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const change = (type, o = {}) => {
      if (isFirst) return; // a primeira recolha é a linha de base, não uma "alteração"
      addChange.run(now, snapId, publishedAt, type, o.energy || "ele", o.escalao ?? null, o.supplier ?? null, o.offer ?? null, o.power ?? null, o.metering ?? null,
        o.field ?? null, o.old == null ? null : String(o.old), o.new == null ? null : String(o.new), o.effective ?? null);
    };

    // Comercializadores
    const getSup = db.prepare("SELECT code FROM suppliers WHERE code = ?");
    const insSup = db.prepare("INSERT INTO suppliers (code, name, website, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)");
    const updSup = db.prepare("UPDATE suppliers SET name = ?, website = COALESCE(?, website), last_seen = ? WHERE code = ?");
    for (const s of parsed.suppliers) {
      if (getSup.get(s.code)) updSup.run(s.name, s.website, now, s.code);
      else { insSup.run(s.code, s.name, s.website, now, now); change("new_supplier", { supplier: s.code, new: s.name }); }
    }

    // Ofertas
    const getOffer = db.prepare("SELECT * FROM offers WHERE code = ?");
    const cols = ["code", ...OFFER_COLUMNS, "hash", "first_seen", "last_seen", "last_confirmed", "status", "source_id", "snapshot_id"];
    const upsert = db.prepare(`INSERT INTO offers (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${cols.map(() => "?").join(",")})
      ON CONFLICT(code) DO UPDATE SET ${cols.filter((c) => c !== "code" && c !== "first_seen").map((c) => `"${c}"=excluded."${c}"`).join(",")}`);
    const seen = new Set();
    for (const o of parsed.offers) {
      seen.add(o.code);
      const hash = offerHash(o);
      const prev = getOffer.get(o.code);
      if (!prev) change("new_offer", { supplier: o.supplier_code, offer: o.code, new: o.name, effective: o.valid_from });
      else {
        if (prev.status !== "active") change("new_offer", { supplier: o.supplier_code, offer: o.code, new: `${o.name} (reativada)`, effective: o.valid_from });
        if (prev.hash !== hash) {
          for (const f of TRACKED_FIELDS) {
            const a = prev[f] ?? null, b = o[f] ?? null;
            if (String(a) !== String(b)) change("conditions_change", { supplier: o.supplier_code, offer: o.code, field: f, old: a, new: b, effective: o.valid_from });
          }
        }
      }
      upsert.run(...cols.map((c) => ({
        hash, first_seen: prev?.first_seen || now, last_seen: now, last_confirmed: now, status: "active", source_id: sourceId, snapshot_id: snapId,
      }[c] ?? o[c] ?? null)));
    }
    const removedRows = db.prepare("SELECT code, supplier_code, name FROM offers WHERE status = 'active' AND source_id = ?").all(sourceId).filter((r) => !seen.has(r.code));
    const markRemoved = db.prepare("UPDATE offers SET status = 'removed' WHERE code = ?");
    const closeHist = db.prepare("UPDATE price_history SET detected_to = ? WHERE offer_code = ? AND detected_to IS NULL");
    const closeGasHist = db.prepare("UPDATE gas_price_history SET detected_to = ? WHERE offer_code = ? AND detected_to IS NULL");
    for (const r of removedRows) {
      markRemoved.run(r.code);
      closeHist.run(now, r.code);
      closeGasHist.run(now, r.code);
      change("offer_removed", { supplier: r.supplier_code, offer: r.code, old: r.name });
    }

    // Preços + histórico
    const offerByCode = new Map(parsed.offers.map((o) => [o.code, o]));
    const getPrice = db.prepare("SELECT * FROM prices WHERE offer_code = ? AND power = ? AND metering = ?");
    const upPrice = db.prepare(`INSERT INTO prices (offer_code, power, metering, tf, e1, e2, e3, first_seen, last_confirmed, snapshot_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(offer_code, power, metering) DO UPDATE SET tf=excluded.tf, e1=excluded.e1, e2=excluded.e2, e3=excluded.e3, last_confirmed=excluded.last_confirmed, snapshot_id=excluded.snapshot_id`);
    const closeOne = db.prepare("UPDATE price_history SET detected_to = ? WHERE offer_code = ? AND power = ? AND metering = ? AND detected_to IS NULL");
    const insHist = db.prepare(`INSERT INTO price_history (offer_code, power, metering, tf, e1, e2, e3, effective_date, detected_from, snapshot_id, source_published_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const currentKeys = new Set();
    for (const p of parsed.prices) {
      const key = `${p.offer_code}|${p.power}|${p.metering}`;
      currentKeys.add(key);
      const prev = getPrice.get(p.offer_code, p.power, p.metering);
      const o = offerByCode.get(p.offer_code);
      const differs = prev && ["tf", "e1", "e2", "e3"].some((f) => (prev[f] ?? null) !== (p[f] ?? null));
      if (prev && differs) {
        for (const f of ["tf", "e1", "e2", "e3"]) {
          if ((prev[f] ?? null) !== (p[f] ?? null)) change("price_change", { supplier: o.supplier_code, offer: p.offer_code, power: p.power, metering: p.metering, field: f, old: prev[f], new: p[f], effective: o.valid_from });
        }
        closeOne.run(now, p.offer_code, p.power, p.metering);
      }
      if (!prev || differs) insHist.run(p.offer_code, p.power, p.metering, p.tf, p.e1, p.e2, p.e3, o.valid_from, now, snapId, publishedAt);
      upPrice.run(p.offer_code, p.power, p.metering, p.tf, p.e1, p.e2, p.e3, prev?.first_seen || now, now, snapId);
    }
    // Linhas de preço que deixaram de existir numa oferta que continua ativa
    const stale = db.prepare("SELECT offer_code, power, metering FROM prices WHERE offer_code IN (SELECT code FROM offers WHERE status='active')").all()
      .filter((r) => !currentKeys.has(`${r.offer_code}|${r.power}|${r.metering}`));
    const delPrice = db.prepare("DELETE FROM prices WHERE offer_code = ? AND power = ? AND metering = ?");
    for (const r of stale) { closeOne.run(now, r.offer_code, r.power, r.metering); delPrice.run(r.offer_code, r.power, r.metering); }

    // Gás natural: preços por escalão (+ histórico)
    const getG = db.prepare("SELECT * FROM gas_prices WHERE offer_code = ? AND escalao = ? AND ord = ?");
    const upG = db.prepare(`INSERT INTO gas_prices (offer_code, escalao, ord, tf, tv, first_seen, last_confirmed, snapshot_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(offer_code, escalao, ord) DO UPDATE SET tf=excluded.tf, tv=excluded.tv, last_confirmed=excluded.last_confirmed, snapshot_id=excluded.snapshot_id`);
    const closeG = db.prepare("UPDATE gas_price_history SET detected_to = ? WHERE offer_code = ? AND escalao = ? AND ord = ? AND detected_to IS NULL");
    const insG = db.prepare(`INSERT INTO gas_price_history (offer_code, escalao, ord, tf, tv, effective_date, detected_from, snapshot_id, source_published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const gasKeys = new Set();
    for (const g of parsed.gasPrices || []) {
      gasKeys.add(`${g.offer_code}|${g.escalao}|${g.ord}`);
      const prev = getG.get(g.offer_code, g.escalao, g.ord);
      const o = offerByCode.get(g.offer_code);
      const differs = prev && (prev.tf !== g.tf || prev.tv !== g.tv);
      if (differs) {
        for (const f of ["tf", "tv"]) if (prev[f] !== g[f]) change("price_change", { energy: "gas", escalao: g.escalao, supplier: o.supplier_code, offer: g.offer_code, field: f, old: prev[f], new: g[f], effective: o.valid_from });
        closeG.run(now, g.offer_code, g.escalao, g.ord);
      }
      if (!prev || differs) insG.run(g.offer_code, g.escalao, g.ord, g.tf, g.tv, o.valid_from, now, snapId, publishedAt);
      upG.run(g.offer_code, g.escalao, g.ord, g.tf, g.tv, prev?.first_seen || now, now, snapId);
    }
    const staleG = db.prepare("SELECT offer_code, escalao, ord FROM gas_prices WHERE offer_code IN (SELECT code FROM offers WHERE status='active')").all()
      .filter((r) => !gasKeys.has(`${r.offer_code}|${r.escalao}|${r.ord}`));
    const delG = db.prepare("DELETE FROM gas_prices WHERE offer_code = ? AND escalao = ? AND ord = ?");
    for (const r of staleG) { closeG.run(now, r.offer_code, r.escalao, r.ord); delG.run(r.offer_code, r.escalao, r.ord); }

    // Estatísticas de mercado deste snapshot (para os gráficos de evolução)
    const stats = computeMarketStats(db, regulatoryFor(), now.slice(0, 10));
    db.prepare("INSERT OR REPLACE INTO market_stats (snapshot_id, source_published_at, computed_at, data) VALUES (?, ?, ?, ?)")
      .run(snapId, publishedAt, now, JSON.stringify(stats));
    return snapId;
  });
}

/** Alertas de frescura e de parâmetros regulatórios. */
export async function checkHousekeeping(db) {
  const ok = db.prepare("SELECT finished_at FROM runs WHERE status IN ('published','unchanged') ORDER BY id DESC LIMIT 1").get();
  const ageH = ok ? (Date.now() - Date.parse(ok.finished_at)) / 3600_000 : Infinity;
  if (ageH > config.staleAfterHours && db.prepare("SELECT COUNT(*) n FROM snapshots WHERE status='published'").get().n > 0) {
    await raiseAlert(db, { level: "critical", code: "data_stale", message: `Os preços não são confirmados na fonte oficial há ${Math.round(ageH)} h.` });
  }
  const reg = regulatoryFor();
  if (reg.outdated) await raiseAlert(db, { level: "warning", code: "regulatory_outdated", message: `Parâmetros fiscais/TAR válidos só até ${reg.validTo}. Adicionar data/regulatory/${new Date().getFullYear()}.json.` });
  else resolveAlerts(db, ["regulatory_outdated"]);
}
