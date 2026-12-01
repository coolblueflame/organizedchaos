/**
 * Choosing headline completions for the review screens. Repeating work leaves
 * one finished task per time it was done (a ritual writes a fresh record each
 * time, a repeating rule spawns a fresh copy), so ranking raw completions lets
 * one daily habit fill every slot. Names are the only link those copies share.
 */
import { priorityRank, type Task } from './types';

/**
 * The form two task names are compared in: case, outer spaces and runs of
 * spaces ignored, so "Drink water" and "drink  water " are one thing.
 */
export const nameKey = (name: string): string => name.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Up to `limit` completions, at most one per name: highest priority first,
 * then most recent. Each name is represented by its best-ranked completion.
 * @param pool finished tasks to choose from.
 * @param limit the most to return.
 * @param oneOffsFirst when true, names finished exactly once in `pool` rank
 *   ahead of repeated ones, so the list reads as a year of different things.
 * @returns the chosen tasks, best first.
 */
export function headlineWins(pool: readonly Task[], limit: number, oneOffsFirst = false): Task[] {
  const timesDone = new Map<string, number>();
  for (const t of pool) timesDone.set(nameKey(t.name), (timesDone.get(nameKey(t.name)) ?? 0) + 1);
  const ranked = [...pool].sort((a, b) => {
    if (oneOffsFirst) {
      const once = Number(timesDone.get(nameKey(b.name)) === 1) - Number(timesDone.get(nameKey(a.name)) === 1);
      if (once !== 0) return once;
    }
    const byPriority = priorityRank(b.priority) - priorityRank(a.priority);
    if (byPriority !== 0) return byPriority;
    return (b.completedAt ?? 0) - (a.completedAt ?? 0);
  });
  const seen = new Set<string>();
  const picked: Task[] = [];
  for (const t of ranked) {
    if (picked.length >= limit) break;
    const key = nameKey(t.name);
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(t);
  }
  return picked;
}
