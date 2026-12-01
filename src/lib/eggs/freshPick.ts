/**
 * Deal from a shuffled bag instead of rolling a die (2026-08-30 report:
 * "I've started seeing repeats fairly regularly").
 *
 * Independent random picks collide far sooner than intuition suggests: with
 * 150 lines and a hundred-odd draws in a month, repeats are not bad luck,
 * they are the arithmetic. So each pool is dealt without replacement — every
 * line is used once before any is used twice — and the bag reshuffles only
 * when it runs dry. The perceived variety of a pool this size then depends
 * on its real size rather than on collision odds.
 *
 * DEVICE-LOCAL, like the rest of the pacing state: which lines this phone has
 * lately shown says nothing about the user's data, and sharing it would let
 * one device's run of luck silence another's.
 */

const STORAGE_KEY = 'oc-egg-bags';

/** poolKey → the pool's length when its bag was last dealt from. */
const SIZES_KEY = 'oc-egg-bag-sizes';

/** poolKey → the indices still undealt from the current shuffle. */
let bags: Record<string, number[]> | null = null;
let sizes: Record<string, number> = {};

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function load(): Record<string, number[]> {
  if (bags) return bags;
  bags = readJson<Record<string, number[]>>(STORAGE_KEY, {});
  sizes = readJson<Record<string, number>>(SIZES_KEY, {});
  return bags;
}

function save(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bags ?? {}));
    localStorage.setItem(SIZES_KEY, JSON.stringify(sizes));
  } catch { /* storage full or blocked — variety is a nicety, never a requirement */ }
}

/**
 * One item, never repeating until its pool has been exhausted.
 *
 * `key` names the bag, so pools stay independent. A pool that GROWS (new
 * content ships) adds its new indices to the bag being dealt.
 */
export function pickFresh<T>(key: string, pool: readonly T[], rng: () => number): T {
  if (pool.length === 0) throw new Error(`pickFresh: empty pool ${key}`);
  if (pool.length === 1) return pool[0]!;
  const store = load();
  // Indices from an older, larger shuffle are dropped rather than trusted:
  // content changes between releases and a stale index would read the wrong
  // line or none at all.
  let bag = (store[key] ?? []).filter((i) => i >= 0 && i < pool.length);
  // Lines appended since the last deal join the bag in hand, so new content
  // turns up within days rather than after the whole old pool is used. A bag
  // saved without a size gives only its undealt indices to go on: everything
  // above the highest of them is taken as new, which may re-deal a few old
  // lines from the end of the pool once.
  const known = sizes[key] ?? (bag.length > 0 ? Math.max(...bag) + 1 : pool.length);
  for (let i = known; i < pool.length; i += 1) bag.push(i);
  if (bag.length === 0) bag = pool.map((_, i) => i);
  sizes[key] = pool.length;
  const at = Math.min(Math.floor(rng() * bag.length), bag.length - 1);
  const [index] = bag.splice(at, 1);
  store[key] = bag;
  save();
  return pool[index!]!;
}

/** Test seam: forget every bag. */
export function resetBags(): void {
  bags = {};
  sizes = {};
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(SIZES_KEY);
  } catch { /* nothing to forget */ }
}

/** Test seam: drop the in-memory copy only, so the next pick re-reads storage. */
export function resetBagsMemoryOnly(): void {
  bags = null;
  sizes = {};
}
