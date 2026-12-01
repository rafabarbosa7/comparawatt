// Configuração central — tudo vem de variáveis de ambiente (nunca de código do frontend).
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function int(name, def) {
  const v = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(v) ? v : def;
}

export const config = {
  root,
  port: int("PORT", 3000),
  host: process.env.HOST || "0.0.0.0",
  dbPath: process.env.DB_PATH || path.join(root, "data", "comparador.db"),

  // Recolha automática
  collectCron: process.env.COLLECT_CRON || "7 * * * *", // de hora a hora, ao minuto 7
  collectOnStart: process.env.COLLECT_ON_START !== "false",
  disableScheduler: process.env.DISABLE_SCHEDULER === "true",
  httpTimeoutMs: int("HTTP_TIMEOUT_MS", 45000),
  userAgent: process.env.COLLECTOR_USER_AGENT || "ComparadorEletricidadePT/2.0 (recolha de dados públicos ERSE)",

  // Fonte oficial ERSE
  erseSettingsUrl: process.env.ERSE_SETTINGS_URL || "https://simuladorprecos.erse.pt/config/Settings.json",
  erseAllowedHost: "simuladorprecos.erse.pt",

  // Frescura / validação
  staleAfterHours: int("STALE_AFTER_HOURS", 30),
  maxRemovedShare: Number(process.env.MAX_REMOVED_SHARE || 0.35), // >35% de ofertas desaparecidas => rejeita snapshot
  minOffers: int("MIN_OFFERS", 40),
  minSuppliers: int("MIN_SUPPLIERS", 5),

  // Alertas (opcionais)
  alertWebhookUrl: process.env.ALERT_WEBHOOK_URL || "",
  alertRepeatHours: int("ALERT_REPEAT_HOURS", 6),

  // Administração (proteção do endpoint de recolha manual)
  adminToken: process.env.ADMIN_TOKEN || "",

  publicDir: path.join(root, "public"),
  sharedDir: path.join(root, "shared"),
  regulatoryDir: path.join(root, "data", "regulatory"),
  suppliersFile: path.join(root, "data", "suppliers.json"),
};
