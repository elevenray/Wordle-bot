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

// Returns today's date key in the configured timezone, e.g. "2026-07-18"
function todayKey() {
  const now = new Date();
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now); // en-CA gives YYYY-MM-DD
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

client.once('ready', () => {
  console.log(`Logged in as ${client.user.tag}`);

  if (WORDLE_CHANNEL_ID) {
    // Schedule daily auto-post
    const cronExpr = `${POST_MINUTE} ${POST_HOUR} * * *`;
    cron.schedule(
      cronExpr,
      async () => {
        try {
          const channel = await client.channels.fetch(WORDLE_CHANNEL_ID);
          if (!channel) return;
          const dateKey = todayKey();
          await channel.send({ embeds: [buildTodayEmbed(dateKey), buildLeaderboardEmbed()] });
          console.log(`Posted daily leaderboard update for ${dateKey}`);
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
      ].join('\n')
    );
  }
});

client.login(TOKEN);
