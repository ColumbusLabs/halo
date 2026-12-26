// oxlint-disable effecttsgo/node-builtin-import -- a standalone LaunchAgent run by plain Node outside Halo's Effect runtime.
import * as NodeHttp from "node:http";

import {
  isHaloMacAppAction,
  isHaloMacAppId,
  runMacAppAction,
  type HaloMacAppAction,
  type HaloMacAppActionResult,
  type HaloMacAppId,
} from "./apps.halo.ts";
import {
  HALO_MAC_AGENT_MOUNT_PATH,
  HALO_MAC_AGENT_VERSION,
  verifyBearerToken,
} from "./config.halo.ts";
import { createMacMetricsSampler, type HaloMacStatus } from "./metrics.halo.ts";
import { createServicesSampler } from "./services.halo.ts";

const MAX_BODY_BYTES = 4 * 1024;

export interface MacAgentServerOptions {
  readonly token: string;
  readonly mountPath?: string;
  readonly label?: string;
  readonly sampleStatus?: (fresh?: boolean) => Promise<HaloMacStatus>;
  readonly executeAppAction?: (
    appId: HaloMacAppId,
    action: HaloMacAppAction,
  ) => Promise<HaloMacAppActionResult>;
}

export function normalizeAgentPathname(
  rawUrl: string | undefined,
  mountPath = HALO_MAC_AGENT_MOUNT_PATH,
): string {
  const pathname = new URL(rawUrl ?? "/", "http://127.0.0.1").pathname;
  const normalizedMount = mountPath.replace(/\/+$/u, "");
  if (
    normalizedMount.length > 0 &&
    (pathname === normalizedMount || pathname.startsWith(`${normalizedMount}/`))
  ) {
    return pathname.slice(normalizedMount.length) || "/";
  }
  return pathname;
}

function writeJson(
  res: NodeHttp.ServerResponse,
  statusCode: number,
  body: Record<string, unknown> | HaloMacStatus | HaloMacAppActionResult,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJsonBody(req: NodeHttp.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error("Request body too large.");
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  return JSON.parse(text);
}

export function createMacAgentServer(options: MacAgentServerOptions): NodeHttp.Server {
  const mountPath = options.mountPath ?? HALO_MAC_AGENT_MOUNT_PATH;
  const defaultSampler = createMacMetricsSampler({
    services: createServicesSampler({ agentVersion: HALO_MAC_AGENT_VERSION }),
  });
  const sampleStatus =
    options.sampleStatus ?? ((fresh?: boolean) => defaultSampler(options.label, fresh));
  const executeAppAction = options.executeAppAction ?? runMacAppAction;

  return NodeHttp.createServer((req, res) => {
    void (async () => {
      const method = (req.method ?? "GET").toUpperCase();
      const route = normalizeAgentPathname(req.url, mountPath);

      if (method === "GET" && route === "/v1/health") {
        writeJson(res, 200, {
          ok: true,
          service: "halo-mac-agent",
          version: HALO_MAC_AGENT_VERSION,
        });
        return;
      }

      if (!verifyBearerToken(req.headers.authorization, options.token)) {
        writeJson(res, 401, { error: "Unauthorized" });
        return;
      }

      if (method === "GET" && route === "/v1/status") {
        const status = await sampleStatus();
        writeJson(res, 200, status);
        return;
      }

      if (method === "POST" && route === "/v1/apps/action") {
        let parsed: unknown;
        try {
          parsed = await readJsonBody(req);
        } catch (error) {
          writeJson(res, 400, {
            error: error instanceof Error ? error.message : "Invalid JSON body.",
          });
          return;
        }
        const record =
          typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
        if (!isHaloMacAppId(record.appId) || !isHaloMacAppAction(record.action)) {
          writeJson(res, 400, {
            error:
              "Expected valid appId (chatgpt, antigravity, claude, halo) and action (open, force-close).",
          });
          return;
        }
        const result = await executeAppAction(record.appId, record.action);
        const status = await sampleStatus(true);
        writeJson(res, result.ok ? 200 : 500, {
          ...result,
          status,
        });
        return;
      }

      writeJson(res, 404, { error: "Not found" });
    })().catch((error) => {
      if (!res.headersSent) {
        writeJson(res, 500, {
          error: error instanceof Error ? error.message : "Internal server error",
        });
      } else {
        res.end();
      }
    });
  });
}
