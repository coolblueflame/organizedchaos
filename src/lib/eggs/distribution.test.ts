/**
 * Where does delight actually land? Reported 2026-07-28: browsing the app
 * produced more surprises than finishing tasks, and trivia only ever appeared
 * while navigating. This simulates a realistic day against the REAL registry
 * and asserts the balance, so the answer is measured rather than estimated.
 *
 * The app's whole premise is celebrating work done, so a session must reward
 * completions more than it rewards wandering around.
 */
import { describe, expect, it } from 'vitest';
import { EggEngine, type EggState, type Presentation } from './engine';
import { REGISTRY } from './registry';
import { STORY_BEATS, UNLOCKS } from './content/extras';

/** A day of use: a completion every few minutes, with browsing in between. */
function simulate(opts: { completions: number; navsPerCompletion: number; seed?: number }) {
  let clock = new Date('2026-07-28T09:00:00').getTime();
  let n = opts.seed ?? 1;
  // Deterministic LCG so the numbers are stable across runs.
  const rng = () => {
    n = (n * 1103515245 + 12345) % 2147483648;
    return n / 2147483648;
  };
  // An established user: every one-time award already earned and the story
  // read to its end, so what we are measuring is the ONGOING mix rather than
  // a burst of first-time unlocks or beats. The end is the story's length, not
  // a number: a fixed one lands mid-story the day new chapters are appended.
  let saved: EggState | null = {
    seen: {}, trivia: { correct: 0, total: 0 }, unlocks: UNLOCKS.map((u) => u.id),
    storyStage: STORY_BEATS.length, lastPresentedAt: 0, presentedDay: '', presentedToday: 0,
    lastCompletionDay: '', streakDays: 4,
  };
  const engine = new EggEngine({
    registry: REGISTRY,
    rolloverHour: 4,
    rng,
    now: () => new Date(clock),
    load: async () => saved,
    save: async (s) => { saved = s; },
  });

  const byEvent = { taskCompleted: 0, screenVisited: 0, other: 0 };
  /** Presentation kinds seen, keyed by the event that produced them. */
  const kindsByEvent: Record<string, Record<string, number>> = {
    taskCompleted: {}, screenVisited: {},
  };
  const record = (event: string, p: Presentation | null) => {
    if (!p) return;
    const bucket: keyof typeof byEvent =
      event === 'taskCompleted' || event === 'screenVisited' ? event : 'other';
    byEvent[bucket] += 1;
    const k = kindsByEvent[bucket];
    if (k) k[p.kind] = (k[p.kind] ?? 0) + 1;
  };

  return engine.ready.then(() => {
    for (let i = 0; i < opts.completions; i += 1) {
      for (let j = 0; j < opts.navsPerCompletion; j += 1) {
        clock += 20_000; // twenty seconds of poking around
        record('screenVisited', engine.handle('screenVisited', { screen: 'list' }));
      }
      clock += 40_000;
      record('taskCompleted', engine.handle('taskCompleted', {
        completionsToday: i + 1, lifetimeCompletions: 500 + i,
      }));
    }
    return { byEvent, kindsByEvent };
  });
}

describe('delight distribution over a realistic day', () => {
  it('rewards finishing work more than wandering around', async () => {
    // 12 tasks done, 6 screen visits between each — a browsing-heavy day.
    const { byEvent } = await simulate({ completions: 12, navsPerCompletion: 6 });
    expect(byEvent.taskCompleted).toBeGreaterThan(byEvent.screenVisited);
  });

  it('holds up even for someone who navigates constantly', async () => {
    const { byEvent } = await simulate({ completions: 10, navsPerCompletion: 15, seed: 7 });
    expect(byEvent.taskCompleted).toBeGreaterThan(byEvent.screenVisited);
  });

  it('a burst of completions is not silenced by the quiet-time governor', async () => {
    // Ticking off five things in a couple of minutes should feel like more
    // than one of them counted.
    let clock = new Date('2026-07-28T14:00:00').getTime();
    let saved: EggState | null = null;
    const engine = new EggEngine({
      registry: REGISTRY,
      rolloverHour: 4,
      rng: () => 0.01, // every chance gate passes; only the governor can block
      now: () => new Date(clock),
      load: async () => saved,
      save: async (s) => { saved = s; },
    });
    await engine.ready;
    let shown = 0;
    for (let i = 0; i < 5; i += 1) {
      clock += 25_000; // 25s apart — a brisk but ordinary run through a list
      if (engine.handle('taskCompleted', { completionsToday: i + 1, lifetimeCompletions: 9 })) {
        shown += 1;
      }
    }
    expect(shown).toBeGreaterThanOrEqual(3);
  });

  it('walking around the app is never interrupted', () => {
    /*
      Delight is payment for finishing something, not a toll on navigation
      (2026-09-02 ask: "it feels a little odd when they pop up randomly").
      This is a property of the registry rather than of any sampled day, so
      it is asserted there — the older worry was that trivia was the ONLY
      browse-triggered entry, which the same change settles by removing the
      trigger entirely.
    */
    const onBrowse = REGISTRY.filter((e) => e.triggers.includes('screenVisited'));
    expect(onBrowse.map((e) => e.id), 'nothing fires on a screen visit').toEqual([]);
  });

  it('browsing stays a rare garnish next to finishing things', async () => {
    // Even for someone who wanders constantly, the app should read as
    // "celebrates work" rather than "celebrates scrolling".
    const { byEvent, kindsByEvent } = await simulate({
      completions: 4, navsPerCompletion: 25, seed: 3,
    });
    console.log('browse-heavy day →', JSON.stringify({ byEvent, kindsByEvent }));
    expect(byEvent.taskCompleted).toBeGreaterThanOrEqual(byEvent.screenVisited * 2);
  });

  it('trivia turns up about once a day for a regular user (2026-08-30 ask)', async () => {
    /*
      Reported: "I really like them but only see them once every 2-3 days."
      Weight is the whole lever here — trivia's own 2h cooldown and daily cap
      were never the binding constraint, it was simply losing the roll to the
      facts and quips beside it. The bounds are deliberately wide: this pins
      a CADENCE, not a number, so ordinary drift in the other pools does not
      fail the suite.
    */
    const DAYS = 7;
    let trivia = 0;
    for (let day = 0; day < DAYS; day += 1) {
      const { kindsByEvent } = await simulate({
        completions: 12, navsPerCompletion: 2, seed: 1000 + day,
      });
      trivia += (kindsByEvent.taskCompleted?.trivia ?? 0)
        + (kindsByEvent.screenVisited?.trivia ?? 0);
    }
    // Raised a touch on 2026-12-01: this seeded week measured five at the
    // old weight and six now. These days pack their completions into a
    // quarter hour, so the cooldown caps it; spread across a day the gain is larger
    // (about 0.9 a day to 1.2).
    expect(trivia, `${trivia} quizzes in ${DAYS} days, should be nearly every day`)
      .toBeGreaterThanOrEqual(6);
    expect(trivia, 'but a quiz on every other completion would be a quiz app')
      .toBeLessThanOrEqual(20);
  });

  it('a ritual-heavy day is not wall-to-wall candles (2026-08-11 report)', async () => {
    // The ritual voice is the ONLY entry on its event; uncapped, six daily
    // rituals meant a candle on most completions — cozy register, noon or
    // not. Capped, it rests and the paired taskCompleted event right behind
    // it supplies the ordinary variety instead.
    let clock = new Date('2026-08-11T09:00:00').getTime();
    let saved: EggState | null = {
      seen: {}, trivia: { correct: 0, total: 0 }, unlocks: UNLOCKS.map((u) => u.id),
      storyStage: STORY_BEATS.length, lastPresentedAt: 0, presentedDay: '', presentedToday: 0,
      lastCompletionDay: '', streakDays: 4,
    };
    const engine = new EggEngine({
      registry: REGISTRY,
      rolloverHour: 4,
      rng: () => 0.01, // every chance gate passes; only cooldowns/caps block
      now: () => new Date(clock),
      load: async () => saved,
      save: async (s) => { saved = s; },
    });
    await engine.ready;

    let candles = 0;
    let others = 0;
    // Six rituals through the day, each firing its pair like completeRitual does.
    for (let i = 0; i < 6; i += 1) {
      const r = engine.handle('ritualCompleted', { completionsToday: i + 1, lifetimeCompletions: 300 + i });
      clock += 1000;
      const t = engine.handle('taskCompleted', { completionsToday: i + 1, lifetimeCompletions: 300 + i });
      for (const p of [r, t]) {
        if (!p) continue;
        if (p.kind === 'note' && p.emoji === '🕯️') candles += 1;
        else others += 1;
      }
      clock += 90 * 60_000; // ninety minutes to the next ritual
    }
    expect(candles).toBeLessThanOrEqual(2); // the daily cap holds
    expect(others).toBeGreaterThanOrEqual(2); // and the day still has a voice
  });
});
