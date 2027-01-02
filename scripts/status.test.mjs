import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { ShardingManager, Status } from "discord.js";
import { createStatusServer, createStatusService, mapStatus, startStatusServer } from "../src/status.ts";

const API_KEY = "12345678-1234-4234-8234-123456789abc";

class FakeManager extends EventEmitter {
  constructor(totalShards) {
    super();
    this.totalShards = totalShards;
    this.shards = new Map();
    this.calls = 0;
  }

  addShard(id, guilds = 0) {
    const shard = new EventEmitter();
    shard.id = id;
    shard.process = {};
    shard.worker = null;
    shard.client = {
      shard: { ids: [id] },
      guilds: { cache: { size: guilds } },
      ws: {
        shards: new Map([
          [id, { status: Status.Ready, ping: 42, lastPingTimestamp: 1_700_000_000_000 }],
        ]),
      },
    };
    this.shards.set(id, shard);
    this.emit("shardCreate", shard);
    shard.emit("ready");
    return shard;
  }

  broadcastEval(fn, { shard: id }) {
    this.calls++;
    const shard = this.shards.get(id);
    if (shard.failure === "timeout") return new Promise(() => {});
    if (shard.failure === "error") return Promise.reject(new Error("IPC error"));
    return Promise.resolve(runInNewContext(`(${fn.toString()})(this)`, shard.client));
  }
}

test("maps all discord.js gateway states", () => {
  for (const [status, expected] of [
    [Status.Ready, "ready"],
    [Status.Connecting, "connecting"],
    [Status.Identifying, "connecting"],
    [Status.Nearly, "connecting"],
    [Status.WaitingForGuilds, "connecting"],
    [Status.Reconnecting, "reconnecting"],
    [Status.Resuming, "resuming"],
    [Status.Idle, "idle"],
    [Status.Disconnected, "disconnected"],
    [999, "offline"],
  ]) {
    assert.equal(mapStatus(status), expected);
  }
});

test("caches snapshots and retains guild counts for dead, failed, and timed-out shards", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_700_000_001_000 });
  t.mock.method(console, "error", () => {});
  const manager = new FakeManager(4);
  const service = createStatusService(manager, 10);
  const live = manager.addShard(0, 10);
  const dead = manager.addShard(1, 20);
  const failed = manager.addShard(2, 30);
  const slow = manager.addShard(3, 40);

  const [first, concurrent] = await Promise.all([service.getSnapshot(), service.getSnapshot()]);
  assert.equal(first, concurrent);
  assert.equal(manager.calls, 4);
  assert.equal(first.totalGuilds, 100);
  assert.equal(first.shards[0].uptime, 0);

  dead.process = null;
  dead.emit("death");
  failed.failure = "error";
  slow.failure = "timeout";
  live.client.guilds.cache.size = 11;
  assert.equal(await service.getSnapshot(), first);
  t.mock.timers.tick(30_000);
  const second = await service.getSnapshot();
  assert.equal(second.totalShards, 4);
  assert.equal(second.totalGuilds, 101);
  assert.deepEqual(second.shards.map((shard) => shard.status), [
    "ready", "offline", "offline", "offline",
  ]);
  assert.deepEqual(second.shards.slice(1).map((shard) => shard.guilds), [20, 30, 40]);
  for (const shard of second.shards.slice(1)) {
    assert.equal(shard.ping, -1);
    assert.equal(shard.uptime, null);
    assert.equal(shard.lastHeartbeat, null);
  }
  assert.equal(second.shards[0].uptime, 30_000);
  assert.equal(second.shards[0].lastHeartbeat, "2023-11-14T22:13:20.000Z");
  assert.equal(manager.calls, 7);

  live.emit("reconnecting");
  live.client.ws.shards.get(0).status = Status.Resuming;
  t.mock.timers.tick(30_000);
  assert.equal((await service.getSnapshot()).shards[0].uptime, null);
  live.client.ws.shards.get(0).status = Status.Ready;
  live.emit("resume");
  t.mock.timers.tick(30_000);
  assert.equal((await service.getSnapshot()).shards[0].uptime, 30_000);
});

test("requires a UUID API key and supports authorized CORS requests", async (t) => {
  t.mock.method(console, "error", () => {});
  const manager = new FakeManager("auto");
  const server = createStatusServer(manager, API_KEY);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  const initializing = await fetch(`${base}/status`, { headers: { "X-API-Key": API_KEY } });
  assert.equal(initializing.status, 503);
  assert.equal(initializing.headers.get("cache-control"), "no-store");

  manager.totalShards = 2;
  manager.addShard(0, 3);
  for (const key of [undefined, "not-a-uuid", "12345678-1234-4234-8234-123456789abd"]) {
    const headers = key ? { "X-API-Key": key } : {};
    const unauthorized = await fetch(`${base}/status`, { headers });
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get("cache-control"), "no-store");
    assert.equal(await unauthorized.text(), "");
  }
  assert.equal(manager.calls, 0);

  const preflight = await fetch(`${base}/status`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://d2lostsector.report",
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "x-api-key",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "https://d2lostsector.report");
  assert.equal(preflight.headers.get("access-control-allow-methods"), "GET");
  assert.equal(preflight.headers.get("access-control-allow-headers"), "X-API-Key");
  assert.equal((await fetch(`${base}/status`, {
    method: "OPTIONS",
    headers: { Origin: "https://example.com" },
  })).status, 403);

  const response = await fetch(`${base}/status`, {
    headers: { Origin: "https://d2lostsector.report", "X-API-Key": API_KEY.toUpperCase() },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://d2lostsector.report");
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.deepEqual(Object.keys(body), ["version", "updatedAt", "totalShards", "totalGuilds", "shards"]);
  assert.equal(body.version, JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  assert.equal(new Date(body.updatedAt).toISOString(), body.updatedAt);
  assert.equal(body.totalShards, 2);
  assert.equal(body.totalGuilds, 3);
  assert.equal(body.shards.length, 2);
  assert.deepEqual(Object.keys(body.shards[0]), [
    "id", "status", "ping", "guilds", "uptime", "lastHeartbeat",
  ]);
  assert.deepEqual(body.shards[1], {
    id: 1, status: "offline", ping: -1, guilds: 0, uptime: null, lastHeartbeat: null,
  });
  const local = await fetch(`${base}/status`, {
    headers: { Origin: "http://localhost:3000", "X-API-Key": API_KEY },
  });
  assert.equal(local.headers.get("access-control-allow-origin"), "http://localhost:3000");
  const untrusted = await fetch(`${base}/status`, {
    headers: { Origin: "https://example.com", "X-API-Key": API_KEY },
  });
  assert.equal(untrusted.headers.get("access-control-allow-origin"), null);
  assert.equal((await fetch(`${base}/status`)).status, 401);
  assert.equal(manager.calls, 1);
  assert.equal((await fetch(`${base}/count`)).status, 404);
});

test("does not start the status server without a valid configured UUID", (t) => {
  const original = process.env.STATUS_API_KEY;
  t.after(() => {
    if (original === undefined) delete process.env.STATUS_API_KEY;
    else process.env.STATUS_API_KEY = original;
  });
  const log = t.mock.method(console, "error", () => {});
  const manager = new FakeManager(1);
  for (const key of [undefined, "invalid", "12345678-1234-1234-1234-123456789abc"]) {
    if (key === undefined) delete process.env.STATUS_API_KEY;
    else process.env.STATUS_API_KEY = key;
    startStatusServer(manager);
  }
  assert.equal(log.mock.callCount(), 3);
  assert.throws(() => createStatusServer(manager, "invalid"), /STATUS_API_KEY must be a UUID/);
});

test("collects over real shard IPC and survives an unresponsive and a killed process", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_700_000_001_000 });
  t.mock.method(console, "error", () => {});
  const env = ["SHARDING_MANAGER", "SHARDING_MANAGER_MODE", "DISCORD_TOKEN"];
  const originalEnv = env.map((key) => process.env[key]);
  const manager = new ShardingManager(fileURLToPath(new URL("./status-fixture.mjs", import.meta.url)), {
    totalShards: 3,
    token: "test",
    execArgv: [],
    respawn: false,
  });
  t.after(() => {
    for (const [index, key] of env.entries()) {
      if (originalEnv[index] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[index];
    }
  });
  const server = createStatusServer(manager, API_KEY);
  const children = [];
  t.after(async () => {
    for (const shard of manager.shards.values()) {
      if (shard.process) shard.kill();
    }
    await Promise.all(children.map(({ exited }) => exited));
    if (server.listening) {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
  for (let id = 0; id < 3; id++) {
    const shard = manager.createShard(id);
    const ready = once(shard, "ready");
    const child = await shard.spawn(-1);
    children.push({ exited: once(child, "exit") });
    await ready;
  }
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/status`;

  const first = await (await fetch(url, { headers: { "X-API-Key": API_KEY } })).json();
  assert.equal(first.totalShards, 3);
  assert.deepEqual(first.shards.map((shard) => shard.status), ["ready", "ready", "offline"]);
  assert.equal(first.totalGuilds, 11);

  manager.shards.get(0).kill();
  t.mock.timers.tick(30_000);
  const second = await (await fetch(url, { headers: { "X-API-Key": API_KEY } })).json();
  assert.deepEqual(second.shards.map((shard) => shard.status), ["offline", "ready", "offline"]);
  assert.equal(second.shards[0].guilds, 5);
  assert.equal(second.totalGuilds, 11);
});
