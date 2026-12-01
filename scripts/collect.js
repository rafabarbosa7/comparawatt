// Executa uma recolha única (útil para cron do sistema, GitHub Actions ou testes manuais).
//   npm run collect
import { getDb } from "../server/db.js";
import { runCollection } from "../server/collector/index.js";

const db = getDb();
const r = await runCollection(db, { trigger: "cli" });
console.log(`[recolha] ${r.status}: ${r.message}`);
const changes = db.prepare("SELECT type, COUNT(*) n FROM changes WHERE snapshot_id = ? GROUP BY type").all(r.snapshotId ?? -1);
if (changes.length) console.table(changes);
process.exit(r.status === "failed" || r.status === "rejected" ? 1 : 0);
