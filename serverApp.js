import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { router as apiRouter } from "./routes/api.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const app = express();
app.use(express.json());
// Serving /public here is for local dev convenience (`node server.js`).
// On Vercel, the top-level public/ directory is served directly by the
// platform's static CDN — this middleware simply never sees those requests
// there, so there's no duplicate handling.
app.use(express.static(path.join(__dirname, "public")));
app.use("/api", apiRouter);

// Always return JSON from the API, never Express's default HTML error page.
app.use("/api", (err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Unexpected server error" });
});
