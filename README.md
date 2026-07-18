# Wordle Leaderboard Bot

A self-hosted Discord bot that watches your Wordle channel, automatically parses
everyone's daily Wordle result (`Wordle 1,187 4/6`), tracks each person's
**lowest guess count per day**, tallies points into a running leaderboard, and
**auto-posts a progress update every day**.

## How it works

- Tracks scores from the **daily group-summary message** posted by a pre-made Wordle-tracking bot in your channel (e.g. one message grouping everyone by guess count: `4/6: <@user1> <@user2>`). This works even though it's posted by another bot. If the summary says "yesterday's results," it's correctly logged against yesterday's date, not today's.
- Individual "Wordle 1,187 4/6" posts are **not** tracked — only the group summary is the source of truth.
- Fewer guesses = more points: 1/6 → 6 pts, 2/6 → 5 pts, … 6/6 → 1 pt, failed (X/6) → 0 pts.
- If the summary (or a re-post of it) shows more than one result for the same person/day, only their **best (lowest guess)** result counts.
- All data is stored locally in `data/db.json` — no external database needed.
- Commands (type in the channel):
  - `!leaderboard` — show current standings
  - `!today` — show today's submitted results
  - `!wordlehelp` — quick help message
  - `!posttest` (admin only) — manually fires the exact daily auto-post, right now, no waiting
  - `!testresult <1-6 or X>` — logs a fake result for yourself (e.g. `!testresult 3`), useful for testing scoring/leaderboard without a real puzzle
  - `!backfill [maxMessages]` (admin only) — scans past messages in the channel and builds/updates the leaderboard from history (default scans up to 5000 messages)
  - `!scandebug [howManyToCheck]` (admin only) — diagnostic tool: shows recent messages that mention "Wordle" or have an attachment but didn't match the parser, so you can see why (e.g. someone posting a screenshot instead of text)
- Every day at a time you configure, the bot posts today's results + the updated leaderboard automatically.

## 1. Create the Discord bot

1. Go to https://discord.com/developers/applications → **New Application**.
2. Name it (e.g. "Wordle Bot") → **Create**.
3. Left sidebar → **Bot** → **Add Bot**.
4. Under **Privileged Gateway Intents**, enable **MESSAGE CONTENT INTENT**. (Required — this is how the bot reads Wordle results.)
5. Click **Reset Token** / **Copy** to get your bot token. Keep this secret.
6. Left sidebar → **OAuth2** → **URL Generator**:
   - Scopes: `bot`
   - Bot Permissions: `Send Messages`, `Read Message History`, `View Channels`, `Add Reactions`, `Embed Links`
   - Copy the generated URL, open it in your browser, and invite the bot to your server.

## 2. Get your channel ID

In Discord: **User Settings → Advanced → Developer Mode** (enable it). Then right-click
your Wordle channel → **Copy Channel ID**.

## 3. Configure

1. Rename `.env.example` to `.env`.
2. Fill in:
   ```
   DISCORD_TOKEN=your_bot_token_here
   WORDLE_CHANNEL_ID=your_channel_id_here
   POST_HOUR=21
   POST_MINUTE=0
   TIMEZONE=America/Los_Angeles
   ```
   `POST_HOUR`/`POST_MINUTE`/`TIMEZONE` control when the daily leaderboard auto-posts (24h format).

## 4. Run it locally (to test)

```bash
npm install
npm start
```

You should see `Logged in as YourBot#1234` in the console. Post a Wordle result in your
channel (e.g. `Wordle 1,187 4/6`) and the bot should react with ✅ and confirm it logged it.
Try `!leaderboard` to see the standings.

## 5. Deploy so it runs 24/7

Any of these work well for a small bot like this:

### Railway (easiest)
1. Push this folder to a GitHub repo (or use Railway's CLI to deploy directly).
2. https://railway.app → **New Project** → **Deploy from GitHub repo**.
3. In the Railway project → **Variables**, add the same keys from `.env` (`DISCORD_TOKEN`, `WORDLE_CHANNEL_ID`, `POST_HOUR`, `POST_MINUTE`, `TIMEZONE`).
4. Railway auto-detects Node.js and runs `npm start`. Done — it'll stay running.
5. Note: Railway's filesystem is ephemeral on redeploys with the free tier — `data/db.json`
   persists between restarts but not across redeploys unless you attach a **Volume**
   (Railway → your service → **Volumes** → mount at `/app/data`). Recommended so your
   leaderboard history isn't wiped when you push updates.

### Replit
1. Create a new Node.js Repl, upload these files.
2. Add your `.env` values via Replit's **Secrets** tab instead of a `.env` file.
3. Use Replit's "Always On" (or UptimeRobot pinging a tiny web endpoint) to keep it alive on free tiers.

### Your own VPS / Raspberry Pi
```bash
npm install
npm install -g pm2
pm2 start index.js --name wordle-bot
pm2 save
pm2 startup   # follow the printed instructions to survive reboots
```

## Notes / things you can tweak

- **Restrict parsing to one channel**: already done via `WORDLE_CHANNEL_ID`. Leave it blank to parse in any channel the bot can see.
- **Change scoring**: edit `pointsForGuesses()` in `wordleParser.js`.
- **Multiple Wordle variants** (e.g. spelling in other languages) will need small regex tweaks in `wordleParser.js` — happy to help adjust if you use a variant like Wordle en français or Quordle.
- **Reset the leaderboard** (e.g. for a new month/season): stop the bot, delete `data/db.json`, restart.
