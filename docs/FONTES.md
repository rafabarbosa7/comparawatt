# Esquema da fonte oficial ERSE (verificado em 30/11/2026)

Descoberta: `GET https://simuladorprecos.erse.pt/config/Settings.json` → campo `csvPath`, p.ex.
`https://simuladorprecos.erse.pt/Admin/csvs/20261130 092621 CSV.zip` (data/hora de Lisboa no nome).

ZIP (caminhos com `\`): `csv\CondComerciais.csv` (870 linhas) e `csv\Precos_ELEGN.csv` (16 140 linhas).
Formato: UTF-8 com BOM, separador `;`, vírgula decimal, datas `dd/mm/aaaa`.

## Precos_ELEGN.csv

`COM;Pot_Cont;Escalao;ORD;COD_Proposta;Contagem;TF;TV|TVFV|TVP;TVV|TVC;TVVz;TFGN;TVGN`

| Contagem | TF | `TV\|TVFV\|TVP` | `TVV\|TVC` | `TVVz` |
|---|---|---|---|---|
| 1 Simples | €/dia | €/kWh | — | — |
| 2 Bi-horária | €/dia | Fora de vazio | Vazio | — |
| 3 Tri-horária | €/dia | Ponta | Cheias | Vazio |

Confirmado com a tarifa regulada (TUR 3,45 kVA): simples 0,1917 €/dia + 0,1711 €/kWh; bi 0,2045/0,1143; tri 0,2553/0,1747/0,1143 — valores sem IVA, com tarifas de acesso incluídas.
`Escalao`, `ORD`, `TFGN`, `TVGN` são de gás natural (partilham linhas nas ofertas duais) e são ignorados.

## CondComerciais.csv (campos usados)

| Coluna | Uso |
|---|---|
| `COM`, `COD_Proposta`, `NomeProposta` | Comercializador, id único da oferta, nome |
| `Segmento` (`Dom`/`Ndom`/`Tod`) | Usamos `Dom` e `Tod` |
| `Fornecimento` (`ELE`/`DUAL`/`GN`) | `ELE` e `DUAL` (DUAL exige contratar gás) |
| `Data ini`, `Data fim` | Validade; vazio = sem fim |
| `Filtrofaturacao` (2 dígitos) | [fatura eletrónica, papel] — `10` ⇒ só eletrónica |
| `FiltroPagamento` (3 dígitos) | [débito direto, multibanco, numerário/Payshop/CTT] — `100` ⇒ DD obrigatório |
| `FiltroContratacao` (3 dígitos) | [eletrónica, presencial, telefónica] |
| `FiltroFidelização`, `FiltroRenovavel_ELE`, `FiltroRestrições`, `FiltroPrecosIndex_ELE`, `FiltroServicosAdic` | `S`/`N` |
| `CustoServicos_c/IVA (€/ano)` | Serviços obrigatórios |
| `ReembFixo (€/ano)`, `ReembTF_ELE (%)`, `ReembTW_ELE (%)`, `ReembW_ELE (€/kWh)` | Reembolsos (percentagens como fração: `0,02` = 2 %) |
| `DescontNovoCliente_c/IVA (€/ano)`, `Desc. TF/TW/W_ELE … - Novo Cliente` | Descontos de boas-vindas |
| `TxTOferta`, `TxTERSE`, `TxTAtualizaPrecos`, `TxTRestricoesAdic`, `TxTFidelização`, `TxTReembolsos`… | Textos de condições |
| `LinkOfertaCom`, `LinkFichaPadrao`, `LinkCondicoesGerais`, `Contrat_Elect`, `ContactoComercialTel` | Ligações (só http/https são aceites) |

Os códigos dos filtros de 2/3 dígitos foram deduzidos cruzando-os com as colunas de texto `TxTFatura`, `TxTPagamento` e `TxTContratação` em todas as combinações presentes no ficheiro.

## Parâmetros fiscais

Ver `data/regulatory/2026.json` (cada valor tem a fonte: ERSExplica IVA 2025, Diretiva ERSE 10/2025, Lei 38/2024, Lei 30/2003).
