import express from "express";
import path from "node:path";
import { config } from "./config.js";
import { getDb } from "./db.js";
import { createApi } from "./api.js";
import { startScheduler } from "./scheduler.js";

export function createApp(db) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", process.env.TRUST_PROXY === "true" ? 1 : false);

  // Cabeçalhos de segurança (CSP restrita: sem scripts de terceiros, sem inline).
  app.use((req, res, next) => {
    res.set({
      "Content-Security-Policy": [
        "default-src 'self'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "worker-src 'self' blob:",
        "style-src 'self'",
        "img-src 'self' data: blob:",
        "font-src 'self'",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join("; "),
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
      "Cross-Origin-Opener-Policy": "same-origin",
      "X-Frame-Options": "DENY",
    });
    next();
  });

  // Limitação de pedidos simples por IP (API).
  const hits = new Map();
  const WINDOW = 5 * 60_000, MAX = 600;
  setInterval(() => hits.clear(), WINDOW).unref();
  app.use("/api", (req, res, next) => {
    const k = req.ip || "?";
    const n = (hits.get(k) || 0) + 1;
    hits.set(k, n);
    if (n > MAX) return res.status(429).json({ error: "Demasiados pedidos. Tente novamente dentro de alguns minutos." });
    next();
  });

  app.get("/healthz", (req, res) => res.json({ ok: true }));
  app.use("/api", createApi(db));

  const nm = path.join(config.root, "node_modules");
  const longCache = { maxAge: "30d", immutable: true };
  app.use("/vendor/pdfjs", express.static(path.join(nm, "pdfjs-dist", "build"), longCache));
  app.use("/vendor/tesseract", express.static(path.join(nm, "tesseract.js", "dist"), longCache));
  app.use("/vendor/tesseract-core", express.static(path.join(nm, "tesseract.js-core"), longCache));
  app.use("/vendor/tessdata", express.static(path.join(nm, "@tesseract.js-data", "por", "4.0.0_best_int"), longCache));
  app.use("/vendor/fonts", express.static(path.join(nm, "@fontsource-variable", "inter", "files"), longCache));
  app.use("/shared", express.static(config.sharedDir, { maxAge: "1h" }));
  app.use(express.static(config.publicDir, { maxAge: "1h", extensions: ["html"] }));
  app.use((req, res) => res.status(404).sendFile(path.join(config.publicDir, "404.html")));
  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = getDb();
  const app = createApp(db);
  app.listen(config.port, config.host, () => console.log(`Comparador a correr em http://localhost:${config.port}`));
  startScheduler(db);
}
