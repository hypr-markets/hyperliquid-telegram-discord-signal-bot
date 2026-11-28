import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage as HttpRequest, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { SourceHooks, StopSource } from "./types.ts";

/**
 * A small HTTP server on this computer only (127.0.0.1). POST a signal as plain text or JSON
 * ({"text": "...", "id": "optional-unique-id"}) with the shared secret in the X-Hypr-Key header or ?key=.
 * TradingView, Zapier or a script can reach it through a tunnel the trader runs (ngrok, Cloudflare Tunnel).
 */

export interface WebhookOptions extends SourceHooks {
  port: number;
  secret: string;
  /** Always 127.0.0.1 in the app; tests may pass it too. */
  host?: string;
}

const MAX_BODY = 16 * 1024;

function sameSecret(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb) && a.length > 0;
}

function send(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function readBody(req: HttpRequest): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** Reads the signal text and optional id out of a request body. */
export function readWebhookBody(body: string, contentType: string | undefined): { text: string; id?: string } {
  const trimmed = body.trim();
  if (/json/i.test(contentType ?? "") || /^[{\[]/.test(trimmed)) {
    try {
      const j = JSON.parse(trimmed) as Record<string, unknown> | string;
      if (typeof j === "string") return { text: j };
      const text = [j.text, j.message, j.content, j.signal, j.alert].find((v) => typeof v === "string") as string | undefined;
      const id = j.id ?? j.message_id ?? j.alert_id;
      return { text: text ?? "", id: id == null ? undefined : String(id) };
    } catch {
      /* not JSON after all: use the raw text */
    }
  }
  return { text: trimmed };
}

/** Starts the server. Resolves with the stop function and the port it listens on (useful when port is 0). */
export async function startWebhook(o: WebhookOptions): Promise<{ stop: StopSource; port: number }> {
  const host = o.host ?? "127.0.0.1";
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://${host}`);
      if (req.method === "GET") return send(res, 200, { ok: true, app: "Hypr Signal Follower", hint: "POST a signal here with your secret." });
      if (req.method !== "POST") return send(res, 405, { ok: false, error: "Use POST" });
      const key = (req.headers["x-hypr-key"] as string | undefined) ?? (req.headers.authorization?.replace(/^Bearer\s+/i, "") || undefined) ?? url.searchParams.get("key") ?? "";
      if (!sameSecret(key, o.secret)) return send(res, 401, { ok: false, error: "Wrong or missing secret" });
      let body: string;
      try {
        body = await readBody(req);
      } catch {
        return send(res, 413, { ok: false, error: "Body too large (16 KB max)" });
      }
      const { text, id } = readWebhookBody(body, req.headers["content-type"]);
      if (!text) return send(res, 400, { ok: false, error: 'No signal text. Send plain text or JSON {"text": "LONG BTC"}' });
      const outcome = o.onMessage({ id: `wh:${id ?? randomUUID()}`, time: Date.now(), text, chat: { id: "webhook", title: "Webhook" } });
      return send(res, 200, { ok: outcome.status === "queued", ...outcome });
    } catch (e) {
      return send(res, 500, { ok: false, error: (e as Error).message });
    }
  });

  o.onStatus("connecting");
  await new Promise<void>((resolve, reject) => {
    server.once("error", (e: NodeJS.ErrnoException) => {
      reject(e.code === "EADDRINUSE" ? new Error(`Port ${o.port} is already in use by another program. Pick another port.`) : e);
    });
    server.listen(o.port, host, () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  o.onStatus("connected", `http://${host}:${port}`);
  o.log(`Webhook listening on http://${host}:${port} (this computer only)`);
  server.on("error", (e) => o.onStatus("error", e.message));

  return {
    port,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
        o.onStatus("off");
      }),
  };
}
