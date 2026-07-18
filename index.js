// index.js
require('dotenv').config();
const { Client, GatewayIntentBits, EmbedBuilder, Partials } = require('discord.js');
const cron = require('node-cron');
const { parseWordleResult, pointsForGuesses } = require('./wordleParser');
const { recordResult, getLeaderboard, getTodayResults } = require('./db');

const TOKEN = process.env.DISCORD_TOKEN;
const WORDLE_CHANNEL_ID = process.env.WORDLE_CHANNEL_ID;
const POST_HOUR = parseInt(process.env.POST_HOUR || '21', 10);
const POST_MINUTE = parseInt(process.env.POST_MINUTE || '0', 10);
const TIMEZONE = process.env.TIMEZONE || 'America/Los_Angeles';

if (!TOKEN) {
  console.error('Missing DISCORD_TOKEN in .env. See .env.example.');
  process.exit(1);
}
if (!WORDLE_CHANNEL_ID) {
  console.warn('WORDLE_CHANNEL_ID not set — the bot will parse results in ANY channel it can see, and the daily auto-post will be skipped until you set it.');
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Channel],
});

// Returns a YYYY-MM-DD date key for a given Date, in the configured timezone
function dateKeyForDate(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date); // en-CA gives YYYY-MM-DD
}

// Returns today's date key in the configured timezone, e.g. "2026-07-18"
function todayKey() {
  return dateKeyForDate(new Date());
}

function buildLeaderboardEmbed() {
  const board = getLeaderboard();
  const embed = new EmbedBuilder()
    .setTitle('🟩 Wordle Leaderboard')
    .setColor(0x6aaa64)
    .setTimestamp(new Date());

  if (board.length === 0) {
    embed.setDescription('No results tracked yet. Post your Wordle result in this channel to get started!');
    return embed;
  }

  const medals = ['🥇', '🥈', '🥉'];
  const lines = board.slice(0, 20).map((u, i) => {
    const rank = medals[i] || `#${i + 1}`;
    const avg = u.avgGuesses !== null ? u.avgGuesses.toFixed(2) : '—';
    return `${rank} **${u.username}** — ${u.totalPoints} pts (${u.gamesPlayed} games, avg ${avg} guesses, ${u.fails} fails)`;
  });

  embed.setDescription(lines.join('\n'));
  return embed;
}

function buildTodayEmbed(dateKey) {
  const results = getTodayResults(dateKey);
  const embed = new EmbedBuilder()
    .setTitle(`📅 Today's Wordle Results — ${dateKey}`)
    .setColor(0xc9b458)
    .setTimestamp(new Date());

  if (results.length === 0) {
    embed.setDescription('No one has posted a result yet today.');
    return embed;
  }

  const lines = results.map((r) => {
    const score = r.failed ? 'X/6' : `${r.guesses}/6`;
    return `**${r.username}** — ${score} (Wordle ${r.puzzle}) → ${r.points} pts`;
  });

  embed.setDescription(lines.join('\n'));
  return embed;
}

// The exact logic the daily cron job runs — pulled out into its own function
// so it can also be triggered manually via !posttest, without waiting for the schedule.
async function postDailyUpdate(targetChannel) {
  const channel = targetChannel || (WORDLE_CHANNEL_ID ? await client.channels.fetch(WORDLE_CHANNEL_ID) : null);
  if (!channel) throw new Error('No channel available to post to (set WORDLE_CHANNEL_ID or run this command in the target channel).');
  const dateKey = todayKey();
  await channel.send({ embeds: [buildTodayEmbed(dateKey), buildLeaderboardEmbed()] });
  console.log(`Posted daily leaderboard update for ${dateKey}`);
  return dateKey;
}

// True if the member has permission to use admin/testing commands.
function isAdmin(message) {
  return message.member?.permissions?.has('Administrator') || message.member?.permissions?.has('ManageGuild');
}

// Pages backwards through a channel's message history, parses every past
// Wordle result it finds, and records it against the ACTUAL date the message
// was posted (not "today"). Safe to re-run — recordResult() only keeps each
// person's best (lowest guess) result per day, so duplicates are a no-op.
async function backfillChannel(channel, { maxMessages = 5000, progressCallback } = {}) {
  let before = undefined;
  let scanned = 0;
  let logged = 0;
  let oldestSeen = null;

  while (scanned < maxMessages) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (batch.size === 0) break;

    for (const message of batch.values()) {
      scanned += 1;
      if (message.author.bot) continue;

      const parsed = parseWordleResult(message.content);
      if (!parsed) continue;

      const points = pointsForGuesses(parsed.guesses, parsed.failed);
      const dateKey = dateKeyForDate(message.createdAt);
      const username = message.member?.displayName || message.author.username;

      const result = recordResult({
        userId: message.author.id,
        username,
        dateKey,
        puzzle: parsed.puzzleNumber,
        guesses: parsed.guesses,
        failed: parsed.failed,
        points,
      });

      if (result.isNewBest) logged += 1;
    }

    before = batch.last().id;
    oldestSeen = batch.last().createdAt;
    if (progressCallback) progressCallback({ scanned, logged, oldestSeen });
    if (batch.size < 100) break; // reached the start of the channel
  }

  return { scanned, logged, oldestSeen };
}

client.once('ready', () => {
  console.log(`Logged in as ${client.user.tag}`);

  if (WORDLE_CHANNEL_ID) {
    // Schedule daily auto-post
    const cronExpr = `${POST_MINUTE} ${POST_HOUR} * * *`;
    cron.schedule(
      cronExpr,
      async () => {
        try {
          await postDailyUpdate();
        } catch (err) {
          console.error('Failed to post daily leaderboard:', err);
        }
      },
      { timezone: TIMEZONE }
    );
    console.log(`Daily leaderboard scheduled for ${POST_HOUR}:${String(POST_MINUTE).padStart(2, '0')} (${TIMEZONE})`);
  }
});

client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  if (WORDLE_CHANNEL_ID && message.channelId !== WORDLE_CHANNEL_ID) {
    // Still allow commands to work in other channels, but skip parsing.
  } else {
    const parsed = parseWordleResult(message.content);
    if (parsed) {
      const points = pointsForGuesses(parsed.guesses, parsed.failed);
      const dateKey = todayKey();
      const username = message.member?.displayName || message.author.username;

      const result = recordResult({
        userId: message.author.id,
        username,
        dateKey,
        puzzle: parsed.puzzleNumber,
        guesses: parsed.guesses,
        failed: parsed.failed,
        points,
      });

      if (result.isNewBest) {
        const scoreText = parsed.failed ? 'X/6' : `${parsed.guesses}/6`;
        await message.react('✅').catch(() => {});
        if (result.pointsDelta !== 0 || result.updated) {
          await message.channel.send(
            `📝 Logged **${username}**'s result for Wordle ${parsed.puzzleNumber}: **${scoreText}** (${points} pts) — that's their best of the day.`
          );
        }
      }
      return; // don't also process as a command
    }
  }

  // Commands
  const content = message.content.trim().toLowerCase();
  if (content === '!leaderboard' || content === '!wordleboard') {
    await message.channel.send({ embeds: [buildLeaderboardEmbed()] });
  } else if (content === '!today' || content === '!wordletoday') {
    await message.channel.send({ embeds: [buildTodayEmbed(todayKey())] });
  } else if (content === '!wordlehelp') {
    await message.channel.send(
      [
        '**Wordle Leaderboard Bot**',
        'Just post your Wordle share result (e.g. `Wordle 1,187 4/6`) in this channel and I\'ll track it automatically.',
        '`!leaderboard` — show the current standings',
        '`!today` — show today\'s submitted results',
        '`!backfill [max]` — (admin) scan past channel messages and build the leaderboard from history',
      ].join('\n')
    );
  } else if (content === '!posttest' || content === '!postnow') {
    // Manually fires the exact same post the daily cron job sends —
    // lets you test without waiting for POST_HOUR/POST_MINUTE to hit.
    if (!isAdmin(message)) {
      await message.reply('Only server admins can trigger a manual post.');
      return;
    }
    try {
      const dateKey = await postDailyUpdate(message.channel);
      await message.reply(`✅ Manually posted the daily update for ${dateKey}.`);
    } catch (err) {
      console.error(err);
      await message.reply(`❌ Failed to post: ${err.message}`);
    }
  } else if (content.startsWith('!testresult')) {
    // Injects a fake Wordle result for the CALLER, useful for testing parsing/scoring
    // without waiting for a real puzzle. Usage: !testresult 4  (or !testresult x for a fail)
    const parts = message.content.trim().split(/\s+/);
    const arg = (parts[1] || '').toUpperCase();
    const valid = ['1', '2', '3', '4', '5', '6', 'X'];
    if (!valid.includes(arg)) {
      await message.reply('Usage: `!testresult 4` (1-6, or X for a fail)');
      return;
    }
    const failed = arg === 'X';
    const guesses = failed ? null : parseInt(arg, 10);
    const points = pointsForGuesses(guesses, failed);
    const dateKey = todayKey();
    const username = message.member?.displayName || message.author.username;
    const result = recordResult({
      userId: message.author.id,
      username,
      dateKey,
      puzzle: 'TEST',
      guesses,
      failed,
      points,
    });
    await message.reply(
      `🧪 Test result logged: ${failed ? 'X/6' : `${guesses}/6`} (${points} pts). New best today: ${result.isNewBest}`
    );
  } else if (content.startsWith('!backfill')) {
    // Scans this channel's past messages for Wordle results and builds the
    // leaderboard from history. Usage: !backfill [maxMessages]  (default 5000)
    if (!isAdmin(message)) {
      await message.reply('Only server admins can run a backfill scan.');
      return;
    }
    const parts = message.content.trim().split(/\s+/);
    const maxMessages = parts[1] ? parseInt(parts[1], 10) : 5000;

    const statusMsg = await message.reply(`🔎 Scanning channel history (up to ${maxMessages} messages)... this may take a moment.`);

    try {
      const { scanned, logged, oldestSeen } = await backfillChannel(message.channel, { maxMessages });
      const oldestText = oldestSeen ? ` back to ${dateKeyForDate(oldestSeen)}` : '';
      await statusMsg.edit(
        `✅ Scanned ${scanned} messages${oldestText}, logged ${logged} new/updated Wordle results. Here's the leaderboard:`
      );
      await message.channel.send({ embeds: [buildLeaderboardEmbed()] });
    } catch (err) {
      console.error('Backfill failed:', err);
      await statusMsg.edit(`❌ Backfill failed: ${err.message}`);
    }
  }
});

client.login(TOKEN);
