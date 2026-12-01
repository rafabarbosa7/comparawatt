# Comparador de Eletricidade e Gás PT — v2

Comparador de tarifários de eletricidade para Portugal continental, com **recolha automática dos preços oficiais**, **histórico de alterações**, **cálculo completo com IVA, impostos e taxas** e **leitura real de faturas** (PDF/JPG/PNG) feita no browser.

> A versão 1 (protótipo de ficheiro único) está preservada em `legacy/` para referência.

## Arranque rápido

Requisitos: **Node.js ≥ 22.5** (usa o SQLite nativo `node:sqlite` — sem dependências a compilar).

```bash
npm install
```

```bash
npm start
```

Abra `http://localhost:3000`. No arranque o servidor faz a primeira recolha à ERSE (≈ 2 s) e depois verifica de hora a hora.

Outros comandos:

```bash
npm test          # 37 testes (recolha, deteção de alterações, cálculo, faturas, API)
npm run collect   # recolha única (útil com cron do sistema / CI)
```

> **Atrás de um proxy HTTP?** O `fetch` do Node só usa `HTTPS_PROXY` com `NODE_USE_ENV_PROXY=1` (Node ≥ 22.21).

## Arquitetura

```
┌───────────────── Browser ─────────────────┐      ┌──────────────────────── Servidor Node ────────────────────────┐
│ public/ (HTML+CSS+JS sem framework)       │      │ server/index.js   Express · CSP · rate-limit · ficheiros       │
│  ├─ app.js      painel, comparador,       │ API  │ server/api.js     /api/* (só leitura + admin com token)        │
│  │              histórico, comercializ.   │◄────►│ server/scheduler.js  node-cron (hora a hora, Europe/Lisbon)    │
│  ├─ charts.js   gráficos SVG interativos  │      │ server/collector/                                              │
│  ├─ invoice.js  pdf.js + Tesseract OCR    │      │   index.js     descobrir → descarregar → validar → diff → BD   │
│  └─ shared/engine.js  ◄── mesmo motor ──► │      │   validate.js  regras de validação antes de publicar           │
│     shared/invoice-parser.js              │      │   stats.js     estatísticas de mercado por publicação          │
└───────────────────────────────────────────┘      │ server/sources/erse.js  adaptador da fonte oficial             │
                                                   │ server/alerts.js   alertas (BD + log + webhook opcional)       │
                                                   │ SQLite (data/comparador.db): ofertas, preços, histórico,       │
                                                   │   alterações, snapshots, execuções, alertas, estatísticas      │
                                                   └────────────────────────────────────────────────────────────────┘
```

| Camada | Ficheiros | Notas |
|---|---|---|
| Frontend | `public/` | SPA leve, sem frameworks nem CDNs; modo claro/escuro; responsivo |
| Backend | `server/index.js`, `server/api.js` | Express 4; validação de parâmetros; erros sem fugas de detalhe |
| Base de dados | `server/db.js` | SQLite (WAL). Trocar por PostgreSQL é localizado (SQL standard) |
| Recolha automática | `server/collector/`, `server/sources/` | Adaptadores por fonte; publicação transacional |
| Agendamento | `server/scheduler.js` | `node-cron`; watchdog de frescura a cada 30 min |
| Histórico / auditoria | tabelas `price_history`, `changes`, `snapshots`, `runs`, `alerts` | Cada publicação e cada execução ficam registadas |
| Motor de cálculo | `shared/engine.js` | Mesmo código no browser e no servidor |

## Recolha automática de preços (a funcionalidade principal)

**Fonte: dados abertos do Simulador de Preços da ERSE.** Por lei, os comercializadores têm de comunicar à ERSE todas as ofertas comerciais em BTN, trimestralmente **e sempre que se alteram**. A ERSE publica-as num ZIP com dois CSV. É a fonte oficial, completa e estável — cobre os 23 comercializadores com ofertas domésticas (EDP Comercial, Endesa, Goldenergy, Repsol, Iberdrola, Galp, MEO Energia, Plenitude, SU Eletricidade, Luzboa, Coopérnico, …) e os que venham a surgir.

Fluxo em cada verificação (de hora a hora por omissão — `COLLECT_CRON`):

1. Lê `https://simuladorprecos.erse.pt/config/Settings.json` → `csvPath` (o nome do ficheiro tem a data/hora de publicação).
2. Se o ficheiro é o mesmo da última publicação → **reconfirma** todos os preços (atualiza `last_confirmed`) sem descarregar.
3. Se mudou → descarrega o ZIP (só aceita `https://simuladorprecos.erse.pt`, limite 40 MB), compara o SHA-256.
4. Interpreta `CondComerciais.csv` + `Precos_ELEGN.csv` (BOM, `;`, vírgula decimal; esquema verificado no ficheiro real de 30/11/2026).
5. **Valida**: colunas obrigatórias, nº mínimo de ofertas/comercializadores, preços em intervalos plausíveis, sanidade da tarifa regulada, e **rejeita ficheiros parciais** (se desaparecerem > 35 % das ofertas).
6. Numa única transação: grava o snapshot, deteta **novas ofertas, ofertas retiradas, alterações de preço (por potência e opção horária) e de condições/campanhas** (descontos, reembolsos, validade, fidelização, débito direto, texto da campanha…), fecha a versão anterior no histórico e abre a nova, recalcula as estatísticas de mercado.
7. Resolve ou levanta alertas.

Garantias para o utilizador:

- Cada preço mostra **origem** (ERSE), **data de publicação oficial**, **quando foi confirmado** e **quando foi detetado**.
- Se a fonte falhar, os dados anteriores **não** são apresentados como atuais: após `STALE_AFTER_HOURS` (30 h) sem confirmação aparece um aviso em todo o site e é gerado um alerta crítico.
- Ofertas fora do período de validade (`Data ini`/`Data fim`) são excluídas automaticamente.
- Não existem preços escritos no código. Sem fonte disponível, não há preços — o site diz isso.

### Porque não fazer scraping dos websites dos comercializadores?

Analisado e **não implementado de propósito**:

- Não temos conhecimento de APIs públicas e documentadas de preços destes comercializadores, e não inventámos integrações. Se alguma existir ou vier a existir, pode ser ligada como fonte adicional (ver abaixo).
- O scraping é frágil (HTML muda sem aviso), juridicamente incerto (termos de utilização) e cobriria menos ofertas do que a ERSE.
- A ERSE recebe os mesmos dados diretamente dos comercializadores, com obrigação legal de atualização.

A arquitetura está preparada para fontes adicionais: um adaptador é um módulo com `SOURCE`, `discover()`, `download()` e `parseZip()`/parse equivalente (ver `server/sources/erse.js`). Se um comercializador publicar uma API/feed oficial, basta criar `server/sources/<nome>.js` e registá-lo no agendador.

**Latência:** a frescura dos preços é limitada pela rapidez com que o comercializador comunica à ERSE e a ERSE publica. No ficheiro analisado, a publicação mais recente era de 30/11/2026 09:26 e incluía ofertas que terminam a 30/11 e 05/12 — ou seja, a ERSE atualiza com frequência. Ofertas indexadas (OMIE) são atualizadas mensalmente pela ERSE.

## Gás natural

- Mesma fonte oficial (ficheiro da ERSE): termo fixo (€/dia) e energia (€/kWh) por **escalão de consumo** (1: ≤ 220 m³/ano · 2: 221–500 · 3: 501–1 000 · 4: 1 001–10 000). Tarifas reguladas (CUR) incluídas.
- Histórico, deteção de alterações e alertas iguais aos da eletricidade (tabelas `gas_prices`, `gas_price_history`; `changes.energy = 'gas'`).
- Impostos (`data/regulatory/2026.json` → `gas`): IVA 23 % e ISP 0,0146 €/kWh (inclui adicionamento de CO₂). **Valores calibrados** para reproduzir as faturas-tipo oficiais da ERSE de outubro de 2026 (17,38 € e 32,53 €/mês; erro < 0,3 %). Não foi possível confirmar diretamente a taxa de ISP numa fonte legal a partir deste ambiente — confirmar com uma fatura real de gás.
- Taxa de ocupação do subsolo (TOS): depende do município; lida da fatura ou indicada pelo utilizador (igual para todos os comercializadores).
- Leitura de faturas de gás: escalão, m³, fator de conversão kWh/m³, termo fixo, energia, TOS, total. Em faturas duais (luz + gás) lê só a secção escolhida e permite ler a outra.

## Motor de comparação

- Opções **simples, bi-horária e tri-horária** (com preços de fora de vazio/vazio e ponta/cheias/vazio), 13 escalões de potência (1,15 a 41,4 kVA).
- Tarifas fixas e **indexadas**, renováveis, débito direto / fatura eletrónica obrigatórios, fidelização, ofertas condicionadas, ofertas duais (luz+gás).
- Descontos e reembolsos declarados à ERSE (fixos, % sobre potência/energia, €/kWh) e descontos de **boas-vindas** (desativáveis). As boas-vindas **não se aplicam** às ofertas do comercializador atual do utilizador (já é cliente) e, quando o texto diz "X € por mês durante N meses", conta-se X × N (o valor declarado à ERSE às vezes é maior).
- O tarifário atual do utilizador é reconhecido no ranking (mesmo comercializador e mesmos preços) e é indicada a sua posição.
- **Serviços adicionais obrigatórios** somados ao custo.
- Custo mensal e anual de cada oferta, ranking, melhor tarifa, poupança mensal/anual e diferença face ao contrato atual (ou à tarifa regulada).
- **Impostos e taxas** (`data/regulatory/2026.json`, com fontes):
  - IVA 6 % nos primeiros 200 kWh/30 dias (300 kWh famílias numerosas) até 6,9 kVA, proporcional aos dias; 23 % no restante.
  - IVA 6 % só sobre a componente fixa da **Tarifa de Acesso às Redes** (valores da Diretiva ERSE 10/2025) até 3,45 kVA; 23 % no restante termo de potência.
  - IEC 0,001 €/kWh (23 %), taxa DGEG 0,07 €/mês (23 %), Contribuição Audiovisual 2,85 €/mês (6 %, isenta < 400 kWh/ano).
- Valores **com IVA e sem IVA** distinguidos no detalhe de cada oferta.
- Validação contra a fatura real: o motor recalcula o período faturado com os preços atuais e mostra a diferença face ao total da fatura.

Verificação: a tarifa regulada a 3,45 kVA com 1 900 kWh/ano dá 459,62 €/ano (cálculo feito à mão no teste `tests/engine.test.js`).

## Leitura de faturas

- **PDF com texto** → `pdf.js` (reconstrução de linhas por coordenadas).
- **PDF digitalizado, JPG, PNG** → `Tesseract.js` com modelo de português, servido localmente.
- Extrai: comercializador, potência, opção horária, período e nº de dias, consumo total e por período, preços de energia por período (soma energia + acesso às redes quando a fatura os separa), termo de potência e total faturado. Indica a confiança de cada campo e assinala no formulário o que veio da fatura para o utilizador confirmar.
- **Privacidade:** tudo corre no browser; nenhum ficheiro é enviado para o servidor nem guardado; não se extraem nome, morada, NIF nem CPE.
- Limitação: os layouts variam entre comercializadores; os padrões cobrem os formatos usuais (linhas "Energia Vazio 100 kWh 0,1102 €/kWh", "Termo de potência … €/dia", "Período … a …"). Para robustez adicional, ver "Próximos passos".

## Segurança, acessibilidade, SEO e desempenho

- CSP restritiva (`script-src 'self'`, sem inline, sem CDNs), `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`.
- Todo o conteúdo vindo da fonte é escapado; links só `http(s)` (URLs `javascript:` do CSV são descartados); SQL só com parâmetros; validação de todos os parâmetros da API; limite de pedidos por IP; corpo JSON limitado a 10 KB.
- Nenhuma credencial no frontend. O endpoint de recolha manual exige `ADMIN_TOKEN` (comparação em tempo constante).
- Acessibilidade: HTML semântico, "saltar para o conteúdo", `aria-current`, `aria-live`, foco visível, navegação por teclado nas linhas da tabela, `prefers-reduced-motion`, contraste AA, legenda em todos os gráficos com ≥ 2 séries.
- SEO: títulos/descrições por secção, Open Graph, JSON-LD `WebApplication`, `robots.txt`, `sitemap.xml` (substituir o domínio).
- Desempenho: sem frameworks; fonte Inter auto-alojada; pdf.js e OCR só são carregados quando o utilizador envia uma fatura; cache longa em `/vendor`.

## Configuração (`.env.example`)

| Variável | Omissão | Descrição |
|---|---|---|
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Porta HTTP |
| `DB_PATH` | `data/comparador.db` | Ficheiro SQLite |
| `COLLECT_CRON` | `7 * * * *` | Frequência da verificação (hora de Lisboa) |
| `COLLECT_ON_START` | `true` | Recolha no arranque se a última tiver > 50 min |
| `DISABLE_SCHEDULER` | `false` | Desativar (ex.: se usar `npm run collect` num cron externo) |
| `STALE_AFTER_HOURS` | `30` | A partir de quando os preços são marcados como desatualizados |
| `MAX_REMOVED_SHARE` | `0.35` | Fração máxima de ofertas desaparecidas antes de rejeitar o ficheiro |
| `ALERT_WEBHOOK_URL` | — | **Requer configuração**: webhook Slack/Discord/Teams/n8n para alertas |
| `ADMIN_TOKEN` | — | **Requer configuração**: ativa `POST /api/admin/collect` e `GET /api/admin/runs` |
| `TRUST_PROXY` | `false` | `true` atrás de nginx/Cloudflare (IP real para o rate-limit) |

## Produção

```bash
docker build -t comparador-pt .
```

```bash
docker run -d -p 3000:3000 -v comparador-data:/app/var --env-file .env comparador-pt
```

Coloque um proxy HTTPS (nginx, Caddy, Cloudflare) à frente. O volume `/app/var` guarda a base de dados e todo o histórico — faça cópias de segurança.

## Alojamento gratuito sem Node.js (InfinityFree e semelhantes)

O plano gratuito da InfinityFree não corre Node.js e apaga ficheiros HTML/JS acima de 1 MB. Solução incluída:

- `node scripts/build-demo.mjs <url-do-servidor> site --static [--auto]` gera uma pasta `site/` com `index.html` (< 200 KB) e os dados em `dados/parte-N.json` (< 1 MB cada). Só precisa de alojamento de ficheiros.
- `.github/workflows/atualizar-precos.yml` faz a atualização automática no GitHub Actions (gratuito): de hora a hora recolhe a ERSE, gera `site/` e envia por FTP para `/htdocs/`. Requer os segredos `FTP_SERVER`, `FTP_USERNAME`, `FTP_PASSWORD`.
- Limitações: o GitHub desativa tarefas agendadas em repositórios sem atividade durante 60 dias (reativar no separador Actions); a leitura de fotografias (OCR) só existe na versão com servidor Node.

## Manutenção anual

- `data/regulatory/AAAA.json`: em dezembro, quando a ERSE publicar as tarifas do ano seguinte, criar o ficheiro novo (TAR de potência) e rever IVA/IEC/CAV/DGEG. Se não existir, o sistema gera um alerta `regulatory_outdated` e o site indica-o.
- `data/suppliers.json`: nomes comerciais de novos códigos de comercializador (gera alerta informativo; até lá aparece o código).

## Próximos passos sugeridos

1. Domínio + HTTPS + `sitemap.xml` com o domínio real.
2. Alertas por email para utilizadores ("avise-me quando houver uma oferta X € mais barata") — exige consentimento RGPD e serviço SMTP.
3. Melhorar a leitura de faturas com amostras reais anonimizadas de cada comercializador (padrões específicos por layout) ou, com consentimento explícito, um serviço de IA documental no servidor.
4. Tarifa social e Regiões Autónomas.
5. Migração para PostgreSQL se o histórico crescer muito ou houver várias instâncias.
