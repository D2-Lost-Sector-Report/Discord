import process from "node:process";
import { runInNewContext } from "node:vm";

const id = Number(process.env.SHARDS);
const client = {
  shard: { ids: [id] },
  guilds: { cache: { size: id + 5 } },
  ws: { shards: new Map([[id, { status: 0, ping: 42, lastPingTimestamp: -1 }]]) },
};

process.on("message", (message) => {
  if (!message?._eval || id === 2) return;
  try {
    process.send({ _eval: message._eval, _result: runInNewContext(message._eval, client) });
  } catch (error) {
    process.send({ _eval: message._eval, _error: { message: error.message } });
  }
});
process.send({ _ready: true });
