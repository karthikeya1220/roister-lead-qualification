import { serve } from "@hono/node-server";
import { closeDb, verifyUploadToken } from "@roister/shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { handleMultipartCampaignUpload } from "./lib/ingest.js";
import { requestWorkerShutdown, startWorkerLoop } from "./lib/workerLoop.js";

const app = new Hono();

const allowedOrigin = process.env.ALLOWED_ORIGIN || "http://localhost:3000";

app.use(
  "/worker/*",
  cors({
    origin: allowedOrigin,
    allowMethods: ["POST", "GET", "OPTIONS"],
    allowHeaders: ["Authorization", "Content-Type"],
    maxAge: 600,
  })
);

app.get("/health", (c) => c.json({ ok: true }));

// Track used upload nonces until their expiration timestamp to prevent replay
const usedNonces = new Map<string, number>();

function consumeUploadNonce(nonce: string, exp: number): boolean {
  const nowSec = Math.floor(Date.now() / 1000);
  for (const [k, expiry] of usedNonces) {
    if (expiry < nowSec) usedNonces.delete(k);
  }
  if (usedNonces.has(nonce)) return false;
  usedNonces.set(nonce, exp);
  return true;
}

app.post("/worker/campaigns", async (c) => {
  const secret = process.env.UPLOAD_SIGNING_SECRET;
  if (!secret) {
    return c.json({ error: "Server upload secret not configured" }, 500);
  }

  const authHeader = c.req.header("authorization") ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const payload = token ? verifyUploadToken(token, secret) : null;
  if (!payload || !consumeUploadNonce(payload.nonce, payload.exp)) {
    return c.json({ error: "Unauthorized or replayed upload token" }, 401);
  }

  try {
    // Access raw Node.js IncomingMessage for true streaming via busboy
    const incoming = (c.env as { incoming?: import("node:http").IncomingMessage })?.incoming;
    if (!incoming) {
      return c.json({ error: "Raw request stream unavailable" }, 500);
    }

    const result = await handleMultipartCampaignUpload(incoming);
    return c.json(result, 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Upload failed";
    const status = message.includes("limit") ? 413 : 400;
    return c.json({ error: message }, status);
  }
});

const port = Number(process.env.PORT || "4000");

const server = serve(
  {
    fetch: app.fetch,
    port,
  },
  (info) => {
    console.log(`[worker-http] listening on http://localhost:${info.port}`);
  }
);

if ("requestTimeout" in server) {
  server.requestTimeout = 300_000; // 5 minutes max upload duration
  server.headersTimeout = 60_000; // 1 minute headers timeout
}

// Start background worker loop
void startWorkerLoop();

const shutdown = async () => {
  console.log("[worker] shutting down...");
  requestWorkerShutdown();
  server.close();
  await closeDb();
  process.exit(0);
};

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
