// db.js
// Simple JSON-file storage. No external database required.
// Data shape:
// {
//   "users": {
//     "<discordUserId>": {
//       "username": "displayName",
//       "totalPoints": 0,
//       "gamesPlayed": 0,
//       "wins": 0,
//       "fails": 0,
//       "daily": {
//         "YYYY-MM-DD": { "puzzle": "1187", "guesses": 4, "failed": false, "points": 3 }
//       }
//     }
//   }
// }

const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(__dirname, 'data', 'db.json');

function ensureDb() {
  const dir = path.dirname(DB_PATH);

  if (fs.existsSync(dir)) {
    const stat = fs.statSync(dir);
    if (!stat.isDirectory()) {
      // Something (often a stray file from a GitHub web-upload that dropped an
      // empty folder) is occupying this path as a plain file. Remove it and
      // recreate as a real directory so storage can work.
      console.warn(`Expected '${dir}' to be a directory but found a file — replacing it with a directory.`);
      fs.unlinkSync(dir);
      fs.mkdirSync(dir, { recursive: true });
    }
  } else {
    fs.mkdirSync(dir, { recursive: true });
  }

  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, JSON.stringify({ users: {} }, null, 2));
  } else {
    const dbStat = fs.statSync(DB_PATH);
    if (!dbStat.isFile()) {
      console.warn(`Expected '${DB_PATH}' to be a file but found a directory — replacing it.`);
      fs.rmSync(DB_PATH, { recursive: true, force: true });
      fs.writeFileSync(DB_PATH, JSON.stringify({ users: {} }, null, 2));
    }
  }
}

function readDb() {
  ensureDb();
  const raw = fs.readFileSync(DB_PATH, 'utf-8');
  try {
    return JSON.parse(raw);
  } catch (e) {
    console.error('Failed to parse db.json, resetting.', e);
    return { users: {} };
  }
}

function writeDb(data) {
  ensureDb();
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

/**
 * Records a result for a user on a given date, keeping only the LOWEST
 * guess count for that day (a user's best/lowest result of the day counts).
 * Recomputes totalPoints as the sum of each day's best result.
 *
 * @returns {{updated: boolean, isNewBest: boolean, pointsDelta: number}}
 */
function recordResult({ userId, username, dateKey, puzzle, guesses, failed, points }) {
  const db = readDb();

  if (!db.users[userId]) {
    db.users[userId] = {
      username,
      totalPoints: 0,
      gamesPlayed: 0,
      wins: 0,
      fails: 0,
      daily: {},
    };
  }

  const user = db.users[userId];
  user.username = username; // keep display name fresh

  const existing = user.daily[dateKey];

  // Determine if this result is better (fewer guesses) than any existing
  // entry for today. A failed attempt (X/6) never overwrites a successful one,
  // but a successful attempt always beats a prior fail.
  let isNewBest = false;
  if (!existing) {
    isNewBest = true;
  } else if (existing.failed && !failed) {
    isNewBest = true;
  } else if (!existing.failed && !failed && guesses < existing.guesses) {
    isNewBest = true;
  } else if (existing.failed && failed) {
    isNewBest = false; // no improvement possible between two fails
  }

  if (!isNewBest) {
    writeDb(db);
    return { updated: false, isNewBest: false, pointsDelta: 0 };
  }

  // Roll back stats from the old entry (if any) before applying new one
  if (existing) {
    user.totalPoints -= existing.points;
    user.gamesPlayed -= 1;
    if (existing.failed) user.fails -= 1;
    if (!existing.failed && existing.guesses === 1) user.wins -= 1; // rare edge case tracking
  }

  user.daily[dateKey] = { puzzle, guesses, failed, points };
  user.totalPoints += points;
  user.gamesPlayed += 1;
  if (failed) user.fails += 1;
  if (!failed && guesses === 1) user.wins += 1;

  writeDb(db);
  return { updated: true, isNewBest: true, pointsDelta: points - (existing ? existing.points : 0) };
}

function getLeaderboard() {
  const db = readDb();
  const users = Object.entries(db.users).map(([id, u]) => {
    const results = Object.values(u.daily).filter((d) => !d.failed);
    const avgGuesses = results.length
      ? results.reduce((sum, r) => sum + r.guesses, 0) / results.length
      : null;
    return {
      id,
      username: u.username,
      totalPoints: u.totalPoints,
      gamesPlayed: u.gamesPlayed,
      fails: u.fails,
      avgGuesses,
    };
  });

  users.sort((a, b) => {
    if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
    // tiebreak: lower average guesses wins
    if (a.avgGuesses === null) return 1;
    if (b.avgGuesses === null) return -1;
    return a.avgGuesses - b.avgGuesses;
  });

  return users;
}

function getTodayResults(dateKey) {
  const db = readDb();
  return Object.entries(db.users)
    .filter(([, u]) => u.daily[dateKey])
    .map(([id, u]) => ({ id, username: u.username, ...u.daily[dateKey] }))
    .sort((a, b) => {
      if (a.failed !== b.failed) return a.failed ? 1 : -1;
      return a.guesses - b.guesses;
    });
}

module.exports = { recordResult, getLeaderboard, getTodayResults, readDb };
