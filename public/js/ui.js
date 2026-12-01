// Utilitários de interface (sem dependências).

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Escapa texto para inserção segura em HTML (proteção contra injeção). */
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
/** Só aceita URLs http(s) — evita javascript:, data:, etc. */
export const safeHref = (u) => {
  try {
    const url = new URL(String(u || ""), location.origin);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
};

const eur0 = new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR", maximumFractionDigits: 0, minimumFractionDigits: 0 });
const eur2 = new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fmtEur = (n, dec = 0) => (n == null || !Number.isFinite(n) ? "—" : (dec ? eur2 : eur0).format(n));
export const fmtNum = (n, dec = 0) => (n == null || !Number.isFinite(Number(n)) ? "—" : Number(n).toLocaleString("pt-PT", { minimumFractionDigits: dec, maximumFractionDigits: dec }));
export const fmtPrice = (n) => (n == null ? "—" : Number(n).toLocaleString("pt-PT", { minimumFractionDigits: 4, maximumFractionDigits: 4 }));
export const fmtPct = (n, dec = 0) => (n == null ? "—" : `${(n * 100).toLocaleString("pt-PT", { maximumFractionDigits: dec })}%`);
export const fmtKva = (n) => `${Number(n).toLocaleString("pt-PT")} kVA`;

const dtf = new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" });
const df = new Intl.DateTimeFormat("pt-PT", { day: "2-digit", month: "short", year: "numeric", timeZone: "Europe/Lisbon" });
export const fmtDateTime = (iso) => (iso ? dtf.format(new Date(iso)) : "—");
export const fmtDate = (iso) => (iso ? df.format(new Date(iso.length === 10 ? iso + "T12:00:00Z" : iso)) : "—");

const rtf = new Intl.RelativeTimeFormat("pt-PT", { numeric: "auto" });
export function relTime(iso) {
  if (!iso) return "—";
  const s = (Date.parse(iso) - Date.now()) / 1000;
  const a = Math.abs(s);
  if (a < 60) return "agora mesmo";
  if (a < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (a < 86400) return rtf.format(Math.round(s / 3600), "hour");
  return rtf.format(Math.round(s / 86400), "day");
}

export const icon = (name, cls = "") => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

export function initials(name) {
  const words = String(name || "?").replace(/\(.*?\)/g, "").split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2)).toUpperCase();
}

export async function api(path) {
  const res = await fetch(`/api${path}`, { headers: { Accept: "application/json" } });
  let body = null;
  try { body = await res.json(); } catch { /* resposta vazia */ }
  if (!res.ok) throw new Error(body?.error || `Erro ${res.status}`);
  return body;
}

let toastTimer;
export function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3800);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
