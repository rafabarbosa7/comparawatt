import cron from "node-cron";
import { config } from "./config.js";
import { runCollection, checkHousekeeping } from "./collector/index.js";

export function startScheduler(db) {
  if (config.disableScheduler) {
    console.log("[agendador] desativado (DISABLE_SCHEDULER=true)");
    return null;
  }
  if (!cron.validate(config.collectCron)) throw new Error(`COLLECT_CRON inválido: ${config.collectCron}`);
  const task = cron.schedule(config.collectCron, async () => {
    const r = await runCollection(db, { trigger: "schedule" });
    console.log(`[agendador] recolha ${r.status}: ${r.message}`);
  }, { timezone: "Europe/Lisbon" });
  // Verificação de frescura independente da recolha (ex.: se a recolha ficar bloqueada)
  const watchdog = setInterval(() => checkHousekeeping(db).catch(() => {}), 30 * 60_000);
  watchdog.unref();

  if (config.collectOnStart) {
    const last = db.prepare("SELECT finished_at FROM runs WHERE status IN ('published','unchanged') ORDER BY id DESC LIMIT 1").get();
    const ageMin = last ? (Date.now() - Date.parse(last.finished_at)) / 60_000 : Infinity;
    if (ageMin > 50) {
      runCollection(db, { trigger: "startup" }).then((r) => console.log(`[agendador] recolha inicial ${r.status}: ${r.message}`));
    }
  }
  console.log(`[agendador] recolha automática ativa (${config.collectCron}, Europe/Lisbon)`);
  return task;
}
