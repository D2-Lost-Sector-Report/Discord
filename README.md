# D2LS-Discord

A Discord bot for the D2 Lost Sector Report project.

## Requirements

- Node.js 24
- npm (included with Node.js)

## Setup

Install the project dependencies:

```powershell
npm install
```

Create a `.env` file by copying `.env.example`, then fill in your Discord
application and channel IDs:

```powershell
Copy-Item .env.example .env
```

| Variable | Required | Description |
| --- | --- | --- |
| `TOKEN` | Yes | Discord bot token |
| `CLIENT_ID` | Yes | Discord application ID |
| `GUILD_ID` | Yes | Discord server ID used for guild command registration |
| `LOGGING_CHANNEL_ID` | Yes | Channel ID used for bot logging |
| `ANNOUNCEMENT_CHANNEL_ID` | No | Channel ID for announcements |
| `STATUS_PORT` | No | Port for the shard status HTTP server (default `3001`) |
| `STATUS_API_KEY` | For status API | UUID required in the `X-API-Key` request header |

Keep the bot token and status API key private and do not commit `.env`. Generate
a random UUID for `STATUS_API_KEY` with:

```powershell
node -e "console.log(require('node:crypto').randomUUID())"
```

## Build and run

Compile the TypeScript source into `dist/`:

```powershell
npm run build
```

Start the compiled bot (requires a configured `.env`):

```powershell
npm start
```

For development, run the bot with automatic reloads:

```powershell
npm run dev
```

## Shard status API

The manager process serves a read-only `GET /status` on `STATUS_PORT`. Set
`STATUS_API_KEY` to a UUID and pass it in the `X-API-Key` header. Missing or
incorrect keys receive HTTP 401; if the configured key is missing or invalid,
the status server does not start. For a local request:

```powershell
$key = Read-Host "Status API key"
Invoke-RestMethod http://localhost:3001/status -Headers @{ "X-API-Key" = $key } | ConvertTo-Json -Depth 5
```

Configure the public reverse proxy to forward **only** `/status` and the
`X-API-Key` header to this server; it does not serve `/count`, so the existing
`/count` routing must remain unchanged. Do not cache the authenticated response
at the proxy. The server allows browser requests from
`https://d2lostsector.report` and `http://localhost:3000`, but a key embedded
in browser code is public. Use a server-side website proxy to keep it private.

The snapshot is cached internally for 30 seconds. HTTP responses use
`Cache-Control: no-store` so shared caches cannot bypass authentication. The response has this shape (`version` is the bot's `package.json` version):

```json
{
  "version": "3.1.1",
  "updatedAt": "2026-12-31T00:00:00.000Z",
  "totalShards": 2,
  "totalGuilds": 1030,
  "shards": [
    {
      "id": 0,
      "status": "ready",
      "ping": 42,
      "guilds": 1030,
      "uptime": 86400000,
      "lastHeartbeat": "2026-12-30T23:59:59.000Z"
    },
    {
      "id": 1,
      "status": "offline",
      "ping": -1,
      "guilds": 0,
      "uptime": null,
      "lastHeartbeat": null
    }
  ]
}
```

`status` is `ready`, `connecting`, `reconnecting`, `resuming`, `idle`,
`disconnected`, or `offline`. Ping and uptime are in milliseconds; ping is
`-1` when unknown and uptime is `null` unless the shard is ready. Uptime
restarts when the shard becomes ready or resumes. `lastHeartbeat` is the last
acknowledged heartbeat's send time, or `null` if unknown. Unreachable shards
are marked offline after approximately five seconds, retaining their last
observed guild count (or zero). `totalGuilds` includes those retained counts.
The endpoint returns HTTP 503 until Discord provides the automatic shard count.

## Discord slash commands

| Command | Description |
| --- | --- |
| `/current` | Show today's Solo Ops and World Lost Sectors. |
| `/alert` | Set up daily Solo Ops and World Lost Sector updates in the current text channel. The current details are posted immediately, followed by daily updates around 17:00 UTC. |

To use `/alert`, the bot needs `View Channel`, `Send Messages`, and
`Manage Webhooks` permissions in the channel. To remove an alert, go to
**Server Settings > Integrations > Channels Followed**.