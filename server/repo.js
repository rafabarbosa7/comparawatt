// Consultas de leitura usadas pela API e pelas estatísticas.
import { config } from "./config.js";

export const OFFER_PUBLIC_FIELDS = `o.code, o.supplier_code, s.name AS supplier_name, s.website AS supplier_website, o.name, o.segment, o.supply,
  o.meterings, o.duration_months, o.valid_from, o.valid_to, o.indexed, o.renewable, o.restricted, o.loyalty, o.social_tariff,
  o.extra_services, o.services_cost_vat, o.dd_required, o.dd_accepted, o.efatura_required, o.paper_available,
  o.contract_online, o.contract_store, o.contract_phone,
  o.refund_fixed, o.refund_tf_pct, o.refund_tw_pct, o.refund_w, o.newclient_fixed, o.newclient_tf_pct, o.newclient_tw_pct, o.newclient_w, o.newclient_note,
  o.gas_refund_tf_pct, o.gas_refund_tw_pct, o.gas_refund_w, o.gas_newclient_tf_pct, o.gas_newclient_tw_pct, o.gas_newclient_w,
  o.text_offer, o.text_erse, o.text_price_update, o.text_restrictions, o.text_loyalty, o.text_refunds, o.text_billing,
  o.link_offer, o.link_sheet, o.link_conditions, o.link_contract, o.phone, o.first_seen, o.last_confirmed, o.source_id`;

/** Ofertas ativas e em vigor numa data, com o preço para a potência/opção horária pedidas. */
export function offersWithPrices(db, { power, metering, date = today() }) {
  const rows = db.prepare(`SELECT ${OFFER_PUBLIC_FIELDS},
      p.tf, p.e1, p.e2, p.e3, p.first_seen AS price_first_seen, p.last_confirmed AS price_last_confirmed,
      (SELECT MAX(h.detected_from) FROM price_history h WHERE h.offer_code = o.code AND h.power = p.power AND h.metering = p.metering) AS price_detected_at,
      sn.source_published_at, sn.source_url
    FROM offers o
    JOIN prices p ON p.offer_code = o.code
    JOIN suppliers s ON s.code = o.supplier_code
    JOIN snapshots sn ON sn.id = p.snapshot_id
    WHERE o.status = 'active' AND p.power = ? AND p.metering = ?
      AND (o.valid_from IS NULL OR o.valid_from <= ?) AND (o.valid_to IS NULL OR o.valid_to >= ?)`).all(power, metering, date, date);
  return rows.map(toOffer);
}

/** Ofertas de gás natural em vigor com o preço do escalão pedido (uma linha por oferta). */
export function gasOffersWithPrices(db, { escalao, date = today() }) {
  const rows = db.prepare(`SELECT ${OFFER_PUBLIC_FIELDS},
      g.tf, g.tv, g.ord, g.first_seen AS price_first_seen, g.last_confirmed AS price_last_confirmed,
      (SELECT MAX(h.detected_from) FROM gas_price_history h WHERE h.offer_code = o.code AND h.escalao = g.escalao AND h.ord = g.ord) AS price_detected_at,
      sn.source_published_at, sn.source_url
    FROM offers o
    JOIN gas_prices g ON g.offer_code = o.code
    JOIN suppliers s ON s.code = o.supplier_code
    JOIN snapshots sn ON sn.id = g.snapshot_id
    WHERE o.status = 'active' AND g.escalao = ?
      AND (o.valid_from IS NULL OR o.valid_from <= ?) AND (o.valid_to IS NULL OR o.valid_to >= ?)
    ORDER BY o.code, g.ord`).all(escalao, date, date);
  const seen = new Set();
  return rows.filter((r) => (seen.has(r.code) ? false : seen.add(r.code))).map((r) => {
    const { tf, tv, ...rest } = r;
    return { ...rest, price: { tf, tv } };
  });
}

export function toOffer(r) {
  const { tf, e1, e2, e3, ...rest } = r;
  return { ...rest, price: { tf, e1, e2, e3 } };
}

export function today() {
  // Data civil em Lisboa
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(new Date());
}

export function freshness(db) {
  const lastOk = db.prepare("SELECT * FROM runs WHERE status IN ('published','unchanged') ORDER BY id DESC LIMIT 1").get();
  const lastRun = db.prepare("SELECT * FROM runs WHERE status != 'running' ORDER BY id DESC LIMIT 1").get();
  const snap = db.prepare("SELECT id, source_id, source_url, source_published_at, fetched_at, offers_count, prices_count FROM snapshots WHERE status='published' ORDER BY id DESC LIMIT 1").get();
  const ageHours = lastOk ? (Date.now() - Date.parse(lastOk.finished_at)) / 3600_000 : null;
  return {
    hasData: !!snap,
    lastCheckAt: lastRun?.finished_at || null,
    lastCheckStatus: lastRun?.status || null,
    lastCheckMessage: lastRun?.message || null,
    lastConfirmedAt: lastOk?.finished_at || null,
    sourcePublishedAt: snap?.source_published_at || null,
    sourceUrl: snap?.source_url || null,
    snapshotFetchedAt: snap?.fetched_at || null,
    stale: !snap || ageHours == null || ageHours > config.staleAfterHours,
    staleAfterHours: config.staleAfterHours,
    schedule: config.collectCron,
  };
}
