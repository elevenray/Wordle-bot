// groupResultsParser.js
// Parses the daily group-summary message format posted by pre-made Wordle
// tracking bots, e.g.:
//
//   **Your group is on a 46 day streak!** 🔥 Here are yesterday's results:
//   👑 3/6: @Zim
//   4/6: <@489319939086221333> <@457447585582678028>
//   5/6: <@761059502102806550>
//   6/6: <@285636713454501900>
//
// Each line groups everyone who solved in that many guesses. The 👑 marks the
// best score of the day (still just a normal result). Users may appear as
// real Discord mentions (<@id>) or as plain "@Name" text.

const LINE_REGEX = /^(?:👑\s*)?([1-6]|[Xx])\/6:\s*(.*)$/;
const MENTION_REGEX = /<@!?(\d+)>/g;
const PLAIN_NAME_REGEX = /@([A-Za-z0-9_.\-]+)/g;

/**
 * @param {string} content
 * @returns {{ entries: Array<{guesses:number|null, failed:boolean, mentionIds:string[], plainNames:string[]}>, isYesterday: boolean } | null}
 */
function parseGroupResults(content) {
  if (!content) return null;

  const lines = content.split('\n').map((l) => l.trim());
  const entries = [];

  for (const line of lines) {
    const match = line.match(LINE_REGEX);
    if (!match) continue;

    const rawGuesses = match[1].toUpperCase();
    const rest = match[2] || '';

    const mentionIds = [...rest.matchAll(MENTION_REGEX)].map((m) => m[1]);
    const withoutMentions = rest.replace(/<@!?\d+>/g, '');
    const plainNames = [...withoutMentions.matchAll(PLAIN_NAME_REGEX)].map((m) => m[1]);

    if (mentionIds.length === 0 && plainNames.length === 0) continue;

    entries.push({
      guesses: rawGuesses === 'X' ? null : parseInt(rawGuesses, 10),
      failed: rawGuesses === 'X',
      mentionIds,
      plainNames,
    });
  }

  if (entries.length === 0) return null;

  const isYesterday = /yesterday/i.test(content);
  return { entries, isYesterday };
}

module.exports = { parseGroupResults };
