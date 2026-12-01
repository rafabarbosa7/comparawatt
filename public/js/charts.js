// Gráficos SVG leves, responsivos e interativos (linha com crosshair; barras horizontais).
import { esc } from "./ui.js";

const NS = "http://www.w3.org/2000/svg";
const observers = new WeakMap();
const renders = new Map();

/** Converte "var(--x)" na cor calculada (atributos SVG não resolvem variáveis CSS em todos os browsers). */
function col(c) {
  const m = /^var\((--[\w-]+)\)$/.exec(String(c).trim());
  return m ? getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim() || c : c;
}

/** Redesenha todos os gráficos (ex.: após mudar de tema). */
export function rerenderAll() {
  for (const [el, r] of renders) { if (el.isConnected) r(); else renders.delete(el); }
}

function observe(el, render) {
  renders.set(el, render);
  observers.get(el)?.disconnect();
  let w = el.clientWidth;
  const ro = new ResizeObserver(() => {
    if (Math.abs(el.clientWidth - w) > 4) { w = el.clientWidth; render(); }
  });
  ro.observe(el);
  observers.set(el, ro);
}

function niceTicks(min, max, count = 4) {
  if (min === max) { const pad = Math.abs(min) * 0.1 || 1; min -= pad; max += pad; }
  const span = max - min;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) || step0;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
  return { lo, hi, ticks };
}

function tipEl(container) {
  let t = container.querySelector(".chart-tip");
  if (!t) { t = document.createElement("div"); t.className = "chart-tip"; container.appendChild(t); }
  return t;
}

function placeTip(container, tip, x, y) {
  const cw = container.clientWidth;
  const tw = tip.offsetWidth;
  let left = x + 14;
  if (left + tw > cw) left = x - tw - 14;
  tip.style.left = `${Math.max(0, left)}px`;
  tip.style.top = `${Math.max(0, y - 10)}px`;
}

/**
 * Gráfico de linhas.
 * series: [{ name, color, dashed?, points: [{ x: Date, y: number }] }]
 */
export function lineChart(container, { series, yFormat = (v) => v, xFormat, height = 260, emptyText = "Sem dados." }) {
  const render = () => {
    const all = series.flatMap((s) => s.points.filter((p) => Number.isFinite(p.y)));
    container.querySelectorAll("svg, .chart-tip, .empty").forEach((n) => n.remove());
    if (!all.length) { container.insertAdjacentHTML("beforeend", `<div class="empty">${esc(emptyText)}</div>`); return; }
    const W = Math.max(280, container.clientWidth || 600);
    const H = height;
    const m = { l: 58, r: 18, t: 14, b: 30 };
    const xs = [...new Set(all.map((p) => +p.x))].sort((a, b) => a - b);
    let x0 = xs[0], x1 = xs[xs.length - 1];
    if (x0 === x1) { x0 -= 86400000 * 3; x1 += 86400000 * 3; }
    const ys = all.map((p) => p.y);
    const { lo, hi, ticks } = niceTicks(Math.min(...ys), Math.max(...ys));
    const sx = (x) => m.l + ((x - x0) / (x1 - x0)) * (W - m.l - m.r);
    const sy = (y) => m.t + (1 - (y - lo) / (hi - lo || 1)) * (H - m.t - m.b);
    const fx = xFormat || ((d) => new Date(d).toLocaleDateString("pt-PT", { day: "2-digit", month: "short" }));

    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("width", W);
    svg.setAttribute("height", H);
    let html = "";
    for (const t of ticks) {
      html += `<line class="gridline" x1="${m.l}" x2="${W - m.r}" y1="${sy(t)}" y2="${sy(t)}"/>`;
      html += `<text class="axis-label" x="${m.l - 8}" y="${sy(t) + 4}" text-anchor="end">${esc(yFormat(t))}</text>`;
    }
    const nX = Math.min(xs.length, W < 480 ? 3 : 5);
    const xTicks = xs.length <= nX ? xs : Array.from({ length: nX }, (_, i) => xs[Math.round((i * (xs.length - 1)) / (nX - 1))]);
    for (const t of xTicks) html += `<text class="axis-label" x="${sx(t)}" y="${H - 8}" text-anchor="middle">${esc(fx(t))}</text>`;
    html += `<line class="baseline" x1="${m.l}" x2="${W - m.r}" y1="${H - m.b}" y2="${H - m.b}"/>`;
    for (const s of series) {
      const pts = s.points.filter((p) => Number.isFinite(p.y)).sort((a, b) => a.x - b.x);
      if (pts.length > 1) {
        // degraus: o preço mantém-se até à alteração seguinte
        let d = `M${sx(+pts[0].x)},${sy(pts[0].y)}`;
        for (let i = 1; i < pts.length; i++) d += s.step ? `H${sx(+pts[i].x)}V${sy(pts[i].y)}` : `L${sx(+pts[i].x)},${sy(pts[i].y)}`;
        if (s.step && s.extendTo) d += `H${sx(Math.min(+s.extendTo, x1))}`;
        html += `<path d="${d}" fill="none" stroke="${col(s.color)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" ${s.dashed ? 'stroke-dasharray="6 4"' : ""}/>`;
      }
      if (pts.length <= 40) for (const p of pts) html += `<circle cx="${sx(+p.x)}" cy="${sy(p.y)}" r="4" fill="${col(s.color)}" stroke="${col("var(--surface)")}" stroke-width="2"/>`;
    }
    html += `<line class="crosshair" id="xh" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" visibility="hidden"/>`;
    html += `<rect x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="transparent" class="hit"/>`;
    svg.innerHTML = html;
    container.appendChild(svg);

    const tip = tipEl(container);
    const xh = svg.querySelector("#xh");
    const hit = svg.querySelector(".hit");
    const move = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const px = ((clientX - rect.left) / rect.width) * W;
      const nearest = xs.reduce((b, x) => (Math.abs(sx(x) - px) < Math.abs(sx(b) - px) ? x : b), xs[0]);
      xh.setAttribute("x1", sx(nearest)); xh.setAttribute("x2", sx(nearest)); xh.setAttribute("visibility", "visible");
      const rows = series.map((s) => {
        // valor em vigor nesse instante (último ponto ≤ x)
        const p = s.points.filter((q) => +q.x <= nearest && Number.isFinite(q.y)).sort((a, b) => b.x - a.x)[0];
        return p ? `<div class="tr"><span><i class="sw" data-c="${esc(col(s.color))}"></i>${esc(s.name)}</span><b>${esc(yFormat(p.y, true))}</b></div>` : "";
      }).join("");
      tip.innerHTML = `<div class="tt">${esc(new Date(nearest).toLocaleString("pt-PT", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Lisbon" }))}</div>${rows}`;
      tip.querySelectorAll(".sw").forEach((n) => { n.style.background = n.dataset.c; });
      tip.classList.add("show");
      placeTip(container, tip, (sx(nearest) / W) * rect.width, (m.t / H) * rect.height + 10);
    };
    hit.addEventListener("pointermove", (e) => move(e.clientX));
    hit.addEventListener("pointerdown", (e) => move(e.clientX));
    hit.addEventListener("pointerleave", () => { tip.classList.remove("show"); xh.setAttribute("visibility", "hidden"); });
  };
  render();
  observe(container, render);
}

/**
 * Barras horizontais.
 * items: [{ label, sub, value, tooltip }]
 */
export function barChart(container, { items, valueFormat = (v) => v, refValue = null, refLabel = "", color = "var(--series-1)" }) {
  const render = () => {
    container.querySelectorAll("svg, .chart-tip, .empty").forEach((n) => n.remove());
    if (!items.length) { container.insertAdjacentHTML("beforeend", `<div class="empty">Sem ofertas para mostrar.</div>`); return; }
    const W = Math.max(280, container.clientWidth || 600);
    const narrow = W < 520;
    const rowH = 32, gap = 2;
    const top = refValue != null ? 22 : 6;
    const H = top + items.length * rowH + 8;
    const labelW = narrow ? Math.min(130, W * 0.38) : 190;
    const valueW = 64;
    const maxV = Math.max(...items.map((i) => i.value), refValue || 0) * 1.02;
    const sx = (v) => labelW + (v / maxV) * (W - labelW - valueW);
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("width", W); svg.setAttribute("height", H);
    const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
    const maxChars = Math.floor(labelW / 7.2);
    let html = "";
    items.forEach((it, i) => {
      const y = top + i * rowH + gap;
      const h = rowH - gap * 2 - 6;
      const x0 = labelW, x1 = Math.max(labelW + 6, sx(it.value));
      const r = 4;
      html += `<g class="bar" data-i="${i}">`;
      html += `<rect x="0" y="${y - 2}" width="${W}" height="${rowH}" fill="transparent"/>`;
      html += `<text class="bar-label" x="${labelW - 10}" y="${y + h / 2 + 4}" text-anchor="end">${esc(clip(it.label, maxChars))}</text>`;
      html += `<path d="M${x0},${y} H${x1 - r} Q${x1},${y} ${x1},${y + r} V${y + h - r} Q${x1},${y + h} ${x1 - r},${y + h} H${x0} Z" fill="${col(color)}"/>`;
      html += `<text class="bar-value" x="${x1 + 8}" y="${y + h / 2 + 4}">${esc(valueFormat(it.value))}</text>`;
      html += `</g>`;
    });
    html += `<line class="baseline" x1="${labelW}" x2="${labelW}" y1="${top - 4}" y2="${H - 6}"/>`;
    if (refValue != null) {
      const rx = sx(refValue);
      html += `<line class="ref-line" x1="${rx}" x2="${rx}" y1="${top - 6}" y2="${H - 6}"/>`;
      html += `<text class="ref-text" x="${Math.min(rx, W - 4)}" y="12" text-anchor="${rx > W - 120 ? "end" : "middle"}">${esc(refLabel)}</text>`;
    }
    svg.innerHTML = html;
    container.appendChild(svg);
    const tip = tipEl(container);
    svg.querySelectorAll(".bar").forEach((g) => {
      const it = items[+g.dataset.i];
      const show = (e) => {
        tip.innerHTML = `<div class="tt">${esc(it.label)}</div>${it.sub ? `<div class="tr">${esc(it.sub)}</div>` : ""}<div class="tr"><span>Custo anual</span><b>${esc(valueFormat(it.value, true))}</b></div>${it.tooltip ? `<div class="tr">${esc(it.tooltip)}</div>` : ""}`;
        tip.classList.add("show");
        const rect = container.getBoundingClientRect();
        placeTip(container, tip, e.clientX - rect.left, e.clientY - rect.top);
      };
      g.addEventListener("pointermove", show);
      g.addEventListener("pointerleave", () => tip.classList.remove("show"));
    });
  };
  render();
  observe(container, render);
}
