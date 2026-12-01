import { esc, safeHref, fmtEur, fmtNum, fmtPrice, fmtPct, fmtKva, fmtDateTime, fmtDate, relTime, icon, initials, api, toast, $, $$ } from "./ui.js";
import { lineChart, barChart, rerenderAll } from "./charts.js";
import { computeBill, rankOffers, computeGasBill, rankGasOffers, gasEscalao, POWER_LEVELS, METERING_LABELS, PERIOD_LABELS, DEFAULT_SHARES } from "/shared/engine.js";
import { parseInvoiceText } from "/shared/invoice-parser.js";

const state = {
  status: null,
  regulatory: null,
  suppliers: [],
  offersCache: new Map(),
  filters: { fixed: false, green: false, noDd: false, ddfe: false, noLoyalty: false, bestPerSupplier: true, restricted: false, dual: false },
  sort: "total",
  lastRun: null,
  extracted: null,
  loaded: {},
  mode: "ele",
};

const PAGES = {
  inicio: "ComparaWatt — compare eletricidade e gás com preços oficiais atualizados",
  comparar: "Comparar tarifários de eletricidade e gás — ComparaWatt",
  historico: "Histórico de preços da eletricidade e gás — ComparaWatt",
  comercializadores: "Comercializadores de eletricidade e gás em Portugal — ComparaWatt",
  metodologia: "Fontes e metodologia — ComparaWatt",
};

/* =========================================================================
   Navegação, tema e estado de atualização
   ========================================================================= */
function route() {
  const id = (location.hash || "#inicio").slice(1).split("?")[0];
  const page = PAGES[id] ? id : "inicio";
  $$(".page").forEach((p) => p.classList.toggle("active", p.dataset.page === page));
  $$(".main-nav a").forEach((a) => (a.dataset.route === page ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  document.title = PAGES[page];
  $("#mainNav").classList.remove("open");
  $("#menuBtn").setAttribute("aria-expanded", "false");
  if (state.routed) { window.scrollTo({ top: 0, behavior: "instant" }); $("#conteudo").focus({ preventScroll: true }); }
  state.routed = true;
  const loaders = { inicio: loadDashboard, comparar: initCompare, historico: loadHistory, comercializadores: loadSuppliersPage, metodologia: loadMethodology };
  loaders[page]?.().catch((e) => { console.error(e); toast(`Não foi possível carregar: ${e.message}`); });
}

function initTheme() {
  const btn = $("#themeBtn");
  const current = () => document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const paint = () => { $("#themeIcon use").setAttribute("href", current() === "dark" ? "#i-sun" : "#i-moon"); };
  btn.addEventListener("click", () => {
    const next = current() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("theme", next); } catch { /* sem armazenamento */ }
    paint();
    rerenderAll();
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { paint(); rerenderAll(); });
  paint();
}

async function loadStatus() {
  try {
    state.status = await api("/status");
  } catch {
    $("#freshText").textContent = "Servidor indisponível";
    $("#freshDot").className = "dot bad";
    return;
  }
  const f = state.status.freshness;
  const dot = $("#freshDot");
  if (!f.hasData) {
    dot.className = "dot warn";
    $("#freshText").textContent = "A aguardar 1.ª recolha";
  } else if (f.stale) {
    dot.className = "dot bad";
    $("#freshText").innerHTML = `Preços confirmados ${esc(relTime(f.lastConfirmedAt))}`;
  } else {
    dot.className = "dot ok";
    $("#freshText").innerHTML = `<span class="pill-text-long">Preços confirmados </span>${esc(relTime(f.lastConfirmedAt))}`;
  }
  $("#freshnessPill").title = `Fonte: ERSE · publicação de ${fmtDateTime(f.sourcePublishedAt)} · última verificação ${fmtDateTime(f.lastCheckAt)} (${f.lastCheckStatus || "—"})`;
  const banner = $("#staleBanner");
  if (!f.hasData) {
    banner.classList.remove("hidden");
    $("#staleText").textContent = "Ainda não existem preços confirmados na base de dados. A recolha automática da fonte oficial está em curso — volte dentro de instantes.";
  } else if (f.stale) {
    banner.classList.remove("hidden");
    $("#staleText").textContent = `Atenção: não foi possível confirmar os preços na fonte oficial nas últimas ${f.staleAfterHours} horas. Os valores apresentados foram confirmados pela última vez em ${fmtDateTime(f.lastConfirmedAt)} e podem estar desatualizados.`;
  } else banner.classList.add("hidden");
  $("#footerFresh").textContent = f.hasData ? `Última publicação oficial: ${fmtDateTime(f.sourcePublishedAt)} · Preços verificados ${relTime(f.lastConfirmedAt)}.` : "";
}

async function getRegulatory() {
  state.regulatory ||= await api("/regulatory");
  return state.regulatory;
}
async function getSuppliers() {
  if (!state.suppliers.length) state.suppliers = (await api("/suppliers")).suppliers;
  return state.suppliers;
}
async function getOffers(power, metering) {
  const key = `${power}|${metering}`;
  const hit = state.offersCache.get(key);
  if (hit && Date.now() - hit.t < 10 * 60_000) return hit.data;
  const data = await api(`/offers?power=${power}&metering=${metering}`);
  state.offersCache.set(key, { t: Date.now(), data });
  return data;
}

async function getGasOffers(escalao) {
  const key = `gas|${escalao}`;
  const hit = state.offersCache.get(key);
  if (hit && Date.now() - hit.t < 10 * 60_000) return hit.data;
  const data = await api(`/gas/offers?escalao=${escalao}`);
  state.offersCache.set(key, { t: Date.now(), data });
  return data;
}

const supplierName = (code) => state.suppliers.find((s) => s.code === code)?.name || code;

/* =========================================================================
   Painel inicial
   ========================================================================= */
async function loadDashboard() {
  const [d] = await Promise.all([api("/dashboard"), getSuppliers()]);
  const mk = d.market;
  const best = d.best;
  const p = d.profile;
  const profileTxt = `${fmtKva(p.power)} · ${METERING_LABELS[p.metering]} · ${fmtNum(p.kwh)} kWh/ano`;

  // Melhor tarifa
  $("#bestCard").innerHTML = best ? `
    <div class="label">${icon("check")} Melhor tarifa hoje</div>
    <div class="supplier">${esc(best.supplier_name)}</div>
    <div class="offer">${esc(best.name)}</div>
    <div class="mt-16 big-amount num">${fmtEur(best.bill.perMonth)}<small> /mês</small></div>
    <div class="fine">${fmtEur(best.bill.total)} por ano, com IVA · perfil ${esc(profileTxt)}</div>
    <div class="best-metrics">
      <div class="metric"><div class="k">Energia</div><div class="v num">${fmtPrice(best.price.e1)}</div></div>
      <div class="metric"><div class="k">Potência/dia</div><div class="v num">${fmtPrice(best.price.tf)}</div></div>
      <div class="metric"><div class="k">vs. regulada</div><div class="v num">${d.turBill ? fmtEur(d.turBill.total - best.bill.total) : "—"}</div></div>
    </div>
    <div class="row-between">
      <span class="source-line">${icon("shield")} ERSE · confirmado ${esc(relTime(best.price_last_confirmed))}</span>
      <a class="btn btn-primary btn-sm" href="#comparar">Comparar com a minha fatura</a>
    </div>` : `<div class="label">Melhor tarifa</div><p class="mt-12">Ainda sem preços confirmados. A recolha automática está em curso.</p>`;

  // KPIs
  const kpis = [
    ["database", "Ofertas em vigor", mk ? fmtNum(mk.activeOffers) : "—", mk ? `${fmtNum(mk.suppliers)} comercializadores` : ""],
    ["bolt", "Preço mediano da energia", mk ? `${fmtPrice(mk.medianEnergy)} €` : "—", mk ? `por kWh · mínimo ${fmtPrice(mk.minEnergy)} €` : ""],
    ["leaf", "Ofertas 100% renováveis", mk ? fmtPct(mk.renewableShare) : "—", mk ? `${fmtPct(mk.indexedShare)} indexadas ao mercado` : ""],
    ["refresh", "Alterações (30 dias)", fmtNum(Object.values(d.changes30).reduce((a, b) => a + b, 0)), `${fmtNum(d.changes30.price_change || 0)} de preço · ${fmtNum(d.changes30.new_offer || 0)} novas ofertas`],
  ];
  $("#kpis").innerHTML = kpis.map(([ic, k, v, s]) => `<div class="card kpi"><div class="k">${icon(ic)}${esc(k)}</div><div class="v num">${esc(v)}</div><div class="d">${esc(s)}</div></div>`).join("");

  // Oportunidades
  const opp = d.opportunities || [];
  $("#oppSub").textContent = `Melhor oferta de cada comercializador · ${profileTxt}`;
  barChart($("#oppChart"), {
    items: opp.map((o) => ({ label: o.supplier_name, sub: o.name, value: o.bill.total, tooltip: o.savingVsTur != null ? `Poupança vs. regulada: ${fmtEur(o.savingVsTur)}/ano` : "" })),
    valueFormat: (v) => fmtEur(v),
    refValue: d.turBill?.total ?? null,
    refLabel: d.turBill ? `Regulada ${fmtEur(d.turBill.total)}` : "",
  });
  $("#oppNote").textContent = d.turBill ? `Linha tracejada: tarifa regulada (SU Eletricidade), ${fmtEur(d.turBill.total)}/ano. Valores com IVA, impostos e taxas.` : "";

  // Evolução do mercado
  const hist = await api("/history/market");
  renderMarketChart($("#marketChart"), $("#marketLegend"), hist.points, "cost");
  $("#marketNote").textContent = hist.points.length < 2
    ? `O histórico começou a ser registado em ${fmtDate(hist.points[0]?.at)}. Cada nova publicação oficial acrescenta um ponto.`
    : `${hist.points.length} publicações oficiais registadas desde ${fmtDate(hist.points[0].at)}.`;

  // Alterações recentes
  $("#recentFeed").innerHTML = d.recentChanges.length ? d.recentChanges.map(changeFeedItem).join("") :
    `<li><span class="ic">${icon("clock")}</span><div><div class="t">Sem alterações registadas ainda</div><div class="s">A primeira recolha estabelece a linha de base. As alterações seguintes aparecem aqui automaticamente.</div></div></li>`;

  // Comercializadores
  $("#supSub").textContent = `${state.suppliers.length} comercializadores com ofertas domésticas em vigor`;
  // Gás natural
  const g = d.gas;
  if (g?.best) {
    const gp = g.profile;
    const saving = g.regulatedBill ? g.regulatedBill.total - g.best.bill.total : null;
    $("#gasSub").textContent = `Melhor oferta de cada comercializador · ${gp.escalao}.º escalão · ${fmtNum(gp.kwh)} kWh/ano (perfil ERSE "casal com dois filhos")`;
    $("#gasBest").innerHTML = `<div class="gas-best"><div class="label fine">Mais barata hoje</div><div class="supplier">${esc(g.best.supplier_name)}</div><div class="offer">${esc(g.best.name)}</div>
      <div class="big-amount num">${fmtEur(g.best.bill.perMonth)}<small> /mês</small></div><div class="fine">${fmtEur(g.best.bill.total)} por ano com IVA e ISP${saving != null && Math.abs(saving) >= 1 ? ` · ${saving > 0 ? `${fmtEur(saving)} abaixo` : `${fmtEur(-saving)} acima`} da tarifa regulada` : ""}</div></div>`;
    barChart($("#gasChart"), {
      items: g.opportunities.map((o) => ({ label: o.supplier_name, sub: o.name, value: o.bill.total, tooltip: `${fmtEur(o.bill.perMonth)}/mês` })),
      valueFormat: (v) => fmtEur(v),
      refValue: g.regulatedBill?.total ?? null,
      refLabel: g.regulatedBill ? `Regulada ${fmtEur(g.regulatedBill.total)}` : "",
    });
    $("#gasNote").textContent = `Ofertas públicas só de gás. A tarifa regulada de gás (CUR) continua disponível para todos os consumidores domésticos. Valores com IVA e ISP; a taxa de ocupação do subsolo depende do município e não está incluída.`;
  } else {
    $("#gasBest").innerHTML = `<div class="empty">Ainda sem preços de gás confirmados.</div>`;
  }

  $("#supplierCloud").innerHTML = state.suppliers.slice(0, 16).map((s) =>
    `<a href="#historico" data-sup="${esc(s.code)}"><span class="avatar">${esc(initials(s.name))}</span>${esc(s.name)}</a>`).join("");
}

function renderMarketChart(el, legendEl, points, metric) {
  const P = points.map((p) => ({ ...p, x: new Date(p.at), gasBest: p.gas?.bestCost, gasMedian: p.gas?.medianCost, gasRegulated: p.gas?.regulatedCost }));
  const defs = {
    cost: { fmt: (v) => fmtEur(v), series: [["Melhor oferta", "var(--series-1)", "bestCost"], ["Mediana do mercado", "var(--series-2)", "medianCost"], ["Tarifa regulada", "var(--series-3)", "turCost"]] },
    energy: { fmt: (v) => `${fmtPrice(v)} €`, series: [["Mínimo", "var(--series-1)", "minEnergy"], ["Mediana", "var(--series-2)", "medianEnergy"], ["Tarifa regulada", "var(--series-3)", "turEnergy"]] },
    power: { fmt: (v) => `${fmtPrice(v)} €`, series: [["Mediana", "var(--series-2)", "medianPowerTerm"], ["Tarifa regulada", "var(--series-3)", "turPowerTerm"]] },
    gas: { fmt: (v) => fmtEur(v), series: [["Gás: melhor oferta", "var(--series-1)", "gasBest"], ["Gás: mediana", "var(--series-2)", "gasMedian"], ["Gás: tarifa regulada", "var(--series-3)", "gasRegulated"]] },
  }[metric];
  legendEl.innerHTML = defs.series.map(([n, c]) => `<span><i data-c="${c}"></i>${esc(n)}</span>`).join("");
  legendEl.querySelectorAll("i").forEach((i) => { i.style.background = i.dataset.c; });
  lineChart(el, {
    series: defs.series.map(([name, color, key]) => ({ name, color, points: P.map((p) => ({ x: p.x, y: p[key] })) })),
    yFormat: (v, tip) => (metric === "cost" || metric === "gas" ? fmtEur(v) : tip ? `${fmtPrice(v)} €` : fmtNum(v, 3)),
    emptyText: "O histórico de mercado aparece após a primeira recolha.",
  });
}

const FIELD_LABELS = {
  tf: "termo de potência", e1: "energia", e2: "energia (2.º período)", e3: "energia (3.º período)", name: "nome", valid_from: "início de validade",
  valid_to: "fim de validade", indexed: "indexação", renewable: "origem renovável", restricted: "restrições", loyalty: "fidelização",
  dd_required: "débito direto obrigatório", efatura_required: "fatura eletrónica obrigatória", services_cost_vat: "custo de serviços",
  refund_fixed: "reembolso fixo", refund_tf_pct: "desconto potência", refund_tw_pct: "desconto energia", refund_w: "desconto €/kWh",
  newclient_fixed: "desconto de boas-vindas", newclient_tf_pct: "desc. novo cliente (potência)", newclient_tw_pct: "desc. novo cliente (energia)",
  newclient_w: "desc. novo cliente €/kWh", duration_months: "duração do contrato", text_offer: "descrição da campanha",
};
function fieldLabel(c) {
  if (c.field && /^e[123]$/.test(c.field) && c.metering) return `energia ${PERIOD_LABELS[c.metering][Number(c.field[1]) - 1].toLowerCase()}`;
  return FIELD_LABELS[c.field] || c.field;
}
function changeText(c) {
  const sup = c.supplier_name || c.supplier_code;
  switch (c.type) {
    case "price_change": {
      const up = Number(c.new_value) > Number(c.old_value);
      if (c.energy === "gas") return { ic: up ? "up" : "down", cls: up ? "up" : "down", t: `${sup}: gás — ${c.field === "tf" ? "termo fixo" : "energia"} ${up ? "subiu" : "desceu"} de ${fmtPrice(c.old_value)} € para ${fmtPrice(c.new_value)} €`, s: `${c.offer_name || c.offer_code} · ${c.escalao}.º escalão` };
      return { ic: up ? "up" : "down", cls: up ? "up" : "down", t: `${sup}: ${fieldLabel(c)} ${up ? "subiu" : "desceu"} de ${fmtPrice(c.old_value)} € para ${fmtPrice(c.new_value)} €`, s: `${c.offer_name || c.offer_code} · ${fmtKva(c.power)} ${METERING_LABELS[c.metering]}` };
    }
    case "new_offer": return { ic: "plus", cls: "new", t: `${sup}: nova oferta`, s: c.offer_name || c.new_value };
    case "offer_removed": return { ic: "minus", cls: "", t: `${sup}: oferta retirada`, s: c.offer_name || c.old_value };
    case "new_supplier": return { ic: "users", cls: "new", t: `Novo comercializador: ${c.new_value}`, s: "" };
    default: return { ic: "edit", cls: "", t: `${sup}: alterou ${fieldLabel(c)}`, s: c.offer_name || c.offer_code };
  }
}
function changeFeedItem(c) {
  const x = changeText(c);
  return `<li><span class="ic ${x.cls}">${icon(x.ic)}</span><div><div class="t">${esc(x.t)}</div><div class="s">${esc(x.s)} · detetado ${esc(relTime(c.detected_at))}${c.effective_date ? ` · em vigor desde ${esc(fmtDate(c.effective_date))}` : ""}</div></div></li>`;
}

/* =========================================================================
   Comparador
   ========================================================================= */
async function initCompare() {
  if (state.loaded.compare) return;
  state.loaded.compare = true;
  await Promise.all([getSuppliers(), getRegulatory()]);
  $("#fPower").innerHTML = POWER_LEVELS.map((p) => `<option value="${p}" ${p === 3.45 ? "selected" : ""}>${fmtKva(p)}</option>`).join("");
  fillSupplierSelect();
  renderMeteringInputs();
  updateAnnualHint();

  $("#energySwitch").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setEnergy(b.dataset.e); });
  $("#fMetering").addEventListener("change", () => { renderMeteringInputs(); updateAnnualHint(); });
  $("#fPower").addEventListener("change", () => { loadCurrentOfferChoices(); });
  $("#fEscalao").addEventListener("change", () => { loadCurrentOfferChoices(); updateAnnualHint(); });
  $("#fSupplier").addEventListener("change", () => { loadCurrentOfferChoices(); });
  ["#fKwh", "#fDays"].forEach((s) => $(s).addEventListener("input", updateAnnualHint));
  $("#profileForm").addEventListener("submit", (e) => { e.preventDefault(); compare(); });
  $("#btnReset").addEventListener("click", resetForm);

  // Upload
  const dz = $("#dropzone"), input = $("#fileInput");
  input.addEventListener("change", () => input.files[0] && handleFile(input.files[0]));
  dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("dragover"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
  dz.addEventListener("drop", (e) => {
    e.preventDefault(); dz.classList.remove("dragover");
    if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
  });

  // Filtros e ordenação
  $("#filters").addEventListener("click", (e) => {
    const b = e.target.closest(".filter-chip");
    if (!b) return;
    const k = b.dataset.filter;
    state.filters[k] = !state.filters[k];
    b.setAttribute("aria-pressed", String(state.filters[k]));
    if (state.lastRun) renderResults();
  });
  $("#sortSel").addEventListener("change", (e) => { state.sort = e.target.value; if (state.lastRun) renderResults(); });
  $("#resultsBody").addEventListener("click", toggleDetail);
  $("#resultsBody").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleDetail(e); } });
  $("#resultCards").addEventListener("click", (e) => {
    const b = e.target.closest("[data-card-detail]");
    if (!b) return;
    const box = b.closest(".rcard").querySelector(".detail-inner");
    box.classList.toggle("hidden");
    b.setAttribute("aria-expanded", String(!box.classList.contains("hidden")));
  });
  if (state.pendingEnergy) { setEnergy(state.pendingEnergy); state.pendingEnergy = null; }
}

const isGas = () => state.mode === "gas";

function fillSupplierSelect() {
  const list = state.suppliers.filter((s) => (isGas() ? s.gas_offers > 0 : s.ele_offers > 0));
  const keep = $("#fSupplier").value;
  $("#fSupplier").innerHTML = `<option value="">Não sei / outro</option>` + list.map((s) => `<option value="${esc(s.code)}">${esc(s.name)}</option>`).join("");
  if (list.some((s) => s.code === keep)) $("#fSupplier").value = keep;
}

/** Alterna entre eletricidade e gás natural. */
function setEnergy(mode) {
  if (mode !== "ele" && mode !== "gas") return;
  state.mode = mode;
  $$("#energySwitch button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.e === mode)));
  $$(".ele-only").forEach((el) => el.classList.toggle("hidden", mode === "gas"));
  $$(".gas-only").forEach((el) => el.classList.toggle("hidden", mode !== "gas"));
  $("#h-comparar").textContent = mode === "gas" ? "Encontre o tarifário de gás natural mais barato" : "Encontre o tarifário mais barato para si";
  $("#sortSel").querySelector('option[value="e1"]').value = mode === "gas" ? "tv" : "e1";
  $("#sortSel").querySelector('option[value="tf"]').textContent = mode === "gas" ? "Termo fixo" : "Termo de potência";
  if (state.sort === "e1" || state.sort === "tv") state.sort = mode === "gas" ? "tv" : "e1";
  if (mode === "gas" && state.filters.green) { state.filters.green = false; $('[data-filter="green"]').setAttribute("aria-pressed", "false"); }
  fillSupplierSelect();
  $$(".field.extracted").forEach((f) => f.classList.remove("extracted"));
  $$(".xbadge").forEach((b) => b.remove());
  renderMeteringInputs();
  updateAnnualHint();
  $("#results").classList.add("hidden");
  $("#resultsEmpty").classList.remove("hidden");
  state.lastRun = null;
}

function meteringVal() { return isGas() ? 1 : Number($("#fMetering").value); }

function escalaoVal() {
  const v = $("#fEscalao").value;
  if (v !== "auto") return Number(v);
  const kwh = Number($("#fKwh").value), days = Number($("#fDays").value) || 30;
  return state.regulatory ? gasEscalao(kwh * 365 / days, state.regulatory) : 2;
}

function renderMeteringInputs() {
  const m = meteringVal();
  const labels = PERIOD_LABELS[m];
  $("#sharesBox").classList.toggle("hidden", m === 1);
  let defaults = m === 2 ? [100 - DEFAULT_SHARES.vazio * 100, DEFAULT_SHARES.vazio * 100] : m === 3 ? [20, 40, 40] : [100];
  // Consumo medido pelo contador por período (lido da fatura), mesmo que o contrato atual seja simples
  const mp = state.extracted?.fields.measuredByPeriod;
  if (mp && m > 1) {
    const v = mp.vazio || 0, p = mp.ponta || 0, c = mp.cheias || 0, fv = mp.foraVazio ?? p + c, tot = v + fv;
    if (tot > 0) defaults = m === 2 ? [Math.round(fv / tot * 100), Math.round(v / tot * 100)] : [Math.round(p / tot * 100), Math.round(c / tot * 100), Math.round(v / tot * 100)];
  }
  $("#sharesInputs").innerHTML = m === 1 ? "" : labels.map((l, i) => `
    <div class="field" data-f="kwhByPeriod"><label for="fShare${i}">${esc(l)}</label>
      <div class="input-suffix"><input type="number" id="fShare${i}" min="0" max="100" step="1" value="${defaults[i]}" data-share /><span>%</span></div></div>`).join("");
  const curOffer = `<div class="field full hidden" id="curOfferBox"><label for="fCurOffer">O seu tarifário (preenche os preços oficiais)</label><select id="fCurOffer"></select></div>`;
  $("#currentPrices").innerHTML = isGas() ? `${curOffer}
    <div class="field" data-f="energyPrices"><label for="fE0">Energia</label>
      <div class="input-suffix"><input type="number" id="fE0" min="0" max="1" step="0.0001" inputmode="decimal" placeholder="ex.: 0,0950" /><span>€/kWh</span></div></div>
    <div class="field" data-f="powerPrice"><label for="fTf">Termo fixo</label>
      <div class="input-suffix"><input type="number" id="fTf" min="0" max="5" step="0.0001" inputmode="decimal" placeholder="ex.: 0,1250" /><span>€/dia</span></div></div>
    <div class="field full" data-f="tos"><label for="fTos">Taxa de ocupação do subsolo (TOS) no período</label>
      <div class="input-suffix"><input type="number" id="fTos" min="0" max="100" step="0.01" inputmode="decimal" placeholder="0,00" /><span>€ s/ IVA</span></div>
      <p class="hint">Depende do município; está na fatura. É igual em todos os comercializadores.</p></div>` : `${curOffer}
    ${labels.map((l, i) => `<div class="field" data-f="energyPrices"><label for="fE${i}">Energia ${m === 1 ? "" : esc(l.toLowerCase())}</label>
      <div class="input-suffix"><input type="number" id="fE${i}" min="0" max="2" step="0.0001" inputmode="decimal" placeholder="ex.: 0,1650" /><span>€/kWh</span></div></div>`).join("")}
    <div class="field" data-f="powerPrice"><label for="fTf">Termo de potência</label>
      <div class="input-suffix"><input type="number" id="fTf" min="0" max="10" step="0.0001" inputmode="decimal" placeholder="ex.: 0,2900" /><span>€/dia</span></div></div>`;
  $$("[data-share]").forEach((inp, i, all) => inp.addEventListener("input", () => {
    if (all.length === 2) all[1 - i].value = Math.max(0, 100 - Number(inp.value || 0));
  }));
  $("#fCurOffer").addEventListener("change", fillPricesFromOffer);
  loadCurrentOfferChoices();
}

async function offersForForm() {
  return isGas() ? getGasOffers(escalaoVal()) : getOffers(Number($("#fPower").value), meteringVal());
}

async function loadCurrentOfferChoices() {
  const sup = $("#fSupplier").value;
  const box = $("#curOfferBox");
  if (!sup || !box) { box?.classList.add("hidden"); return; }
  const { offers } = await offersForForm();
  const own = offers.filter((o) => o.supplier_code === sup).sort((a, b) => a.name.localeCompare(b.name, "pt"));
  if (!own.length) { box.classList.add("hidden"); return; }
  $("#fCurOffer").innerHTML = `<option value="">— escolher (opcional) —</option>` + own.map((o) => `<option value="${esc(o.code)}">${esc(o.name)}${o.supply === "DUAL" ? " (dual)" : ""}</option>`).join("");
  box.classList.remove("hidden");
}

async function fillPricesFromOffer() {
  const code = $("#fCurOffer").value;
  if (!code) return;
  const { offers } = await offersForForm();
  const o = offers.find((x) => x.code === code);
  if (!o) return;
  if (isGas()) $("#fE0").value = o.price.tv;
  else ["e1", "e2", "e3"].slice(0, meteringVal()).forEach((k, i) => { $(`#fE${i}`).value = o.price[k]; });
  $("#fTf").value = o.price.tf;
  toast(`Preços oficiais de “${o.name}” preenchidos (confirmados ${relTime(o.price_last_confirmed)}).`);
}

function updateAnnualHint() {
  const kwh = Number($("#fKwh").value), days = Number($("#fDays").value);
  if (!(kwh > 0 && days > 0)) { $("#annualHint").textContent = ""; return; }
  const annual = kwh * 365 / days;
  let t = `≈ ${fmtNum(annual)} kWh por ano (${fmtNum(kwh * 30 / days)} kWh por mês).`;
  if (isGas() && state.regulatory) {
    const m3 = annual / (state.regulatory.gas?.kwhPerM3 || 11.67);
    t += ` ≈ ${fmtNum(m3)} m³/ano → ${gasEscalao(annual, state.regulatory)}.º escalão${$("#fEscalao").value !== "auto" ? ` (escolhido: ${$("#fEscalao").value}.º)` : ""}.`;
  }
  $("#annualHint").textContent = t;
}

function resetForm() {
  $("#profileForm").reset();
  $("#fPower").value = "3.45";
  $("#fMetering").value = "1";
  $("#fEscalao").value = "auto";
  state.extracted = null;
  renderMeteringInputs();
  updateAnnualHint();
  $$(".field.extracted").forEach((f) => f.classList.remove("extracted"));
  $$(".xbadge").forEach((b) => b.remove());
  $("#extractBox").classList.add("hidden");
  $("#dropzone").classList.remove("has-file");
  $("#fileInput").value = "";
  $("#results").classList.add("hidden");
  $("#resultsEmpty").classList.remove("hidden");
  state.lastRun = null;
  setStep(1);
}

function setStep(n) {
  $$("#stepper li").forEach((li) => {
    const s = Number(li.dataset.step);
    li.className = s < n ? "done" : s === n ? "current" : "";
    if (s === n) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
  });
}

async function handleFile(file) {
  const box = $("#extractBox"), status = $("#extractStatus"), bar = $("#extractProgress > div");
  box.classList.remove("hidden");
  $("#foundList").innerHTML = "";
  $("#dropzone").classList.add("has-file");
  status.innerHTML = `<span class="spinner"></span> A ler <strong>${esc(file.name)}</strong>…`;
  bar.style.width = "3%";
  try {
    const { readInvoice } = await import("./invoice.js");
    const out = await readInvoice(file, ({ stage, pct }) => {
      status.innerHTML = `<span class="spinner"></span> ${esc(stage)}`;
      bar.style.width = `${Math.round(pct * 100)}%`;
    });
    let { result } = out;
    // Fatura só de gás com o comparador em eletricidade (ou vice-versa): muda de modo automaticamente.
    if (result.hasGas && !result.hasEle && !isGas()) setEnergy("gas");
    else if (result.hasEle && !result.hasGas && isGas()) setEnergy("ele");
    if (out.text && result.fields.energyType !== state.mode) result = parseInvoiceText(out.text, { energy: state.mode });
    bar.style.width = "100%";
    applyExtraction(result);
    const n = result.found;
    const dualNote = result.fields.dual ? ` Esta fatura tem eletricidade e gás: estamos a ler a parte de <strong>${isGas() ? "gás natural" : "eletricidade"}</strong>${out.text ? ` — <button type="button" class="btn btn-text btn-sm" id="readOther">ler ${isGas() ? "eletricidade" : "gás"}</button>` : ""}.` : "";
    status.innerHTML = n
      ? `${icon("check")} <span><strong>${n} dados encontrados</strong> (${out.method === "ocr" ? "reconhecimento ótico" : "texto do PDF"}). Confirme os campos assinalados a verde.${dualNote}</span>`
      : `<strong>Não conseguimos identificar dados nesta fatura.</strong> Preencha os campos manualmente.`;
    $("#readOther")?.addEventListener("click", () => {
      setEnergy(isGas() ? "ele" : "gas");
      const r2 = parseInvoiceText(out.text, { energy: state.mode });
      applyExtraction(r2);
      $("#extractBox").classList.remove("hidden");
      status.innerHTML = `${icon("check")} <span><strong>${r2.found} dados encontrados</strong> na parte de ${isGas() ? "gás natural" : "eletricidade"}.</span>`;
    });
    setStep(2);
    if (n) $("#profileForm").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) {
    console.error(e);
    status.innerHTML = `<span class="tag tag-warn">${icon("alert")} ${esc(e.message || "Erro na leitura")}</span> Pode preencher os dados manualmente.`;
    bar.style.width = "0";
  }
}

const FOUND_LABELS = {
  supplier: "Comercializador", power: "Potência", metering: "Opção horária", escalao: "Escalão", periodStart: "Período", days: "Dias",
  kwhTotal: "Consumo", m3: "m³", kwhByPeriod: "kWh por período", energyPrices: "Preço energia", powerPrice: "Termo fixo / potência", tos: "TOS", totalAmount: "Total",
};

function markExtracted(fieldKey) {
  $$(`[data-f="${fieldKey}"]`).forEach((f) => {
    f.classList.add("extracted");
    const lab = f.querySelector("label");
    if (lab && !lab.querySelector(".xbadge")) lab.insertAdjacentHTML("beforeend", `<span class="xbadge">da fatura</span>`);
  });
}

function applyExtraction(r) {
  const f = r.fields;
  state.extracted = r;
  if (!isGas()) {
    if (f.power) { $("#fPower").value = String(f.power); markExtracted("power"); }
    if (f.metering) { $("#fMetering").value = String(f.metering); }
  } else if (f.escalao) { $("#fEscalao").value = String(f.escalao); markExtracted("escalao"); }
  renderMeteringInputs();
  if (!isGas() && f.metering && r.confidence.metering !== "baixa") markExtracted("metering");
  if (f.supplier && [...$("#fSupplier").options].some((o) => o.value === f.supplier)) { $("#fSupplier").value = f.supplier; markExtracted("supplier"); loadCurrentOfferChoices(); }
  if (f.days) { $("#fDays").value = f.days; markExtracted("days"); }
  if (f.kwhTotal) { $("#fKwh").value = f.kwhTotal; markExtracted("kwhTotal"); }
  if (!isGas() && f.kwhByPeriod && f.kwhByPeriod.length > 1) {
    const total = f.kwhByPeriod.reduce((a, b) => a + b, 0);
    if (total > 0) {
      f.kwhByPeriod.forEach((k, i) => { const el = $(`#fShare${i}`); if (el) el.value = Math.round((k / total) * 100); });
      markExtracted("kwhByPeriod");
    }
  }
  if (f.energyPrices) { f.energyPrices.forEach((p, i) => { if (p != null && $(`#fE${i}`)) $(`#fE${i}`).value = p; }); markExtracted("energyPrices"); }
  if (f.powerPrice) { $("#fTf").value = f.powerPrice; markExtracted("powerPrice"); }
  if (isGas() && f.tos && $("#fTos")) { $("#fTos").value = f.tos; markExtracted("tos"); }
  if (f.totalAmount) { $("#fTotal").value = f.totalAmount; markExtracted("totalAmount"); }
  updateAnnualHint();
  $("#foundList").innerHTML = Object.keys(FOUND_LABELS).filter((k) => f[k] != null && (k !== "metering" || !isGas()))
    .map((k) => `<span class="tag ${r.confidence[k] === "alta" ? "tag-green" : "tag-warn"}" title="Confiança ${esc(r.confidence[k])}">${icon("check")}${esc(FOUND_LABELS[k])}</span>`).join("")
    + (f.pricesIncludeVat ? `<span class="tag tag-warn">${icon("alert")}Preços da fatura parecem incluir IVA — confirme</span>` : "")
    + (f.discountPct ? `<span class="tag tag-blue" title="Preço efetivo = total após desconto ÷ quantidade">${icon("tag")}Desconto de ${esc(f.discountPct)}% já incluído nos preços</span>` : "");
  const mp = f.measuredByPeriod;
  if (!isGas() && mp && (f.metering || 1) === 1) {
    const tot = (mp.vazio || 0) + (mp.ponta || 0) + (mp.cheias || 0) + (mp.foraVazio || 0);
    if (tot > 0 && mp.vazio != null) {
      $("#foundList").insertAdjacentHTML("beforeend", `<p class="fine mt-8">${icon("info")} O seu contador regista ${esc(Math.round(mp.vazio / tot * 100))}% do consumo em horas de vazio. Ao escolher bi-horária ou tri-horária, usamos esta repartição real.</p>`);
    }
  }
}

function readProfile() {
  const kwh = Number($("#fKwh").value);
  const days = Number($("#fDays").value);
  if (!(kwh > 0 && kwh < 200000)) throw new Error("Indique um consumo válido em kWh.");
  if (!(days >= 1 && days <= 400)) throw new Error("Indique o número de dias faturados (1 a 400).");
  const common = {
    opts: { applyNewClient: $("#fNewClient").checked, applyRefunds: $("#fRefunds").checked, includeServices: $("#fServices").checked, currentSupplier: $("#fSupplier").value || null },
    totalAmount: Number($("#fTotal").value) || null,
    supplier: $("#fSupplier").value || null,
  };
  if (isGas()) {
    const tv = Number($("#fE0").value), tf = Number($("#fTf").value);
    const hasCurrent = tv > 0 && tv < 1 && tf >= 0 && tf < 5 && $("#fTf").value !== "";
    return { ...common, mode: "gas", profile: { kwh, days, escalao: escalaoVal(), tos: Number($("#fTos")?.value) || 0 }, current: hasCurrent ? { price: { tf, tv } } : null };
  }
  const power = Number($("#fPower").value);
  const metering = meteringVal();
  let shares = DEFAULT_SHARES;
  if (metering > 1) {
    const vals = $$("[data-share]").map((i) => Math.max(0, Number(i.value) || 0));
    const sum = vals.reduce((a, b) => a + b, 0);
    if (!(sum > 0)) throw new Error("Indique a repartição do consumo pelos períodos.");
    shares = metering === 2 ? { vazio: vals[1] / sum } : { ponta: vals[0] / sum, vazio: vals[2] / sum };
  }
  const e = [0, 1, 2].slice(0, metering).map((i) => Number($(`#fE${i}`)?.value));
  const tf = Number($("#fTf").value);
  const hasCurrent = e.every((x) => x > 0 && x < 2) && tf > 0 && tf < 10;
  return {
    ...common, mode: "ele",
    profile: { power, metering, kwh, days, shares, largeFamily: $("#fFamily").checked, includeCav: $("#fCav").value === "1" },
    current: hasCurrent ? { price: { tf, e1: e[0], e2: e[1] ?? null, e3: e[2] ?? null } } : null,
  };
}

async function compare() {
  let input;
  try { input = readProfile(); } catch (e) { toast(e.message); return; }
  const btn = $("#btnCompare");
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span> A calcular…`;
  try {
    const [data, reg] = await Promise.all([
      input.mode === "gas" ? getGasOffers(input.profile.escalao) : getOffers(input.profile.power, input.profile.metering),
      getRegulatory(),
    ]);
    state.lastRun = { ...input, data, reg };
    renderResults();
    setStep(3);
    $("#resultsEmpty").classList.add("hidden");
    $("#results").classList.remove("hidden");
    if (matchMedia("(max-width: 1080px)").matches) $("#results").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) {
    toast(e.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = `Comparar ofertas${icon("arrow")}`;
  }
}

function applyFilters(offers, gas) {
  const f = state.filters;
  return offers.filter((o) => {
    if (gas && o.segment === "Ndom") return false;
    if (!f.dual && o.supply === "DUAL") return false;
    if (!f.restricted && o.restricted) return false;
    if (f.fixed && o.indexed) return false;
    if (!gas && f.green && !o.renewable) return false;
    if (f.noDd && o.dd_required) return false;
    if (f.ddfe && !(o.dd_required && o.efatura_required)) return false;
    if (f.noLoyalty && o.loyalty) return false;
    return true;
  });
}

function offerTags(o, gas = false, mine = false) {
  const t = [];
  if (mine) t.push(`<span class="tag tag-warn">${icon("check")}O seu tarifário</span>`);
  if (o.supplier_code === "TUR" || o.supplier_code === "CUR") t.push(`<span class="tag tag-gray">Regulada</span>`);
  t.push(o.indexed ? `<span class="tag tag-warn">Indexado</span>` : `<span class="tag">Preço fixo</span>`);
  if (!gas && o.renewable) t.push(`<span class="tag tag-green">${icon("leaf")}Verde</span>`);
  if (o.dd_required && o.efatura_required) t.push(`<span class="tag tag-blue">DD + FE</span>`);
  else if (o.dd_required) t.push(`<span class="tag tag-blue">Débito direto</span>`);
  else if (o.efatura_required) t.push(`<span class="tag tag-blue">Fatura eletrónica</span>`);
  if (o.loyalty) t.push(`<span class="tag tag-warn">Fidelização</span>`);
  if (o.restricted) t.push(`<span class="tag tag-warn">Condicionada</span>`);
  if (o.supply === "DUAL") t.push(`<span class="tag">Luz + gás</span>`);
  if (o.newclient_fixed > 0 && !mine && (!gas || o.supply === "GN")) t.push(`<span class="tag tag-green">${icon("tag")}Boas-vindas</span>`);
  return t.join(" ");
}

function renderResults() {
  const { profile, current, opts, data, reg, totalAmount, supplier, mode } = state.lastRun;
  const gas = mode === "gas";
  const rank = gas ? rankGasOffers : rankOffers;
  const bill = gas ? computeGasBill : computeBill;
  const regCode = gas ? "CUR" : "TUR";
  const filtered = applyFilters(data.offers, gas);
  const ranked = rank(filtered, profile, reg, { ...opts, bestPerSupplier: state.filters.bestPerSupplier }, current);
  let rows = ranked.rows;
  if (state.sort !== "total") rows = [...rows].sort((a, b) => a.offer.price[state.sort] - b.offer.price[state.sort]);
  const regulated = rank(data.offers.filter((o) => o.supplier_code === regCode), profile, reg, opts).rows[0];
  const ref = ranked.currentBill || regulated?.bill || null;
  const refLabel = ranked.currentBill ? "o seu contrato" : "a tarifa regulada";
  const best = ranked.rows[0];
  const annual = ranked.annualProfile;
  const near = (a, b) => a != null && b != null && Math.abs(a - b) < 0.00006;
  const isMine = (o) => current && supplier && o.supplier_code === supplier && near(o.price.tf, current.price.tf) &&
    (gas ? near(o.price.tv, current.price.tv) : ["e1", "e2", "e3"].slice(0, profile.metering).every((k) => near(o.price[k], current.price[k])));
  const mine = rows.find((r) => isMine(r.offer));

  // Cartões de resumo
  const saving = ref && best ? ref.total - best.bill.total : null;
  const cards = [
    { k: "Melhor tarifa", v: best ? esc(best.offer.supplier_name) : "—", d: best ? esc(best.offer.name) : "Nenhuma oferta com estes filtros" },
    { k: "Custo com a melhor tarifa", v: best ? fmtEur(best.bill.perMonth) + "<small class='fine'> /mês</small>" : "—", d: best ? `${fmtEur(best.bill.total)} por ano, com IVA` : "" },
    { k: `Poupança anual vs. ${refLabel}`, v: saving != null ? fmtEur(Math.max(0, saving)) : "—", d: saving != null ? (saving > 1 ? `${fmtEur(saving / 12)} por mês` : "Já tem uma das opções mais baratas") : "Indique os preços atuais para calcular", cls: "highlight" },
    { k: ranked.currentBill ? "O seu contrato (estimado)" : "Tarifa regulada", v: ref ? fmtEur(ref.perMonth) + "<small class='fine'> /mês</small>" : "—", d: ref ? `${fmtEur(ref.total)} por ano · ${fmtNum(annual.kwh)} kWh/ano` : "" },
  ];
  $("#summaryCards").innerHTML = cards.map((c) => `<div class="sum-card ${c.cls || ""}"><div class="k">${c.k}</div><div class="v num">${c.v}</div><div class="d">${c.d}</div></div>`).join("");

  // Verificação com a fatura real + posição do tarifário atual
  let check = "";
  if (current && totalAmount) {
    const own = bill(current.price, gas ? profile : { ...profile, kwhByPeriod: null }, reg, null, opts);
    const diff = (own.total - totalAmount) / totalAmount;
    const ok = Math.abs(diff) <= 0.06;
    check = `<div class="alert ${ok ? "alert-ok" : "alert-warn"}">${icon(ok ? "check" : "info")}<div><strong>Verificação com a sua fatura:</strong> o nosso cálculo para o seu contrato neste período (${profile.days} dias, ${fmtNum(profile.kwh)} kWh) dá <strong>${fmtEur(own.total, 2)}</strong>; a fatura indica <strong>${fmtEur(totalAmount, 2)}</strong> (diferença de ${fmtPct(diff, 1)}). ${ok ? "Os dados estão coerentes." : "A diferença pode dever-se a acertos de leituras, descontos, serviços extra ou outras taxas — confirme os preços e o consumo."}</div></div>`;
  }
  if (mine) {
    const pos = ranked.rows.indexOf(mine) + 1;
    check += `<div class="alert alert-info mt-8">${icon("info")}<div>O seu tarifário atual é <strong>${esc(mine.offer.name)}</strong> (${esc(mine.offer.supplier_name)}) e está em <strong>${pos}.º lugar</strong> entre ${ranked.rows.length} ofertas${pos === 1 ? " — já é a opção mais barata para o seu consumo" : ""}. Os descontos de boas-vindas do seu comercializador não contam, porque já é cliente.</div></div>`;
  }
  $("#invoiceCheck").innerHTML = check;

  // Gráfico top 10
  const top = ranked.rows.slice(0, 10);
  $("#rankLegend").innerHTML = ref ? `<span><i data-c="var(--series-1)"></i>Custo anual da oferta</span><span><i class="dash"></i>${esc(ranked.currentBill ? "O seu contrato" : "Tarifa regulada")}</span>` : "";
  $("#rankLegend").querySelectorAll("i[data-c]").forEach((i) => { i.style.background = i.dataset.c; });
  barChart($("#rankChart"), {
    items: top.map((r) => ({ label: r.offer.supplier_name, sub: r.offer.name, value: r.bill.total, tooltip: `${fmtEur(r.bill.perMonth)}/mês` })),
    valueFormat: (v) => fmtEur(v),
    refValue: ref?.total ?? null,
    refLabel: ref ? `${ranked.currentBill ? "Atual" : "Regulada"} ${fmtEur(ref.total)}` : "",
  });

  // Tabela
  const m = gas ? 1 : profile.metering;
  $("#thEnergy").textContent = gas ? "Energia €/kWh" : m === 1 ? "Energia €/kWh" : m === 2 ? "Energia FV / V" : "Energia P / C / V";
  $("#thFixed").textContent = gas ? "Termo fixo €/dia" : "Potência €/dia";
  const diffCell = (r) => {
    if (!ref) return `<span class="diff-eq">—</span>`;
    const d = r.bill.total - ref.total;
    if (d < -5) return `<span class="diff-neg">−${fmtEur(Math.abs(d))}</span>`;
    if (d > 5) return `<span class="diff-pos">+${fmtEur(d)}</span>`;
    return `<span class="diff-eq">≈ igual</span>`;
  };
  const energyCell = (o) => (gas ? fmtPrice(o.price.tv) : [o.price.e1, o.price.e2, o.price.e3].slice(0, m).map(fmtPrice).join(" / "));
  $("#resultCount").textContent = gas
    ? `${rows.length} ofertas de gás · ${profile.escalao}.º escalão, ${fmtNum(annual.kwh)} kWh/ano · preços ERSE publicados em ${fmtDateTime(data.freshness.sourcePublishedAt)}`
    : `${rows.length} ofertas · perfil ${fmtKva(profile.power)}, ${METERING_LABELS[m]}, ${fmtNum(annual.kwh)} kWh/ano · preços ERSE publicados em ${fmtDateTime(data.freshness.sourcePublishedAt)}`;
  const isCurrentSupplier = (o) => supplier && o.supplier_code === supplier;
  $("#resultsBody").innerHTML = rows.length ? rows.map((r) => {
    const o = r.offer;
    const pos = ranked.rows.indexOf(r) + 1;
    const my = isMine(o);
    return `<tr class="row ${pos === 1 ? "best" : ""} ${my ? "current-row" : ""}" tabindex="0" data-code="${esc(o.code)}" aria-expanded="false">
      <td><span class="rank ${pos <= 3 ? `rank-${pos}` : ""}">${pos}</span></td>
      <td><div class="cell-supplier">${esc(o.supplier_name)}${isCurrentSupplier(o) && !my ? ` <span class="tag tag-gray">Atual</span>` : ""}</div><div class="cell-offer" title="${esc(o.name)}">${esc(o.name)}</div></td>
      <td class="r num">${energyCell(o)}</td>
      <td class="r num">${fmtPrice(o.price.tf)}</td>
      <td class="r num">${fmtEur(r.bill.perMonth)}</td>
      <td class="r num"><strong>${fmtEur(r.bill.total)}</strong></td>
      <td class="r num">${diffCell(r)}</td>
      <td>${offerTags(o, gas, my)}</td>
    </tr><tr class="detail hidden" data-detail="${esc(o.code)}"><td colspan="8">${detailHtml(r, false, gas, isCurrentSupplier(o))}</td></tr>`;
  }).join("") : `<tr><td colspan="8"><div class="empty">Nenhuma oferta corresponde aos filtros escolhidos.</div></td></tr>`;

  $("#resultCards").innerHTML = rows.slice(0, 40).map((r) => {
    const o = r.offer;
    const pos = ranked.rows.indexOf(r) + 1;
    const my = isMine(o);
    return `<article class="rcard ${pos === 1 ? "best" : ""}">
      <div class="row1"><span class="rank ${pos <= 3 ? `rank-${pos}` : ""}">${pos}</span>
        <div><div class="cell-supplier">${esc(o.supplier_name)}</div><div class="cell-offer">${esc(o.name)}</div></div>
        <div class="price num">${fmtEur(r.bill.perMonth)}<small>${fmtEur(r.bill.total)}/ano</small></div></div>
      <div class="row2"><span class="num">Energia ${energyCell(o)} · ${gas ? "Fixo" : "Pot."} ${fmtPrice(o.price.tf)}</span><span class="num">${diffCell(r)}</span></div>
      <div class="tags">${offerTags(o, gas, my)}</div>
      <button class="btn btn-text btn-sm mt-8" type="button" data-card-detail aria-expanded="false">Ver detalhe e condições</button>
      <div class="detail-inner hidden">${detailHtml(r, true, gas, isCurrentSupplier(o))}</div>
    </article>`;
  }).join("") || `<div class="empty">Nenhuma oferta corresponde aos filtros escolhidos.</div>`;
}

function detailHtml(r, inner = false, gas = false, existingClient = false) {
  const o = r.offer, b = r.bill;
  const link = (u, t) => { const h = safeHref(u); return h ? `<a href="${esc(h)}" target="_blank" rel="noopener nofollow">${esc(t)} ${icon("external")}</a>` : ""; };
  const rows = gas
    ? [["Energia", b.energyNet], ["Termo fixo", b.powerNet], ["ISP (imposto sobre o gás natural)", b.isp], ...(b.tos ? [["Taxa de ocupação do subsolo", b.tos]] : []), ["Total sem IVA", b.totalNoVat], ["IVA 23%", b.vat]]
    : [["Energia", b.energyNet], ["Termo de potência", b.powerNet], ["Imposto Esp. Consumo (IEC)", b.iec], ["Taxa de exploração DGEG", b.dgeg],
      ["Contribuição audiovisual", b.cav], ["Total sem IVA", b.totalNoVat], ["IVA 6%", b.vatReduced], ["IVA 23%", b.vatNormal]];
  if (b.services) rows.push(["Serviços obrigatórios (c/ IVA)", b.services]);
  if (b.fixedCredits) rows.push(["Reembolsos / boas-vindas", -b.fixedCredits]);
  const welcomeNote = o.newclient_fixed > 0 && (!gas || o.supply === "GN")
    ? (existingClient ? `<p class="fine mt-8">Desconto de boas-vindas (${fmtEur(o.newclient_fixed)}) não incluído: já é cliente deste comercializador.</p>`
      : `<p class="fine mt-8">Inclui desconto de boas-vindas de ${fmtEur(o.newclient_fixed)} no 1.º ano${o.newclient_note ? ` (${esc(o.newclient_note)})` : ""}.</p>`) : "";
  const body = `
    <div><h4>Custo anual estimado</h4><dl>
      ${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd class="num">${fmtEur(v, 2)}</dd>`).join("")}
      <dt class="total">Total com IVA</dt><dd class="total num">${fmtEur(b.total, 2)}</dd></dl>
      ${b.discounts ? `<p class="fine mt-8">Inclui ${fmtEur(b.discounts, 2)} de descontos percentuais declarados.</p>` : ""}
      ${welcomeNote}
    </div>
    <div><h4>Condições</h4>
      ${o.text_offer ? `<p>${esc(o.text_offer)}</p>` : ""}
      ${o.text_erse ? `<p class="fine">${esc(o.text_erse)}</p>` : ""}
      ${o.restricted && o.text_restrictions ? `<p><strong>Restrições:</strong> ${esc(o.text_restrictions)}</p>` : ""}
      ${o.text_refunds ? `<p><strong>Descontos/benefícios:</strong> ${esc(o.text_refunds)}</p>` : ""}
      ${o.text_billing ? `<p class="fine">${esc(o.text_billing)}</p>` : ""}
      <p class="fine">Duração: ${o.duration_months ? `${esc(o.duration_months)} meses` : "—"} · Válida ${o.valid_from ? `de ${esc(fmtDate(o.valid_from))}` : ""} ${o.valid_to ? `até ${esc(fmtDate(o.valid_to))}` : "(sem data de fim)"}</p>
    </div>
    <div><h4>Contratar e fonte</h4>
      <div class="link-list">
        ${link(o.link_sheet, "Ficha padronizada")}${link(o.link_offer, "Página da oferta")}${link(o.link_conditions, "Condições gerais")}${link(o.link_contract, "Contratar online")}
        ${o.phone ? `<span class="fine">Telefone: ${esc(o.phone)}</span>` : ""}
      </div>
      <p class="source-line mt-12">${icon("shield")}Preço confirmado na fonte oficial (ERSE) ${esc(relTime(o.price_last_confirmed))} · ${esc(fmtDateTime(o.price_last_confirmed))}</p>
      <p class="source-line">${icon("clock")}Publicação ERSE de ${esc(fmtDateTime(o.source_published_at))} · preço em vigor detetado ${esc(fmtDate(o.price_detected_at))}</p>
      <a class="btn btn-text btn-sm mt-8" href="#historico" data-hist-offer="${esc(o.code)}" data-hist-sup="${esc(o.supplier_code)}" data-hist-energy="${gas ? "gas" : "ele"}">Ver histórico deste tarifário ${icon("arrow")}</a>
    </div>`;
  return inner ? body : `<div class="detail-inner">${body}</div>`;
}

function toggleDetail(e) {
  if (e.target.closest("a")) return;
  const tr = e.target.closest("tr.row");
  if (!tr) return;
  const d = tr.nextElementSibling;
  d.classList.toggle("hidden");
  tr.setAttribute("aria-expanded", String(!d.classList.contains("hidden")));
}

/* =========================================================================
   Histórico
   ========================================================================= */
async function loadHistory() {
  await getSuppliers();
  if (!state.loaded.history) {
    state.loaded.history = true;
    $("#hPower").innerHTML = POWER_LEVELS.map((p) => `<option value="${p}" ${p === 3.45 ? "selected" : ""}>${fmtKva(p)}</option>`).join("");
    fillHistSuppliers();
    $("#hEnergy").addEventListener("change", () => { applyHistEnergy(); $("#hOffer").value = ""; renderSupplierHistory(); });
    $("#hSupplier").addEventListener("change", () => { $("#hOffer").value = ""; renderSupplierHistory(); });
    ["#hOffer", "#hPower", "#hMetering", "#hEscalao"].forEach((s) => $(s).addEventListener("change", renderSupplierHistory));
    $("#chType").addEventListener("change", renderChanges);
    $("#chEnergy").addEventListener("change", renderChanges);
    $("#marketMetric").addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      $$("#marketMetric button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      renderMarketChart($("#histMarketChart"), $("#histMarketLegend"), state.marketPoints, b.dataset.m);
    });
  }
  if (state.pendingHist) {
    if (state.pendingHist.energy) { $("#hEnergy").value = state.pendingHist.energy; applyHistEnergy(); }
    $("#hSupplier").value = state.pendingHist.sup;
    if (state.pendingHist.escalao) $("#hEscalao").value = String(state.pendingHist.escalao);
    state.pendingOffer = state.pendingHist.offer;
    if (state.pendingHist.power) $("#hPower").value = String(state.pendingHist.power);
    if (state.pendingHist.metering) $("#hMetering").value = String(state.pendingHist.metering);
    state.pendingHist = null;
  }
  const hist = await api("/history/market");
  state.marketPoints = hist.points;
  const p = hist.points.at(-1)?.profile;
  $("#histProfile").textContent = p ? `${fmtKva(p.power)} · ${METERING_LABELS[p.metering]} · ${fmtNum(p.kwh)} kWh/ano · ofertas públicas de eletricidade · valores com IVA` : "";
  const metric = $("#marketMetric [aria-pressed=true]")?.dataset.m || "cost";
  renderMarketChart($("#histMarketChart"), $("#histMarketLegend"), hist.points, metric);
  $("#histMarketNote").textContent = hist.points.length
    ? `Fonte: ERSE (dados abertos do simulador). ${hist.points.length} publicação(ões) registada(s) desde ${fmtDate(hist.points[0].at)}. Cada ponto corresponde a uma publicação oficial; o sistema não reconstrói valores anteriores ao início da recolha.`
    : "";
  await Promise.all([renderSupplierHistory(), renderChanges()]);
}

function fillHistSuppliers() {
  const gas = $("#hEnergy").value === "gas";
  const keep = $("#hSupplier").value;
  const list = state.suppliers.filter((s) => (gas ? s.gas_offers > 0 : s.ele_offers > 0));
  $("#hSupplier").innerHTML = list.map((s) => `<option value="${esc(s.code)}">${esc(s.name)}</option>`).join("");
  if (list.some((s) => s.code === keep)) $("#hSupplier").value = keep;
}
function applyHistEnergy() {
  const gas = $("#hEnergy").value === "gas";
  $("#hEscalaoBox").classList.toggle("hidden", !gas);
  $("#hPowerBox").classList.toggle("hidden", gas);
  $("#hMeteringBox").classList.toggle("hidden", gas);
  fillHistSuppliers();
}

async function renderSupplierHistory() {
  const sup = $("#hSupplier").value;
  if (!sup) return;
  const gas = $("#hEnergy").value === "gas";
  const data = await api(`/history/supplier/${encodeURIComponent(sup)}`);
  const sel = $("#hOffer");
  const keep = state.pendingOffer || sel.value;
  const offers = data.offers.filter((o) => (gas ? o.supply !== "ELE" : o.supply !== "GN"));
  sel.innerHTML = `<option value="">Mais barato do comercializador (perfil de referência)</option>` +
    offers.map((o) => `<option value="${esc(o.code)}">${esc(o.name)}${o.status !== "active" ? " (retirada)" : ""}</option>`).join("");
  if (keep && offers.some((o) => o.code === keep)) sel.value = keep;
  state.pendingOffer = null;
  const offer = sel.value;
  const chart = $("#histChart");
  if (gas) return renderGasHistory(data, offer, chart);
  /* eletricidade */
  if (!offer) {
    $("#histLegend").innerHTML = `<span><i data-c="var(--series-1)"></i>${esc(data.supplier.name)} — oferta mais barata</span><span><i data-c="var(--series-2)"></i>Mediana do mercado</span>`;
    $("#histLegend").querySelectorAll("i").forEach((i) => { i.style.background = i.dataset.c; });
    lineChart(chart, {
      series: [
        { name: data.supplier.name, color: "var(--series-1)", points: data.points.map((p) => ({ x: new Date(p.at), y: p.cost })) },
        { name: "Mediana do mercado", color: "var(--series-2)", points: data.points.map((p) => ({ x: new Date(p.at), y: p.market })) },
      ],
      yFormat: (v) => fmtEur(v),
      emptyText: "Sem ofertas públicas deste comercializador no perfil de referência.",
    });
    $("#histNote").textContent = "Custo anual estimado com IVA (3,45 kVA, simples, 1 900 kWh/ano) da oferta pública mais barata deste comercializador em cada publicação.";
    $("#histTableWrap").innerHTML = "";
    return;
  }
  const power = $("#hPower").value, metering = Number($("#hMetering").value);
  let h;
  try { h = await api(`/history/offer/${encodeURIComponent(offer)}?power=${power}&metering=${metering}`); }
  catch (e) { toast(e.message); return; }
  const labels = PERIOD_LABELS[metering];
  const colors = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];
  const pts = h.history.map((r) => ({ ...r, x: new Date(r.detected_from) }));
  const series = labels.map((l, i) => ({ name: `Energia ${l.toLowerCase()}`, color: colors[i], step: true, extendTo: new Date(), points: pts.map((r) => ({ x: r.x, y: r[`e${i + 1}`] })) }));
  $("#histLegend").innerHTML = series.map((s) => `<span><i data-c="${s.color}"></i>${esc(s.name)} (€/kWh)</span>`).join("");
  $("#histLegend").querySelectorAll("i").forEach((i) => { i.style.background = i.dataset.c; });
  lineChart(chart, { series, yFormat: (v, tip) => (tip ? `${fmtPrice(v)} €` : fmtNum(v, 3)), emptyText: "Este tarifário não tem preços para esta potência / opção horária." });
  $("#histNote").textContent = `${h.offer.supplier_name} · ${h.offer.name}${h.offer.status !== "active" ? " (retirada)" : ""}. Os preços mantêm-se constantes entre alterações (gráfico em degraus).`;
  $("#histTableWrap").innerHTML = h.history.length ? `<table class="data"><thead><tr><th>Detetado em</th><th>Até</th><th>Em vigor desde (declarado)</th>${labels.map((l) => `<th class="r">${esc(l)} €/kWh</th>`).join("")}<th class="r">Potência €/dia</th><th>Publicação ERSE</th></tr></thead><tbody>
    ${[...h.history].reverse().map((r) => `<tr><td>${esc(fmtDateTime(r.detected_from))}</td><td>${r.detected_to ? esc(fmtDateTime(r.detected_to)) : `<span class="tag tag-green">Atual</span>`}</td><td>${esc(fmtDate(r.effective_date))}</td>
      ${labels.map((_, i) => `<td class="r num">${fmtPrice(r[`e${i + 1}`])}</td>`).join("")}<td class="r num">${fmtPrice(r.tf)}</td><td>${esc(fmtDateTime(r.source_published_at))}</td></tr>`).join("")}
    </tbody></table>` : "";
}

async function renderGasHistory(data, offer, chart) {
  if (!offer) {
    $("#histLegend").innerHTML = `<span><i data-c="var(--series-1)"></i>${esc(data.supplier.name)} — oferta de gás mais barata</span><span><i data-c="var(--series-2)"></i>Mediana do mercado</span>`;
    $("#histLegend").querySelectorAll("i").forEach((i) => { i.style.background = i.dataset.c; });
    lineChart(chart, {
      series: [
        { name: data.supplier.name, color: "var(--series-1)", points: data.points.map((p) => ({ x: new Date(p.at), y: p.gas })) },
        { name: "Mediana do mercado", color: "var(--series-2)", points: data.points.map((p) => ({ x: new Date(p.at), y: p.gasMarket })) },
      ],
      yFormat: (v) => fmtEur(v),
      emptyText: "Sem ofertas públicas de gás deste comercializador no perfil de referência.",
    });
    $("#histNote").textContent = "Custo anual estimado com IVA e ISP (2.º escalão, 3 407 kWh/ano) da oferta pública de gás mais barata deste comercializador em cada publicação.";
    $("#histTableWrap").innerHTML = "";
    return;
  }
  const esc_ = $("#hEscalao").value;
  let h;
  try { h = await api(`/history/gas-offer/${encodeURIComponent(offer)}?escalao=${esc_}`); } catch (e) { toast(e.message); return; }
  const pts = h.history.map((r) => ({ ...r, x: new Date(r.detected_from) }));
  $("#histLegend").innerHTML = `<span><i data-c="var(--series-1)"></i>Energia (€/kWh)</span>`;
  $("#histLegend").querySelectorAll("i").forEach((i) => { i.style.background = i.dataset.c; });
  lineChart(chart, { series: [{ name: "Energia", color: "var(--series-1)", step: true, extendTo: new Date(), points: pts.map((r) => ({ x: r.x, y: r.tv })) }], yFormat: (v, tip) => (tip ? `${fmtPrice(v)} €` : fmtNum(v, 3)), emptyText: "Este tarifário não tem preços de gás para este escalão." });
  $("#histNote").textContent = `${h.offer.supplier_name} · ${h.offer.name} · ${esc_}.º escalão. Os preços mantêm-se constantes entre alterações (gráfico em degraus).`;
  $("#histTableWrap").innerHTML = h.history.length ? `<table class="data"><thead><tr><th>Detetado em</th><th>Até</th><th>Em vigor desde (declarado)</th><th class="r">Energia €/kWh</th><th class="r">Termo fixo €/dia</th><th>Publicação ERSE</th></tr></thead><tbody>
    ${[...h.history].reverse().map((r) => `<tr><td>${esc(fmtDateTime(r.detected_from))}</td><td>${r.detected_to ? esc(fmtDateTime(r.detected_to)) : `<span class="tag tag-green">Atual</span>`}</td><td>${esc(fmtDate(r.effective_date))}</td><td class="r num">${fmtPrice(r.tv)}</td><td class="r num">${fmtPrice(r.tf)}</td><td>${esc(fmtDateTime(r.source_published_at))}</td></tr>`).join("")}
    </tbody></table>` : "";
}

async function renderChanges() {
  const type = $("#chType").value;
  const energy = $("#chEnergy").value;
  let { changes } = await api(`/changes?limit=300${type ? `&type=${type}` : ""}`);
  if (energy) changes = changes.filter((c) => (c.energy || "ele") === energy);
  $("#changesWrap").innerHTML = changes.length ? `<table class="data"><thead><tr><th>Detetado</th><th>Comercializador</th><th>Tarifário</th><th>Alteração</th><th class="r">Antes</th><th class="r">Depois</th><th>Em vigor desde</th></tr></thead><tbody>
    ${changes.map((c) => {
      const x = changeText(c);
      const isPrice = c.type === "price_change";
      const val = (v) => (isPrice ? fmtPrice(v) : esc(String(v ?? "—").slice(0, 60)));
      return `<tr><td>${esc(fmtDateTime(c.detected_at))}</td><td>${esc(c.supplier_name || c.supplier_code || "—")}</td><td class="cell-offer">${esc(c.offer_name || c.offer_code || "—")}</td>
        <td><span class="tag ${isPrice ? (x.cls === "up" ? "tag-warn" : "tag-green") : "tag-blue"} change-type">${esc(isPrice ? (c.energy === "gas" ? `gás · ${c.field === "tf" ? "termo fixo" : "energia"} · ${c.escalao}.º escalão` : `${fieldLabel(c)} · ${fmtKva(c.power)} ${METERING_LABELS[c.metering]}`) : x.t.split(": ").pop())}</span></td>
        <td class="r num">${c.old_value != null ? val(c.old_value) : "—"}</td><td class="r num">${c.new_value != null ? val(c.new_value) : "—"}</td><td>${esc(fmtDate(c.effective_date))}</td></tr>`;
    }).join("")}</tbody></table>` : `<div class="empty">Ainda não foram detetadas alterações. A primeira recolha serve de linha de base; cada alteração posterior publicada pela ERSE fica aqui registada com o valor anterior e o novo.</div>`;
}

/* =========================================================================
   Comercializadores
   ========================================================================= */
async function loadSuppliersPage() {
  await getSuppliers();
  const render = () => {
    const q = $("#supSearch").value.trim().toLowerCase();
    const list = state.suppliers.filter((s) => !q || s.name.toLowerCase().includes(q));
    $("#supplierGrid").innerHTML = list.map((s) => {
      const site = safeHref(s.website);
      return `<article class="card supplier-card">
        <div class="top"><span class="avatar">${esc(initials(s.name))}</span><div><div class="name">${esc(s.name)}</div><div class="meta">Confirmado ${esc(relTime(s.last_confirmed))}</div></div></div>
        <div class="stats"><div><b class="num">${fmtNum(s.ele_offers)}</b>luz</div><div><b class="num">${fmtNum(s.gas_offers)}</b>gás</div><div><b class="num">${s.min_energy != null ? fmtPrice(s.min_energy) : "—"}</b>€/kWh mín.*</div><div><b class="num">${fmtPct(s.offers ? s.renewable / s.offers : 0)}</b>verdes</div></div>
        <div class="meta">${s.last_change ? `Última alteração ${esc(relTime(s.last_change))}` : "Sem alterações desde o início da recolha"}</div>
        <div class="row-between"><a class="btn btn-outline btn-sm" href="#historico" data-sup="${esc(s.code)}">Histórico</a>${site ? `<a class="btn btn-text btn-sm" href="${esc(site)}" target="_blank" rel="noopener nofollow">Website ${icon("external")}</a>` : ""}</div>
      </article>`;
    }).join("") || `<div class="empty">Nenhum comercializador encontrado.</div>`;
  };
  if (!state.loaded.suppliers) { state.loaded.suppliers = true; $("#supSearch").addEventListener("input", render); }
  render();
  if (!$("#supplierGrid").nextElementSibling) $("#supplierGrid").insertAdjacentHTML("afterend", `<p class="fine mt-12">* Preço de energia mais baixo em ofertas públicas a 3,45 kVA, opção simples (sem IVA).</p>`);
}

/* =========================================================================
   Metodologia
   ========================================================================= */
async function loadMethodology() {
  const reg = await getRegulatory();
  const f = state.status?.freshness;
  const pct = (x) => `${Math.round(x * 100)}%`;
  $("#taxTable tbody").innerHTML = [
    ["Energia (€/kWh × kWh)", "Preço da oferta", `${pct(reg.vat.reduced)} nos primeiros ${reg.vat.reducedKwhPer30Days} kWh/30 dias (${reg.vat.reducedKwhPer30DaysLargeFamily} em famílias numerosas) até ${fmtKva(reg.vat.reducedEnergyMaxPowerKva)}; restante ${pct(reg.vat.normal)}`],
    ["Termo de potência (€/dia × dias)", "Preço da oferta", `${pct(reg.vat.reduced)} sobre a componente fixa da tarifa de acesso às redes até ${fmtKva(reg.vat.reducedPowerTermMaxPowerKva)}; restante ${pct(reg.vat.normal)}`],
    ["Imposto Especial de Consumo (IEC)", `${fmtNum(reg.iecEurKwh, 3)} €/kWh`, pct(reg.vat.normal)],
    ["Taxa de exploração DGEG", `${fmtNum(reg.dgegEurMonth, 2)} €/mês`, pct(reg.vat.normal)],
    ["Contribuição para o Audiovisual", `${fmtNum(reg.cavEurMonth, 2)} €/mês (isenta abaixo de ${reg.cavExemptBelowAnnualKwh} kWh/ano)`, pct(reg.vat.reduced)],
  ].map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("");
  if (reg.gas) {
    $("#gasTaxTable tbody").innerHTML = [
      ["Energia (€/kWh × kWh)", "Preço da oferta, por escalão", pct(reg.gas.vat)],
      ["Termo fixo (€/dia × dias)", "Preço da oferta, por escalão", pct(reg.gas.vat)],
      ["Imposto sobre Produtos Petrolíferos (ISP, inclui adicionamento de CO₂)", `${fmtNum(reg.gas.ispEurKwh, 4)} €/kWh`, pct(reg.gas.vat)],
      ["Taxa de ocupação do subsolo (TOS)", "Varia por município — indicada pelo utilizador", pct(reg.gas.vat)],
    ].map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("");
    $("#gasCalibration").textContent = reg.gas.calibration;
  }
  $("#regSources").innerHTML = `<p class="fine mt-12">Parâmetros fiscais de ${esc(reg.year)} (${esc(reg.region)}), válidos até ${esc(fmtDate(reg.validTo))}${reg.outdated ? " — <strong>a aguardar atualização para o novo ano</strong>" : ""}. Fontes: ${reg.sources.map((s) => { const h = safeHref(s.url); return h ? `<a href="${esc(h)}" target="_blank" rel="noopener">${esc(s.label)}</a>` : esc(s.label); }).join("; ")}.</p>`;
  if (f) {
    $("#staleHours").textContent = f.staleAfterHours;
    $("#sourceStatus").innerHTML = `<div class="alert ${f.stale ? "alert-warn" : "alert-ok"}">${icon(f.stale ? "alert" : "check")}<div>
      <strong>Estado atual:</strong> última publicação oficial em ${esc(fmtDateTime(f.sourcePublishedAt))}; última verificação ${esc(relTime(f.lastCheckAt))} (${esc(f.lastCheckMessage || f.lastCheckStatus || "—")}).
      ${(state.status.alerts || []).map((a) => `<br/><span class="tag tag-warn">${esc(a.level)}</span> ${esc(a.message)}`).join("")}</div></div>`;
  }
}

/* =========================================================================
   Arranque
   ========================================================================= */
document.addEventListener("click", (e) => {
  const sup = e.target.closest("[data-sup]");
  if (sup) state.pendingHist = { sup: sup.dataset.sup, offer: null };
  const ho = e.target.closest("[data-hist-offer]");
  if (ho) {
    state.pendingHist = { sup: ho.dataset.histSup, offer: ho.dataset.histOffer, energy: ho.dataset.histEnergy, power: state.lastRun?.profile.power, metering: state.lastRun?.profile.metering, escalao: state.lastRun?.profile.escalao };
  }
  if (e.target.closest("[data-action=upload]")) setTimeout(() => $("#fileInput")?.click(), 350);
  const en = e.target.closest("[data-energy]");
  if (en) { if (state.loaded.compare) setTimeout(() => setEnergy(en.dataset.energy), 50); else state.pendingEnergy = en.dataset.energy; }
});
$("#menuBtn").addEventListener("click", () => {
  const open = $("#mainNav").classList.toggle("open");
  $("#menuBtn").setAttribute("aria-expanded", String(open));
});
$("#freshnessPill").addEventListener("click", () => { location.hash = "#metodologia"; });
window.addEventListener("hashchange", route);
initTheme();
loadStatus().then(route);
setInterval(loadStatus, 5 * 60_000);
