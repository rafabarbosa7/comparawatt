// Gera ficheiros CSV com o MESMO esquema do ficheiro oficial da ERSE (cabeçalhos reais),
// mas com valores sintéticos — usados APENAS em testes.
import { zipSync, strToU8 } from "fflate";

export const COND_HEADER = "COM;COD_Proposta;NomeProposta;TxTModalidade;Segmento;TipoContagem;ConsIni_GN;ConsFim_GN;ConsIni_ELE;ConsFim_ELE;Fornecimento;DuracaoContrato;Data ini;Data fim;FiltroContratacao;Filtrofaturacao;FiltroPagamento;FiltroAtendimento;FiltroFidelização;FiltroRenovavel_ELE;FiltroRestrições;FiltroPrecosIndex_ELE;FiltroServicosAdic;FiltroTarifaSocial;FiltroReembolsos;FiltroNovosClientes;CustoServicos_s/IVA (€/ano);CustoServicos_c/IVA (€/ano);ReembFixo (€/ano);ReembTF_ELE (%);ReembTW_ELE (%);ReembW_ELE (€/kWh);ReembTF_GN (%);ReembTW_GN (%);ReembW_GN (€/kWh);DescontNovoCliente_c/IVA (€/ano);Desc. TF_ELE (%) - Novo Cliente;Desc. TW_ELE (%) - Novo Cliente;Desc. W_ELE (€/kWh) - Novo Cliente;Desc. TF_GN (%) - Novo Cliente;Desc. TW_GN (%) - Novo Cliente;Desc. W_GN (€/kWh) - Novo Cliente;TxTOferta;TxTERSE;LinkCOM;LinkOfertaCom;LinkFichaPadrao;LinkCondicoesGerais;ContactoComercialTel;ContactoWEBouMAIL;Contrat_Elect;Contrat_Presen;Contrat_Telef;TxTContratação;TxTFatura;TxTPagamento;TxTAtendimento;TxTFaturacao;TxTFidelização;TxTRestricoesAdic;Detalhe restrições;DetalheOutrosDesc/benefi;TxTAtualizaPrecos;TxTServicoAdic;TxToutrosServicoAdic;TxTReembolsos";
export const PRICE_HEADER = "COM;Pot_Cont;Escalao;ORD;COD_Proposta;Contagem;TF;TV|TVFV|TVP;TVV|TVC;TVVz;TFGN;TVGN";

const pt = (n) => (n == null ? "" : String(n).replace(".", ","));

/** offers: [{com, code, name, e1, tf, filters...}] */
export function buildCsvs(offers) {
  const h = COND_HEADER.split(";");
  const cond = [COND_HEADER];
  const prices = [PRICE_HEADER];
  for (const o of offers) {
    const row = Object.fromEntries(h.map((k) => [k, ""]));
    Object.assign(row, {
      COM: o.com, COD_Proposta: o.code, NomeProposta: o.name || o.code, Segmento: o.segment || "Dom", TipoContagem: "12",
      Fornecimento: o.supply || "ELE", DuracaoContrato: "12", "Data ini": o.from || "01/01/2026", "Data fim": o.to || "",
      FiltroContratacao: "111", Filtrofaturacao: o.fat || "11", FiltroPagamento: o.pag || "111", FiltroFidelização: "N",
      FiltroRenovavel_ELE: o.green ? "S" : "N", FiltroRestrições: o.restricted ? "S" : "N", FiltroPrecosIndex_ELE: "N",
      FiltroServicosAdic: "N", FiltroTarifaSocial: "S", "ReembFixo (€/ano)": pt(o.refundFixed || 0), LinkCOM: "www.exemplo.pt",
      "DescontNovoCliente_c/IVA (€/ano)": pt(o.welcome || 0), TxTReembolsos: o.welcomeText || "",
      LinkFichaPadrao: o.link || "javascript:alert(1)",
    });
    cond.push(h.map((k) => row[k]).join(";"));
    if (o.gas) for (const [esc, tf, tv] of o.gas) prices.push([o.com, "", String(esc), "", o.code, "", "", "", "", "", pt(tf), pt(tv)].join(";"));
    if (o.supply === "GN") continue;
    for (const power of [3.45, 6.9]) {
      prices.push([o.com, pt(power), "", "", o.code, "1", pt(o.tf), pt(o.e1), "", "", "", ""].join(";"));
      prices.push([o.com, pt(power), "", "", o.code, "2", pt(o.tf), pt(o.e1 + 0.03), pt(o.e1 - 0.05), "", "", ""].join(";"));
    }
  }
  return { cond: "﻿" + cond.join("\r\n"), prices: "﻿" + prices.join("\r\n") };
}

export function buildZip(offers) {
  const { cond, prices } = buildCsvs(offers);
  return zipSync({ "csv\\CondComerciais.csv": strToU8(cond), "csv\\Precos_ELEGN.csv": strToU8(prices) });
}

/** 48 ofertas de 6 comercializadores + tarifa regulada. */
export function baseOffers() {
  const coms = ["EDPC", "END", "GOLD", "REPSOL", "IBD", "GALP"];
  const list = [
    { com: "TUR", code: "TUR", name: "Condições de preço regulado", e1: 0.1711, tf: 0.1917, segment: "Tod" },
    { com: "CUR", code: "CUR", name: "Tarifa Mercado Regulado", supply: "GN", segment: "Tod", gas: [[1, 0.0959, 0.0688], [2, 0.1378, 0.0639], [3, 0.1743, 0.0608], [4, 0.2211, 0.0595]] },
    { com: "GALP", code: "GALP_GAS", name: "Gás Casa", supply: "GN", gas: [[1, 0.09, 0.1], [2, 0.12, 0.095], [3, 0.15, 0.09], [4, 0.2, 0.088]] },
  ];
  coms.forEach((com, i) => {
    for (let j = 0; j < 8; j++) list.push({ com, code: `${com}_${j + 1}`, name: `Oferta ${j + 1}`, e1: +(0.14 + i * 0.005 + j * 0.002).toFixed(4), tf: 0.28, green: j % 2 === 0 });
  });
  return list;
}

/** Fonte falsa com a mesma interface que server/sources/erse.js */
export function fakeSource(real, getState) {
  return {
    SOURCE: real.SOURCE,
    async discover() {
      const s = getState();
      if (s.fail) throw new Error("ligação recusada (teste)");
      return { url: `https://simuladorprecos.erse.pt/Admin/csvs/${s.stamp}%20CSV.zip`, publishedAt: real.publishedAtFromPath(s.stamp) };
    },
    async download() {
      const buf = buildZip(getState().offers);
      const { createHash } = await import("node:crypto");
      return { buf, sha256: createHash("sha256").update(buf).digest("hex") };
    },
    parseZip: real.parseZip,
  };
}
