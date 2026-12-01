import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

let cache = null;

export function loadRegulatory() {
  if (cache) return cache;
  const files = fs.readdirSync(config.regulatoryDir).filter((f) => /^\d{4}\.json$/.test(f));
  cache = files.map((f) => JSON.parse(fs.readFileSync(path.join(config.regulatoryDir, f), "utf8")))
    .sort((a, b) => a.validFrom.localeCompare(b.validFrom));
  if (!cache.length) throw new Error("Sem parâmetros regulatórios em data/regulatory/");
  return cache;
}

/** Parâmetros em vigor numa data; se nenhum cobrir a data, devolve o mais recente marcado como desatualizado. */
export function regulatoryFor(isoDate = new Date().toISOString().slice(0, 10)) {
  const all = loadRegulatory();
  const hit = all.find((r) => r.validFrom <= isoDate && isoDate <= r.validTo);
  if (hit) return { ...hit, outdated: false };
  return { ...all[all.length - 1], outdated: true };
}
