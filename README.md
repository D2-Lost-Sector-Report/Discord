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

Keep the bot token private and do not commit `.env`.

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

## Discord slash commands

| Command | Description |
| --- | --- |
| `/current` | Show today's Solo Ops and World Lost Sectors. |
| `/alert` | Set up daily Solo Ops and World Lost Sector updates in the current text channel. The current details are posted immediately, followed by daily updates around 17:00 UTC. |

To use `/alert`, the bot needs `View Channel`, `Send Messages`, and
`Manage Webhooks` permissions in the channel. To remove an alert, go to
**Server Settings > Integrations > Channels Followed**.