/**
 * Reads a duration written into a sentence ("for thirty seconds", "a
 * two-minute tidy", "look up for a minute") so a suggested task can arrive
 * already timeboxed. Prose, not a time field: only seconds and minutes count,
 * because a self-care line that mentions "today" or "this week" is not asking
 * for a timer.
 */

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90,
};

// "a"/"an" count only before "minute": "a second" is far likelier to be the
// ordinal ("a second glass") than one second of anything.
const PATTERN = new RegExp(
  String.raw`\b(?:(\d+|${Object.keys(NUMBER_WORDS).join('|')})[\s-]+(second|minute)s?|an?\s+(minute))\b`,
  'i',
);

/**
 * The first duration written in `text`.
 * @param text a sentence, as shown to the user.
 * @returns the duration in milliseconds, or null when the text names none.
 */
export function durationInText(text: string): number | null {
  const m = PATTERN.exec(text);
  if (!m) return null;
  if (m[3]) return 60_000;
  const count = /^\d+$/.test(m[1]!) ? Number(m[1]) : NUMBER_WORDS[m[1]!.toLowerCase()]!;
  return count * (m[2]!.toLowerCase() === 'minute' ? 60_000 : 1000);
}

/**
 * A timebox length the way a person would say it.
 * @param ms the duration.
 * @returns "30s", "2m" or "1m 30s".
 */
export function formatBoxLength(ms: number): string {
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m === 0) return `${s}s`;
  return s === 0 ? `${m}m` : `${m}m ${s}s`;
}
