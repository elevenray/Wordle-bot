// wordleParser.js
// Parses the standard Wordle share text, e.g.:
//   "Wordle 1,187 4/6"
//   "Wordle 1,187 X/6"   (failed puzzle)
//   "Wordle 1,187 4/6*"  (hard mode, some variants add an asterisk)

const WORDLE_REGEX = /Wordle\s+([\d,]+)\s+([1-6X])\/6\*?/i;

/**
 * Attempts to parse a Discord message's content for a Wordle result.
 * @param {string} content
 * @returns {{puzzleNumber: string, guesses: number|null, failed: boolean} | null}
 */
function parseWordleResult(content) {
  if (!content) return null;
  const match = content.match(WORDLE_REGEX);
  if (!match) return null;

  const puzzleNumber = match[1].replace(/,/g, '');
  const rawGuesses = match[2].toUpperCase();

  if (rawGuesses === 'X') {
    return { puzzleNumber, guesses: null, failed: true };
  }

  return { puzzleNumber, guesses: parseInt(rawGuesses, 10), failed: false };
}

/**
 * Points scoring: fewer guesses = more points.
 * 1/6 -> 6 pts, 2/6 -> 5 pts, ... 6/6 -> 1 pt, fail (X/6) -> 0 pts.
 */
function pointsForGuesses(guesses, failed) {
  if (failed || guesses === null) return 0;
  return Math.max(0, 7 - guesses);
}

module.exports = { parseWordleResult, pointsForGuesses };
