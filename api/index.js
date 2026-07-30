// Vercel serverless entrypoint. An Express app is itself a valid Node
// request handler ((req, res) => void), so exporting it directly is enough —
// no adapter needed. vercel.json rewrites every /api/* request here.
import { app } from "../serverApp.js";

export default app;
