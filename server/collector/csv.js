// Parser CSV robusto: separador configurável, aspas, BOM, quebras de linha CRLF/LF.

export function parseCsv(text, delimiter = ";") {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === "") inQuotes = true;
    else if (ch === delimiter) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** Converte em objetos usando a primeira linha como cabeçalho. */
export function parseCsvObjects(text, delimiter = ";") {
  const [header, ...rows] = parseCsv(text, delimiter);
  if (!header) return { header: [], records: [] };
  const h = header.map((x) => x.trim());
  const records = rows.map((r) => {
    const o = {};
    h.forEach((k, i) => { o[k] = (r[i] ?? "").trim(); });
    return o;
  });
  return { header: h, records };
}

/** Número em formato PT ("0,1711", "2E-05", "1.234,5"). Devolve null se vazio/inválido. */
export function ptNumber(v) {
  if (v == null) return null;
  let s = String(v).trim();
  if (!s) return null;
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, "");
  s = s.replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Data dd/mm/aaaa -> aaaa-mm-dd (ou null). */
export function ptDate(v) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(v || "").trim());
  if (!m) return null;
  return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}
