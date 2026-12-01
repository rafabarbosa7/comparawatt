// Alertas: guardados na BD, escritos no log e (opcionalmente) enviados para um webhook
// (Slack, Discord, Teams, n8n, …) definido em ALERT_WEBHOOK_URL.
import { config } from "./config.js";
import { nowIso } from "./db.js";

export async function raiseAlert(db, { level = "warning", code, message }) {
  const open = db.prepare("SELECT * FROM alerts WHERE code = ? AND resolved_at IS NULL ORDER BY id DESC LIMIT 1").get(code);
  const now = nowIso();
  let notify = true;
  if (open) {
    const last = open.last_notified_at ? Date.parse(open.last_notified_at) : 0;
    notify = Date.now() - last > config.alertRepeatHours * 3600_000;
    db.prepare("UPDATE alerts SET message = ?, level = ?, last_notified_at = COALESCE(?, last_notified_at) WHERE id = ?")
      .run(message, level, notify ? now : null, open.id);
  } else {
    db.prepare("INSERT INTO alerts (created_at, last_notified_at, level, code, message) VALUES (?, ?, ?, ?, ?)").run(now, now, level, code, message);
  }
  const line = `[alerta:${level}] ${code} — ${message}`;
  (level === "info" ? console.log : console.warn)(line);
  if (notify && config.alertWebhookUrl && level !== "info") await sendWebhook(line);
}

export function resolveAlerts(db, codes) {
  const now = nowIso();
  const stmt = db.prepare("UPDATE alerts SET resolved_at = ? WHERE code = ? AND resolved_at IS NULL");
  for (const c of codes) stmt.run(now, c);
}

async function sendWebhook(text) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 10000);
    // Formato compatível com Slack/Discord/Mattermost ("text" e "content").
    await fetch(config.alertWebhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, content: text }),
      signal: ctrl.signal,
    });
    clearTimeout(t);
  } catch (e) {
    console.warn("[alerta] falha ao enviar webhook:", e.message);
  }
}
