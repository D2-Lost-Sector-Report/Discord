import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Status, type Client, type ShardingManager } from "discord.js";

type ShardStatus =
  | "ready"
  | "connecting"
  | "reconnecting"
  | "resuming"
  | "idle"
  | "disconnected"
  | "offline";

type ShardSnapshot = {
  id: number;
  status: ShardStatus;
  ping: number;
  guilds: number;
  uptime: number | null;
  lastHeartbeat: string | null;
};

type Snapshot = {
  version: string;
  updatedAt: string;
  totalShards: number;
  totalGuilds: number;
  shards: ShardSnapshot[];
};

const CACHE_MS = 30_000;
const TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Resolves from both src/ (tsx) and dist/ (bundled build).
const VERSION: string = JSON.parse(
  readFileSync(join(__dirname, "..", "package.json"), "utf8"),
).version;

export function mapStatus(status: number | null): ShardStatus {
  switch (status) {
    case Status.Ready:
      return "ready";
    case Status.Connecting:
    case Status.Identifying:
    case Status.Nearly:
    case Status.WaitingForGuilds:
    case null:
      return "connecting";
    case Status.Reconnecting:
      return "reconnecting";
    case Status.Resuming:
      return "resuming";
    case Status.Idle:
      return "idle";
    case Status.Disconnected:
      return "disconnected";
    default:
      return "offline";
  }
}

// This function is serialized and executed in the shard process.
function readShard(client: Client) {
  const id = client.shard?.ids[0];
  const shard = id === undefined ? undefined : client.ws.shards.get(id);
  return {
    status: shard?.status ?? null,
    ping: shard?.ping ?? -1,
    guilds: client.guilds.cache.size,
    lastHeartbeat: shard?.lastPingTimestamp ?? -1,
  };
}

export function createStatusService(manager: ShardingManager, timeoutMs = TIMEOUT_MS) {
  const lastGuilds = new Map<number, number>();
  const readySince = new Map<number, number>();
  let cached: { snapshot: Snapshot; expires: number } | undefined;
  let pending: Promise<Snapshot> | undefined;

  manager.on("shardCreate", (shard) => {
    const notReady = () => readySince.delete(shard.id);
    shard.on("ready", () => readySince.set(shard.id, Date.now()));
    shard.on("resume", () => readySince.set(shard.id, Date.now()));
    shard.on("disconnect", notReady);
    shard.on("reconnecting", notReady);
    shard.on("death", notReady);
    shard.on("spawn", notReady);
  });

  async function collect(): Promise<Snapshot> {
    if (manager.totalShards === "auto") {
      throw new Error("Discord has not yet determined the shard count");
    }

    const totalShards = manager.totalShards;
    const shards = await Promise.all(
      Array.from({ length: totalShards }, async (_, id): Promise<ShardSnapshot> => {
        const offline = (): ShardSnapshot => ({
          id,
          status: "offline",
          ping: -1,
          guilds: lastGuilds.get(id) ?? 0,
          uptime: null,
          lastHeartbeat: null,
        });
        const shard = manager.shards.get(id);
        const child = shard?.process ?? shard?.worker;
        if (!shard || !child) return offline();

        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const result = await Promise.race([
            manager.broadcastEval(readShard, { shard: id }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error("IPC timed out")), timeoutMs);
            }),
          ]);
          if ((shard.process ?? shard.worker) !== child) return offline();

          const status = mapStatus(result.status);
          if (status === "offline") {
            console.error(`Unknown Discord status for shard ${id}: ${result.status}`);
            return offline();
          }
          lastGuilds.set(id, result.guilds);
          const readyAt = readySince.get(id);
          return {
            id,
            status,
            ping: Number.isFinite(result.ping) && result.ping >= 0 ? result.ping : -1,
            guilds: result.guilds,
            uptime: status === "ready" && readyAt !== undefined ? Date.now() - readyAt : null,
            lastHeartbeat:
              result.lastHeartbeat > 0
                ? new Date(result.lastHeartbeat).toISOString()
                : null,
          };
        } catch (error) {
          console.error(`Failed to collect status for shard ${id}:`, error);
          return offline();
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      }),
    );

    return {
      version: VERSION,
      updatedAt: new Date().toISOString(),
      totalShards,
      totalGuilds: shards.reduce((total, shard) => total + shard.guilds, 0),
      shards,
    };
  }

  return {
    getSnapshot(): Promise<Snapshot> {
      if (cached && Date.now() < cached.expires) return Promise.resolve(cached.snapshot);
      if (!pending) {
        pending = collect()
          .then((snapshot) => {
            cached = { snapshot, expires: Date.now() + CACHE_MS };
            return snapshot;
          })
          .finally(() => {
            pending = undefined;
          });
      }
      return pending;
    },
  };
}

export function createStatusServer(manager: ShardingManager, apiKey: string) {
  if (!apiKey || !UUID.test(apiKey)) throw new Error("STATUS_API_KEY must be a UUID");
  const expectedKey = Buffer.from(apiKey.toLowerCase());
  const service = createStatusService(manager);
  const server = createServer((request, response) => {
    const origin = request.headers.origin;
    const allowedOrigin =
      origin === "https://d2lostsector.report" || origin === "http://localhost:3000";
    response.setHeader("Vary", "Origin");
    response.setHeader("Cache-Control", "no-store");
    if (allowedOrigin) {
      response.setHeader("Access-Control-Allow-Origin", origin);
    }
    if (request.url !== "/status") {
      response.writeHead(404);
      response.end();
      return;
    }

    if (request.method === "OPTIONS") {
      if (allowedOrigin) {
        response.writeHead(204, {
          "Access-Control-Allow-Methods": "GET",
          "Access-Control-Allow-Headers": "X-API-Key",
        });
      } else {
        response.writeHead(403);
      }
      response.end();
      return;
    }

    if (request.method !== "GET") {
      response.writeHead(404);
      response.end();
      return;
    }

    const providedKey = request.headers["x-api-key"];
    if (
      typeof providedKey !== "string" ||
      !UUID.test(providedKey) ||
      !timingSafeEqual(Buffer.from(providedKey.toLowerCase()), expectedKey)
    ) {
      response.writeHead(401);
      response.end();
      return;
    }

    void service.getSnapshot().then(
      (snapshot) => {
        response.writeHead(200, {
          "Content-Type": "application/json",
        });
        response.end(JSON.stringify(snapshot));
      },
      (error: unknown) => {
        console.error("Failed to collect shard status:", error);
        response.writeHead(503, { "Cache-Control": "no-store" });
        response.end();
      },
    );
  });
  server.on("error", (error) => console.error("Status server error:", error));
  return server;
}

export function startStatusServer(manager: ShardingManager): void {
  const apiKey = process.env.STATUS_API_KEY;
  if (!apiKey || !UUID.test(apiKey)) {
    console.error("STATUS_API_KEY must be a UUID; status server not started");
    return;
  }
  const port = Number(process.env.STATUS_PORT ?? "3001");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("Invalid STATUS_PORT; status server not started");
    return;
  }
  const server = createStatusServer(manager, apiKey);
  server.listen(port, () => console.log(`Status server listening on port ${port}`));
}
