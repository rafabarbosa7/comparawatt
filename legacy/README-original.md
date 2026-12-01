# Comparador de Eletricidade PT (Protótipo)

Protótipo de site de comparação de preços de eletricidade em Portugal, inspirado no simulador oficial da ERSE, com a melhoria de **upload de fatura**.

## Como usar

1. Abre o ficheiro `index.html` no browser (Chrome, Firefox, Edge, Safari).
2. Arrasta uma fatura (PDF ou imagem) ou preenche os dados manualmente.
3. Clica em **Extrair dados da fatura** (simulação) ou confirma os valores.
4. Clica em **Comparar com o mercado**.

## Características

- Interface limpa estilo ERSE
- Upload de fatura (PDF / imagem)
- Extração simulada de dados (potência, kWh, preços)
- Comparação com tarifas de exemplo do mercado livre + tarifa regulada
- Ranking por custo anual estimado
- Filtros (preço fixo, 100% verde, DD+FE)
- Cálculo de poupança anual estimada
- Tudo corre no browser (sem envio de dados para servidor)

## Limitações (importante)

- **Extração de fatura é simulada** — em produção precisaria de OCR real (Tesseract, Google Vision, Azure Form Recognizer, etc.) ou parsing de PDF.
- **Tarifas são exemplos** baseados em dados públicos de 2026. Não são atualizadas em tempo real.
- O cálculo de IVA e taxas é uma aproximação.
- Não substitui o simulador oficial da ERSE: https://simuladorprecos.erse.pt/

## Como evoluir para produção

1. Integrar leitura real de PDF (pdf.js) + OCR.
2. Atualizar tarifas periodicamente a partir do CSV de ofertas comerciais da ERSE.
3. Adicionar suporte completo a bi-horária e tri-horária.
4. Incluir mais comercializadores e condições (fidelização, campanhas).
5. Backend para histórico e alertas (opcional).
6. Cumprir RGPD (não armazenar faturas ou anonimizar).

## Ficheiros

- `index.html` — aplicação completa (HTML + CSS + JS embutidos)

Basta abrir este ficheiro no browser. Não precisa de servidor.
