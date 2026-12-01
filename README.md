<p align="center">
  <img src="public/favicon.svg" width="72" alt="" />
</p>

<h1 align="center">ComparaWatt</h1>

<p align="center">
  <strong>Compare eletricidade e gás natural em Portugal com os preços oficiais de hoje.</strong><br />
  Gratuito · open source · sem registo · a sua fatura nunca sai do seu dispositivo
</p>

<p align="center">
  <a href="https://comparawatt.free.je"><strong>🌐 Abrir o comparador → comparawatt.free.je</strong></a>
</p>

---

## Porquê o ComparaWatt?

- **Preços oficiais, sempre atualizados** — os preços vêm dos dados abertos da [ERSE](https://simuladorprecos.erse.pt/), onde os comercializadores são obrigados por lei a comunicar cada oferta. O site verifica a fonte **de hora a hora**, automaticamente.
- **Transparência total** — cada preço mostra a origem, a data de publicação oficial e quando foi confirmado. Se a fonte falhar, o site avisa em vez de mostrar preços antigos como atuais.
- **Histórico de preços** — cada alteração (preço, nova oferta, campanha retirada) fica registada com o valor anterior e o novo.
- **Leitura de faturas** — carregue a fatura em PDF e os dados são preenchidos automaticamente (potência, consumo, preços, período). A leitura é feita **no seu browser**: o ficheiro não é enviado para lado nenhum.
- **Cálculo rigoroso** — IVA (6 % / 23 % conforme as regras da ERSE), IEC, taxa DGEG, contribuição audiovisual e, no gás, ISP e taxa de ocupação do subsolo. Descontos e campanhas declarados à ERSE incluídos (e os de boas-vindas não contam se já for cliente).
- **Eletricidade e gás** — tarifas simples, bi-horárias e tri-horárias; gás natural por escalão de consumo; tarifas reguladas incluídas como referência.

## Como usar

1. Abra **[comparawatt.free.je](https://comparawatt.free.je)** e carregue em **Comparar**.
2. Escolha **Eletricidade** ou **Gás natural** e carregue a sua fatura (PDF) — ou preencha os dados à mão.
3. Confirme os valores e veja o ranking, quanto pode poupar e as condições de cada oferta.

> Mudar de comercializador é gratuito e não interrompe o fornecimento. Confirme sempre as condições na ficha oficial da oferta antes de mudar.

## Como funciona por dentro

```
ERSE (dados abertos) ──► recolha automática (de hora a hora, GitHub Actions)
                          ├─ validação dos dados antes de publicar
                          ├─ deteção de alterações + histórico (SQLite)
                          └─ geração do site ──► alojamento (FTP)
Browser ──► comparação + leitura da fatura (pdf.js) — tudo no dispositivo
```

- **Backend / recolha:** Node.js 22, SQLite nativo, validação e alertas — ver [`docs/TECNICO.md`](docs/TECNICO.md) e [`docs/FONTES.md`](docs/FONTES.md).
- **Frontend:** HTML, CSS e JavaScript sem frameworks; gráficos SVG próprios; modo claro/escuro; acessível e rápido.
- **Testes:** `npm test` (recolha, deteção de alterações, cálculo de impostos, leitura de faturas, API).

## Correr localmente

```bash
npm install
npm start      # http://localhost:3000 — recolhe a ERSE no arranque e depois de hora a hora
```

## Contribuir

Sugestões e correções são muito bem-vindas! Em particular:

- **Faturas de outros comercializadores** — se a leitura falhar na sua fatura, abra uma *issue* descrevendo o formato (sem dados pessoais: nome, morada, NIF ou CPE).
- **Impostos do gás** — os valores do ISP foram calibrados com as faturas-tipo da ERSE; confirmações com faturas reais ajudam.
- Se o projeto lhe foi útil, deixe uma ⭐ — ajuda outras pessoas a encontrá-lo.

## Aviso

O ComparaWatt é independente e não é afiliado à ERSE nem a qualquer comercializador. Os valores são estimativas baseadas nos dados oficiais publicados; a decisão de mudar é sempre sua. Para uma comparação oficial, use também o [simulador da ERSE](https://simuladorprecos.erse.pt/).
