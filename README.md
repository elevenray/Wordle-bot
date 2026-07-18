# Wordle Leaderboard Bot

A self-hosted Discord bot that watches your Wordle channel, automatically parses everyone’s daily Wordle result (Wordle 1,187 4/6), tracks each person’s lowest guess count per day, tallies points into a running leaderboard, and auto-posts a progress update every day.

How it works

	•	Fewer guesses = more points: 1/6 → 6 pts, 2/6 → 5 pts, … 6/6 → 1 pt, failed (X/6) → 0 pts.
	•	If someone posts more than once in a day, only their best (lowest guess) result counts.
	•	Data stored locally in data/db.json — no external database needed.
	•	Commands: !leaderboard, !today, !wordlehelp.
	Every day at a configured time, the bot posts today’s results + updated leaderboard automatically.

  

	1.	discord.com/developers/applications → New Application → name it → Create.
	2.	Bot tab → Add Bot → enable MESSAGE CONTENT INTENT.
	3.	Copy the bot token (keep secret).
	4.	OAuth2 → URL Generator: Scopes bot; Permissions: Send Messages, Read Message History, View Channels, Add Reactions, Embed Links. Open the generated URL, invite to your server.

2. Get your channel ID

User Settings → Advanced → Developer Mode (on). Right-click channel → Copy Channel ID.

3. Configure

Rename .env.example → .env, fill in:
DISCORD_TOKEN=your_bot_token_here
WORDLE_CHANNEL_ID=your_channel_id_here
POST_HOUR=21
POST_MINUTE=0
TIMEZONE=America/Los_Angeles

4. Run locally (to test)

npm install
npm start

Look for Logged in as YourBot#1234. Post a Wordle result to test; try !leaderboard.

5. Deploy 24/7

Railway (easiest)

	1.	Push folder to GitHub.
	2.	railway.app → New Project → Deploy from GitHub repo.
	3.	Variables tab → add the same .env keys.
	4.	Runs npm start automatically.
	5.	Attach a Volume at /app/data so db.json survives redeploys.

Replit: new Node.js Repl, upload files, use Secrets tab instead of .env, enable “Always On”.

Own VPS/Pi:
npm install
npm install -g pm2
pm2 start index.js --name wordle-bot
pm2 save && pm2 startup


Notes

	•	Leave WORDLE_CHANNEL_ID blank to parse in any channel.
	•	Change scoring in pointsForGuesses() in wordleParser.js.
	•	Reset leaderboard: stop bot, delete data/db.json, restart.



