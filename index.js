// index.js
require('dotenv').config();
const { Client, GatewayIntentBits, EmbedBuilder, Partials } = require('discord.js');
const cron = require('node-cron');
const { parseWordleResult, pointsForGuesses } = require('./wordleParser');
const { parseGroupResults } = require('./groupResultsParser');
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

function subtractDays(date, days) {
  return new Date(date.getTime() - days * 24 * 60 * 60 * 1000);
}

// Resolves a group-results entry's mention IDs / plain names into real (or
// best-effort synthetic) users, so each can be recorded individually.
// Real mentions (<@id>) are trivial. Plain "@Name" text (no ID) is resolved
// via a guild member search; if that fails, falls back to a synthetic ID
// derived from the name so the person still shows up on the leaderboard.
async function resolveGroupEntryUsers(guild, entry) {
  const resolved = [];

  for (const id of entry.mentionIds) {
    let username = id;
    try {
      const member = await guild.members.fetch(id);
      username = member.displayName;
    } catch {
      // Member may have left the server; fall back to raw ID as the name.
    }
    resolved.push({ userId: id, username });
  }

  for (const name of entry.plainNames) {
    let found = null;
    if (guild) {
      try {
        const matches = await guild.members.fetch({ query: name, limit: 1 });
        found = matches.first() || null;
      } catch {
        // search failed (e.g. missing permission) — fall through to synthetic ID
      }
    }
    if (found) {
      resolved.push({ userId: found.id, username: found.displayName });
    } else {
      // Synthetic, stable ID so repeated appearances of this name merge together.
      resolved.push({ userId: `name:${name.toLowerCase()}`, username: name, unresolved: true });
    }
  }

  return resolved;
}

// Records every user in a parsed group-results message. Returns a summary
// for logging/replying with (counts + any names that couldn't be resolved
// to a real Discord member).
async function processGroupResults(message, groupResult) {
  const messageDate = message.createdAt;
  const dateKey = groupResult.isYesterday
    ? dateKeyForDate(subtractDays(messageDate, 1))
    : dateKeyForDate(messageDate);

  let logged = 0;
  let usersRecorded = 0;
  const unresolvedNames = [];

  for (const entry of groupResult.entries) {
    const points = pointsForGuesses(entry.guesses, entry.failed);
    const users = await resolveGroupEntryUsers(message.guild, entry);

    for (const u of users) {
      usersRecorded += 1;
      if (u.unresolved) unresolvedNames.push(u.username);

      const result = recordResult({
        userId: u.userId,
        username: u.username,
        dateKey,
        puzzle: 'group-summary',
        guesses: entry.guesses,
        failed: entry.failed,
        points,
      });
      if (result.isNewBest) logged += 1;
    }
  }

  return { dateKey, usersRecorded, logged, unresolvedNames };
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
  const matchedAuthors = new Set();
  const seenAuthors = new Set();
  const allUnresolvedNames = new Set();

  while (scanned < maxMessages) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (batch.size === 0) break;

    for (const message of batch.values()) {
      scanned += 1;

      // Check group-summary format first — this works even if posted by a bot
      // (pre-made Wordle-tracking bots post these), unlike individual shares.
      const groupResult = parseGroupResults(message.content);
      if (groupResult) {
        const summary = await processGroupResults(message, groupResult);
        logged += summary.logged;
        summary.unresolvedNames.forEach((n) => allUnresolvedNames.add(n));
        matchedAuthors.add(`${message.author.username} (group summary)`);
        continue;
      }

      if (message.author.bot) continue;
      seenAuthors.add(message.author.username);

      const parsed = parseWordleResult(message.content);
      if (!parsed) continue;

      matchedAuthors.add(message.author.username);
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

  return { scanned, logged, oldestSeen, matchedAuthors: [...matchedAuthors], seenAuthors: [...seenAuthors], unresolvedNames: [...allUnresolvedNames] };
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
  const inTrackedChannel = !WORDLE_CHANNEL_ID || message.channelId === WORDLE_CHANNEL_ID;

  // Group-summary messages (from pre-made Wordle-tracking bots) are checked
  // first since they're valid even when posted by another bot.
  if (inTrackedChannel) {
    const groupResult = parseGroupResults(message.content);
    if (groupResult) {
      try {
        const summary = await processGroupResults(message, groupResult);
        if (summary.logged > 0) {
          const lines = [`📊 Logged ${summary.logged} result(s) from the group summary for **${summary.dateKey}**.`];
          if (summary.unresolvedNames.length) {
            lines.push(`⚠️ Couldn't match to a server member: ${summary.unresolvedNames.join(', ')}`);
          }
          await message.channel.send(lines.join('\n'));
        }
      } catch (err) {
        console.error('Failed to process group results message:', err);
      }
      return;
    }
  }

  if (message.author.bot) return;
  if (!inTrackedChannel) {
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
      const { scanned, logged, oldestSeen, matchedAuthors, seenAuthors, unresolvedNames } = await backfillChannel(message.channel, { maxMessages });
      const oldestText = oldestSeen ? ` back to ${dateKeyForDate(oldestSeen)}` : '';
      const authorSummary = `Saw messages from ${seenAuthors.length} user(s), matched Wordle results involving: ${matchedAuthors.join(', ') || 'none'}.`;
      const unresolvedText = unresolvedNames.length
        ? `\n⚠️ Couldn't match these names to a server member (tracked under their plain name instead): ${unresolvedNames.join(', ')}`
        : '';
      await statusMsg.edit(
        `✅ Scanned ${scanned} messages${oldestText}, logged ${logged} new/updated Wordle results.\n${authorSummary}${unresolvedText}\nHere's the leaderboard:`
      );
      await message.channel.send({ embeds: [buildLeaderboardEmbed()] });
    } catch (err) {
      console.error('Backfill failed:', err);
      await statusMsg.edit(`❌ Backfill failed: ${err.message}`);
    }
  } else if (content.startsWith('!scandebug')) {
    // Diagnostic tool: shows a sample of recent messages that mention "wordle"
    // but did NOT match the parser, so you can see why (screenshot instead of
    // text, unusual formatting, etc). Usage: !scandebug [howManyToCheck]
    if (!isAdmin(message)) {
      await message.reply('Only server admins can run this.');
      return;
    }
    const parts = message.content.trim().split(/\s+/);
    const checkCount = parts[1] ? parseInt(parts[1], 10) : 200;

    try {
      const batch = await message.channel.messages.fetch({ limit: Math.min(checkCount, 100) });
      const nearMisses = [];
      let textMatches = 0;
      let imageOnly = 0;

      for (const m of batch.values()) {
        if (m.author.bot) continue;
        const parsed = parseWordleResult(m.content);
        if (parsed) {
          textMatches += 1;
          continue;
        }
        const mentionsWordle = /wordle/i.test(m.content);
        const hasImage = m.attachments.size > 0 || m.embeds.length > 0;
        if (mentionsWordle || hasImage) {
          nearMisses.push({
            author: m.author.username,
            preview: m.content ? m.content.slice(0, 80) : '(no text)',
            hasImage,
          });
        }
        if (!m.content && hasImage) imageOnly += 1;
      }

      const lines = [
        `Checked last ${batch.size} messages: ${textMatches} matched the parser, ${nearMisses.length} near-misses found, ${imageOnly} were image/attachment-only with no text.`,
      ];
      if (nearMisses.length > 0) {
        lines.push('', '**Near-misses (didn\'t match, but mention Wordle or have an attachment):**');
        for (const nm of nearMisses.slice(0, 10)) {
          lines.push(`• **${nm.author}**${nm.hasImage ? ' [has image/attachment]' : ''}: "${nm.preview}"`);
        }
      }
      await message.reply(lines.join('\n').slice(0, 1900));
    } catch (err) {
      console.error('Scandebug failed:', err);
      await message.reply(`❌ Debug scan failed: ${err.message}`);
    }
  }
});

client.login(TOKEN);
