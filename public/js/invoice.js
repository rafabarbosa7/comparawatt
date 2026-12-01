// Leitura real de faturas no browser:
//   PDF com texto  -> pdf.js (texto exato, rápido)
//   PDF digitalizado / JPG / PNG -> Tesseract OCR (português), tudo local
// Os ficheiros nunca são enviados para o servidor.
import { parseInvoiceText } from "/shared/invoice-parser.js";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PAGES = 6;
const OCR_PAGES = 3;

let pdfjsPromise = null;
function loadPdfJs() {
  pdfjsPromise ||= import("/vendor/pdfjs/pdf.min.mjs").then((m) => {
    m.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.mjs";
    return m;
  });
  return pdfjsPromise;
}

let tesseractPromise = null;
function loadTesseract() {
  tesseractPromise ||= new Promise((resolve, reject) => {
    if (window.Tesseract) return resolve(window.Tesseract);
    const s = document.createElement("script");
    s.src = "/vendor/tesseract/tesseract.min.js";
    s.onload = () => resolve(window.Tesseract);
    s.onerror = () => reject(new Error("Não foi possível carregar o motor de OCR."));
    document.head.appendChild(s);
  });
  return tesseractPromise;
}

/** Reconstrói linhas a partir dos fragmentos de texto do pdf.js (agrupados pela coordenada y). */
function itemsToLines(items) {
  const rows = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const x = it.transform[4], y = it.transform[5];
    let row = rows.find((r) => Math.abs(r.y - y) < Math.max(2, (it.height || 8) * 0.45));
    if (!row) { row = { y, parts: [] }; rows.push(row); }
    row.parts.push({ x, s: it.str, w: it.width || 0 });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => r.parts.sort((a, b) => a.x - b.x).map((p) => p.s).join(" ").replace(/\s+/g, " ").trim()).join("\n");
}

async function ocrImages(images, onProgress) {
  const Tesseract = await loadTesseract();
  onProgress?.({ stage: "A preparar o OCR (primeira utilização pode demorar alguns segundos)…", pct: 0.05 });
  let current = 0;
  const worker = await Tesseract.createWorker("por", 1, {
    workerPath: "/vendor/tesseract/worker.min.js",
    corePath: "/vendor/tesseract-core",
    langPath: "/vendor/tessdata",
    workerBlobURL: false,
    gzip: true,
    logger: (m) => {
      if (m.status === "recognizing text") {
        onProgress?.({ stage: `A reconhecer texto (página ${current + 1} de ${images.length})…`, pct: 0.1 + 0.85 * ((current + m.progress) / images.length) });
      }
    },
  });
  try {
    const out = [];
    for (current = 0; current < images.length; current++) {
      const { data } = await worker.recognize(images[current]);
      out.push(data.text);
    }
    return out.join("\n");
  } finally {
    await worker.terminate();
  }
}

async function renderPdfPages(doc, n) {
  const canvases = [];
  for (let i = 1; i <= Math.min(n, doc.numPages); i++) {
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale: 2.2 });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width; canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    canvases.push(canvas);
  }
  return canvases;
}

/**
 * @returns {Promise<{result, method, pages}>}
 */
export async function readInvoice(file, onProgress) {
  if (!file) throw new Error("Nenhum ficheiro selecionado.");
  if (file.size > MAX_BYTES) throw new Error("O ficheiro excede 10 MB.");
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  const isImg = /^image\/(jpeg|png)$/.test(file.type) || /\.(jpe?g|png)$/i.test(file.name);
  if (!isPdf && !isImg) throw new Error("Formato não suportado. Use PDF, JPG ou PNG.");

  if (isImg) {
    const text = await ocrImages([file], onProgress);
    return { result: parseInvoiceText(text), method: "ocr", pages: 1, text };
  }

  onProgress?.({ stage: "A abrir o PDF…", pct: 0.05 });
  const pdfjs = await loadPdfJs();
  const data = new Uint8Array(await file.arrayBuffer());
  let doc;
  const task = pdfjs.getDocument({ data, isEvalSupported: false, enableXfa: false });
  try {
    doc = await task.promise;
  } catch (e) {
    if (e?.name === "PasswordException") throw new Error("O PDF está protegido por palavra-passe. Abra-o, guarde uma cópia sem proteção e tente de novo.");
    throw new Error("Não foi possível ler o PDF.");
  }
  let text = "";
  for (let i = 1; i <= Math.min(MAX_PAGES, doc.numPages); i++) {
    onProgress?.({ stage: `A ler texto (página ${i} de ${Math.min(MAX_PAGES, doc.numPages)})…`, pct: 0.1 + 0.6 * (i / Math.min(MAX_PAGES, doc.numPages)) });
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    text += itemsToLines(content.items) + "\n";
  }
  let result = parseInvoiceText(text);
  let method = "pdf-text";
  let finalText = text;
  // PDF digitalizado (sem camada de texto) ou com texto insuficiente -> OCR das primeiras páginas
  if (text.replace(/\s/g, "").length < 120 || result.found < 2) {
    onProgress?.({ stage: "O PDF parece digitalizado — a usar OCR…", pct: 0.1 });
    const canvases = await renderPdfPages(doc, OCR_PAGES);
    const ocrText = await ocrImages(canvases, onProgress);
    const ocrResult = parseInvoiceText(ocrText);
    if (ocrResult.found > result.found) { result = ocrResult; method = "ocr"; finalText = ocrText; }
  }
  const pages = doc.numPages;
  await task.destroy();
  return { result, method, pages, text: finalText }; // o texto fica no browser (permite reler a outra secção de faturas duais)
}
