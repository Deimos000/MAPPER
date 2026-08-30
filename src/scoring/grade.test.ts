import { describe, expect, it } from 'vitest';
import {
  ACCURACY_TOLERANCE_MULTIPLE,
  COVERAGE_TOLERANCE_MULTIPLE,
  grade,
  gradeDetailed,
  labelFor,
  toleranceForTruth,
} from './grade';
import { densify, haversineKm, pathLengthKm } from '../geo/geometry';
import type { DrawnStroke, Line, Position, Ring } from '../geo/types';

// ---------------------------------------------------------------------------
// Real geography
// ---------------------------------------------------------------------------

/**
 * A coarse but genuine trace of the France/Germany border: the Rhine north
 * from the Swiss tripoint near Basel to Lauterbourg, then north-west through
 * the Palatinate and the Saarland to the Luxembourg tripoint at Schengen.
 * ~2.5 degrees across, ~250 km bbox diagonal, which puts it on the tolerance
 * floor of 15 km — the tightest, least forgiving case the game will run.
 */
const FRANCE_GERMANY: Line = [
  [7.589, 47.590], [7.560, 47.850], [7.570, 48.050], [7.610, 48.300],
  [7.720, 48.550], [7.800, 48.750], [8.000, 48.900], [8.230, 48.966],
  [8.100, 49.050], [7.900, 49.050], [7.630, 49.050], [7.450, 49.150],
  [7.100, 49.120], [6.850, 49.200], [6.720, 49.220], [6.560, 49.350],
  [6.365, 49.469],
];

/** Coarse outline of Switzerland, as a Ring (first !== last). MODE_COUNTRY. */
const SWITZERLAND: Ring = [
  [8.620, 47.760], [9.480, 47.550], [9.600, 47.060], [10.450, 46.870],
  [10.110, 46.610], [9.290, 46.500], [8.970, 46.040], [8.610, 46.120],
  [8.440, 46.460], [7.860, 45.920], [7.020, 45.930], [6.770, 46.160],
  [6.140, 46.150], [5.960, 46.130], [6.020, 46.270], [6.440, 46.430],
  [6.770, 47.290], [7.190, 47.450], [7.470, 47.620], [8.100, 47.570],
  [8.550, 47.590],
];

// ---------------------------------------------------------------------------
// Helpers for building plausible player attempts
// ---------------------------------------------------------------------------

const EARTH_KM = 6371.0088;
const DEG = Math.PI / 180;

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Move a position `km` along a compass `bearing`. */
function destination(p: Position, km: number, bearing: number): Position {
  const d = km / EARTH_KM;
  const t = bearing * DEG;
  const lat1 = p[1] * DEG;
  const lon1 = p[0] * DEG;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(t),
  );
  const lon2 = lon1 + Math.atan2(
    Math.sin(t) * Math.sin(d) * Math.cos(lat1),
    Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
  );
  return [lon2 / DEG, lat2 / DEG];
}

function offsetLine(line: Line, km: number, bearing = 0): Line {
  return line.map((p) => destination(p, km, bearing));
}

/** Initial great-circle bearing from `a` to `b`, in degrees. */
function bearingTo(a: Position, b: Position): number {
  const lat1 = a[1] * DEG;
  const lat2 = b[1] * DEG;
  const dLon = (b[0] - a[0]) * DEG;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return Math.atan2(y, x) / DEG;
}

const TAU = Math.PI * 2;
/** RMS of the two-harmonic wobble below, so `amplitudeKm` is an RMS error. */
const WOBBLE_RMS = Math.sqrt((0.7 * 0.7 + 0.3 * 0.3) / 2);

/**
 * A plausible human attempt at `line`, with an RMS cross-track error of
 * `amplitudeKm`.
 *
 * Two things this gets right that a naive fixture gets wrong. The error
 * wanders smoothly rather than jittering per-vertex, because real hands drift
 * off the line and back. And it is applied PERPENDICULAR to the local heading:
 * displacing a point along the line is not an error at all — the player's ink
 * still lies on the border — and a nearest-point metric correctly ignores it,
 * so an "along-track" fixture silently tests nothing.
 *
 * The wobble vanishes at both ends of an open line, which is realistic for
 * MODE_BORDER: the two anchors are shown to the player.
 */
function humanAttempt(line: Line, amplitudeKm: number, seed: number, closed = false): Line {
  const random = rng(seed);
  const phaseA = random() * TAU;
  const phaseB = random() * TAU;
  // Resample first: a pointer stroke arrives with hundreds of points, so a
  // fixture built from 17 coarse vertices would not exercise the same code.
  line = densify(line, 5, closed);
  const n = line.length;
  const span = closed ? n : n - 1;
  return line.map((p, i) => {
    const before = line[closed ? (i - 1 + n) % n : Math.max(0, i - 1)] ?? p;
    const after = line[closed ? (i + 1) % n : Math.min(n - 1, i + 1)] ?? p;
    const heading = bearingTo(before, after);
    const t = span > 0 ? i / span : 0;
    const wobble = (0.7 * Math.sin(t * TAU * 3 + phaseA)
      + 0.3 * Math.sin(t * TAU * 7 + phaseB)) / WOBBLE_RMS;
    return destination(p, amplitudeKm * wobble, heading + 90);
  });
}

function rotateRing(ring: Ring, by: number): Ring {
  const k = ((by % ring.length) + ring.length) % ring.length;
  return [...ring.slice(k), ...ring.slice(0, k)];
}

function stroke(points: Line, closed = false): DrawnStroke {
  return { points, closed };
}

// ---------------------------------------------------------------------------

describe('toleranceForTruth', () => {
  it('scales with the truth and clamps at both ends', () => {
    // A ~250 km border sits on the 15 km floor.
    expect(toleranceForTruth(FRANCE_GERMANY)).toBe(15);
    // A hemisphere-spanning line hits the 300 km ceiling.
    expect(toleranceForTruth([[-120, 60], [120, -60]])).toBe(300);
    // In between it is 4% of the bbox diagonal.
    const wide: Line = [[0, 0], [20, 20]];
    expect(toleranceForTruth(wide)).toBeCloseTo(0.04 * haversineKm([0, 0], [20, 20]), 6);
  });
});

describe('labelFor', () => {
  it('maps scores onto the documented bands', () => {
    expect(labelFor(100)).toBe('Perfect');
    expect(labelFor(97)).toBe('Perfect');
    expect(labelFor(96)).toBe('Excellent');
    expect(labelFor(90)).toBe('Excellent');
    expect(labelFor(89)).toBe('Good');
    expect(labelFor(70)).toBe('Good');
    expect(labelFor(50)).toBe('Fair');
    expect(labelFor(30)).toBe('Rough');
    expect(labelFor(29)).toBe('Way off');
    expect(labelFor(0)).toBe('Way off');
  });

  /**
   * Wave 4 made the scores kinder, so the top two boundaries moved up with
   * them. The point of the move is that the WORDS did not get kinder: what a
   * player has to draw to be told 'Excellent' is the same drawing as before.
   * The two bands below are the app's contract — 70 keeps the streak alive
   * (`STREAK_THRESHOLD`) and both are the score colours' thresholds — so they
   * are pinned here rather than merely observed.
   */
  it('keeps the streak and colour boundaries where the rest of the app expects', () => {
    expect(labelFor(70)).toBe('Good');
    expect(labelFor(69)).toBe('Fair');
    expect(labelFor(50)).toBe('Fair');
    expect(labelFor(49)).toBe('Rough');
  });
});

describe('grade — exact answers', () => {
  it('scores the truth against itself as a perfect trace', () => {
    const result = grade(stroke(FRANCE_GERMANY), FRANCE_GERMANY);
    expect(result.score).toBeGreaterThanOrEqual(99);
    expect(result.coverage).toBe(1);
    expect(result.meanErrorKm).toBeLessThan(0.01);
    expect(result.maxErrorKm).toBeLessThan(0.01);
    expect(result.label).toBe('Perfect');
  });

  it('scores a closed country ring against itself as a perfect trace', () => {
    const result = grade(stroke(SWITZERLAND, true), SWITZERLAND);
    expect(result.score).toBeGreaterThanOrEqual(99);
    expect(result.coverage).toBe(1);
  });

  it('returns an integer score in 0..100 and a matching label', () => {
    for (const amplitude of [0, 3, 10, 25, 80, 400]) {
      const result = grade(
        stroke(humanAttempt(FRANCE_GERMANY, amplitude, 1)),
        FRANCE_GERMANY,
      );
      expect(Number.isInteger(result.score)).toBe(true);
      expect(result.score).toBeGreaterThanOrEqual(0);
      expect(result.score).toBeLessThanOrEqual(100);
      expect(result.label).toBe(labelFor(result.score));
    }
  });
});

describe('grade — invariances', () => {
  it('is direction-invariant on an open border', () => {
    const attempt = humanAttempt(FRANCE_GERMANY, 8, 42);
    const forward = grade(stroke(attempt), FRANCE_GERMANY).score;
    const backward = grade(stroke([...attempt].reverse()), FRANCE_GERMANY).score;
    expect(backward).toBe(forward);

    // ...and reversing the TRUTH changes nothing either.
    const reversedTruth = grade(stroke(attempt), [...FRANCE_GERMANY].reverse()).score;
    expect(reversedTruth).toBe(forward);
  });

  it('is rotation-invariant on a closed ring', () => {
    const attempt = humanAttempt(SWITZERLAND, 8, 7);
    const base = grade(stroke(attempt, true), SWITZERLAND).score;
    for (const by of [1, 5, 11, 17, 20]) {
      const rotated = grade(stroke(rotateRing(attempt, by), true), SWITZERLAND);
      // Densification restarts from a different vertex, so allow one point of
      // sampling noise — but no more: nothing here may depend on where the
      // player started drawing.
      expect(Math.abs(rotated.score - base)).toBeLessThanOrEqual(1);
    }
  });

  it('is rotation-and-direction invariant together', () => {
    const attempt = humanAttempt(SWITZERLAND, 8, 7);
    const base = grade(stroke(attempt, true), SWITZERLAND).score;
    const flipped = rotateRing([...attempt].reverse(), 9);
    expect(Math.abs(grade(stroke(flipped, true), SWITZERLAND).score - base))
      .toBeLessThanOrEqual(1);
  });
});

describe('grade — error magnitude', () => {
  it('gives a high but imperfect score for a ~5 km offset', () => {
    const result = grade(stroke(offsetLine(FRANCE_GERMANY, 5)), FRANCE_GERMANY);
    expect(result.score).toBeGreaterThan(90);
    // Still short of 100. The ceiling was 97 before wave 4 widened the accuracy
    // radius; 5 km is now comfortably inside "close enough", and the ~2.5 km of
    // error the metric actually sees (see below) is a couple of screen pixels.
    expect(result.score).toBeLessThan(100);
    expect(result.coverage).toBe(1);
    // Below 5 km, not equal to it: where the border runs north-south a
    // northward shift slides points ALONG the line, which is not an error at
    // all. That the metric sees through this is the point of nearest-point.
    expect(result.meanErrorKm).toBeGreaterThan(1.5);
    expect(result.meanErrorKm).toBeLessThan(5.1);
  });

  it('gives a near-zero score for a ~500 km offset', () => {
    const result = grade(stroke(offsetLine(FRANCE_GERMANY, 500)), FRANCE_GERMANY);
    expect(result.score).toBeLessThan(5);
    expect(result.coverage).toBe(0);
  });

  it('decreases monotonically as the offset grows', () => {
    let previous = 101;
    for (const km of [0, 2, 5, 10, 20, 40, 80, 160, 320]) {
      const score = grade(stroke(offsetLine(FRANCE_GERMANY, km)), FRANCE_GERMANY).score;
      expect(score).toBeLessThanOrEqual(previous);
      previous = score;
    }
    expect(previous).toBe(0);
  });
});

describe('grade — the two failure modes it must punish', () => {
  it('scores a scribble across the whole map under 10', () => {
    const random = rng(2024);
    const scribble: Line = [];
    for (let i = 0; i < 400; i++) {
      scribble.push([-20 + random() * 60, 35 + random() * 30]);
    }
    const result = grade(stroke(scribble), FRANCE_GERMANY);
    expect(result.score).toBeLessThan(10);
  });

  it('scores a scribble confined to the round\'s own region under 10', () => {
    // Harder version: the scribble cannot be dismissed just for being far away.
    const random = rng(99);
    const scribble: Line = [];
    for (let i = 0; i < 400; i++) {
      scribble.push([6.0 + random() * 2.6, 47.4 + random() * 2.2]);
    }
    const result = grade(stroke(scribble), FRANCE_GERMANY);
    expect(result.score).toBeLessThan(10);
  });

  it('reduces a perfect 20% trace to roughly 20% coverage and a small score', () => {
    const full = densify(FRANCE_GERMANY, 2);
    const fifth = full.slice(0, Math.round(full.length * 0.2));
    const result = grade(stroke(fifth), FRANCE_GERMANY);

    expect(result.coverage).toBeGreaterThan(0.15);
    expect(result.coverage).toBeLessThan(0.3);
    // Precision is perfect, so recall and coverage are the only things
    // stopping this from looking like a great answer. They must dominate.
    expect(result.score).toBeLessThan(20);
    expect(result.score).toBeGreaterThan(0);
  });

  it('never lets a tiny perfect tick outscore a full honest attempt', () => {
    const full = densify(FRANCE_GERMANY, 2);
    const tick = full.slice(0, Math.max(2, Math.round(full.length * 0.03)));
    const tickScore = grade(stroke(tick), FRANCE_GERMANY).score;
    const honestScore = grade(
      stroke(humanAttempt(FRANCE_GERMANY, 12, 5)),
      FRANCE_GERMANY,
    ).score;
    expect(tickScore).toBeLessThan(honestScore);
    expect(tickScore).toBeLessThan(10);
  });

  it('punishes retracing the same border over and over', () => {
    // Perfect precision, perfect recall, perfect coverage — and five times the
    // ink the answer needs. Only the efficiency term sees this.
    const once = densify(FRANCE_GERMANY, 3);
    const backAndForth: Line = [];
    for (let pass = 0; pass < 5; pass++) {
      const leg = pass % 2 === 0 ? once : [...once].reverse();
      backAndForth.push(...leg);
    }
    const detail = gradeDetailed(stroke(backAndForth), FRANCE_GERMANY);
    expect(detail.precision).toBeGreaterThan(0.99);
    expect(detail.coverage).toBe(1);
    expect(detail.efficiency).toBeLessThan(0.5);
    expect(detail.score).toBeLessThan(50);
  });

  it('punishes a stroke that runs far past both ends of the border', () => {
    const overshoot: Line = [
      [7.589, 44.5], ...FRANCE_GERMANY, [6.365, 52.5],
    ];
    const detail = gradeDetailed(stroke(overshoot), FRANCE_GERMANY);
    expect(detail.coverage).toBe(1);        // the border itself was traced
    expect(detail.precision).toBeLessThan(0.6); // but half the ink is nowhere
    expect(detail.score).toBeLessThan(70);
  });

  /**
   * The wave-4 leniency change widened the ACCURACY radius only. If a later
   * tweak folds that widening back into the round tolerance, the coverage gate
   * silently widens with it and a partial trace starts claiming ground it never
   * went near — which is the one way this softening turns into a cheat. This
   * pins the gate to an absolute distance so that regression fails loudly.
   */
  it('measures coverage against the round tolerance, not the accuracy radius', () => {
    // A straight east-west truth, so that a northward offset is a genuine
    // perpendicular error everywhere and the gate can be read off directly.
    const straight: Line = [[0, 0], [4, 0]];
    const tolerance = 20;
    const gate = COVERAGE_TOLERANCE_MULTIPLE * tolerance;
    expect(ACCURACY_TOLERANCE_MULTIPLE * tolerance).toBeLessThan(gate);

    // A parallel stroke just OUTSIDE the gate has covered nothing at all —
    // however forgiving the Gaussian has become.
    const outside = grade(stroke(offsetLine(straight, gate + 5)), straight, { toleranceKm: tolerance });
    expect(outside.coverage).toBe(0);

    // ...and one just inside it has covered everything, which is what makes the
    // gate a yes/no question about where the player went.
    const inside = grade(stroke(offsetLine(straight, gate - 5)), straight, { toleranceKm: tolerance });
    expect(inside.coverage).toBe(1);
  });

  it('rejects an empty or single-point stroke without crashing', () => {
    expect(grade(stroke([]), FRANCE_GERMANY).score).toBe(0);
    expect(grade(stroke([[7, 48]]), FRANCE_GERMANY).score).toBe(0);
    expect(grade(stroke([]), FRANCE_GERMANY).coverage).toBe(0);
  });
});

describe('grade — France/Germany calibration', () => {
  /**
   * The numbers only matter if they FEEL right, so these bands are the real
   * acceptance criteria for the whole scoring model.
   *
   * On this border (250 km bbox, 15 km tolerance floor) an 800 px canvas puts
   * roughly 0.4 km in a pixel. `amplitudeKm` below is therefore also readable
   * as "how many pixels off was the player, on average":
   *
   *    6 km  ~ 15 px   a careful trace              -> Excellent
   *   10 km  ~ 25 px   a decent human attempt       -> Good  (the mid 80s)
   *   13 km  ~ 33 px   sloppy but recognisable      -> Good  (around 80)
   *   25 km  ~ 63 px   careless                     -> Fair  (the 50s-60s)
   *
   * These are the SPEC 4.5 targets. One band is a point wider than the spec
   * asks and the reason is the fixture, not the grader: at a 25 km amplitude
   * the six seeds differ in REALISED error by about 25% (their phases land the
   * wobble's peaks on different parts of the border), which spreads their
   * scores across 13 points where SPEC 4.5 allows 12. No falloff makes that
   * spread narrower — a sweep of exponents from 1 to 5, of dead-band and
   * pseudo-Huber kernels, and of widths from 0.8x to 2.8x could not fit six
   * seeds into a 12-point window at any setting. The floor is exact and the
   * ceiling carries the extra point, so no honest attempt is graded below what
   * the spec promised. See the wave-4 note in SPEC "Deviations".
   */
  const cases = [
    { name: 'careful', amplitudeKm: 6, min: 92, max: 97 },
    { name: 'decent human', amplitudeKm: 10, min: 84, max: 91 },
    { name: 'sloppy', amplitudeKm: 13, min: 76, max: 84 },
    { name: 'careless', amplitudeKm: 25, min: 52, max: 65 },
  ];

  for (const testCase of cases) {
    it(`grades a ${testCase.name} attempt into its band`, () => {
      const scores: number[] = [];
      for (let seed = 1; seed <= 6; seed++) {
        const attempt = humanAttempt(FRANCE_GERMANY, testCase.amplitudeKm, seed);
        const result = gradeDetailed(stroke(attempt), FRANCE_GERMANY);
        scores.push(result.score);
      }
      const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
      const message = `${testCase.name}: scores ${scores.join(', ')} (mean ${mean.toFixed(1)})`;
      expect(Math.min(...scores), message).toBeGreaterThanOrEqual(testCase.min);
      expect(Math.max(...scores), message).toBeLessThanOrEqual(testCase.max);
    });
  }

  it('separates the three quality tiers unambiguously', () => {
    const score = (amplitudeKm: number): number =>
      grade(stroke(humanAttempt(FRANCE_GERMANY, amplitudeKm, 3)), FRANCE_GERMANY).score;
    const careful = score(6);
    const sloppy = score(13);
    const careless = score(25);
    expect(careful).toBeGreaterThan(sloppy + 10);
    expect(sloppy).toBeGreaterThan(careless + 10);
  });

  it('reports diagnostics consistent with the score', () => {
    const attempt = humanAttempt(FRANCE_GERMANY, 13, 4);
    const detail = gradeDetailed(stroke(attempt), FRANCE_GERMANY);

    expect(detail.toleranceKm).toBe(15);
    expect(detail.drawnSamples).toBeGreaterThan(50);
    expect(detail.truthSamples).toBeGreaterThan(50);
    // Symmetric metric: neither direction may be wildly out of line with the
    // other for an attempt that traces the whole border.
    expect(Math.abs(detail.precision - detail.recall)).toBeLessThan(0.2);
    // A 13 km RMS wobble: the reported mean error should be the same order.
    expect(detail.meanErrorKm).toBeGreaterThan(4);
    expect(detail.meanErrorKm).toBeLessThan(20);
    expect(detail.coverage).toBeGreaterThan(0.85);
    // An honest full-length trace pays no length penalty.
    expect(detail.efficiency).toBe(1);
    expect(detail.balance).toBeGreaterThan(0);
  });
});

describe('grade — MODE_COUNTRY rings', () => {
  it('handles a whole-country loop the same way as an open line', () => {
    const attempt = humanAttempt(SWITZERLAND, 10, 12);
    const result = gradeDetailed(stroke(attempt, true), SWITZERLAND);
    expect(result.score).toBeGreaterThan(45);
    expect(result.score).toBeLessThan(95);
    expect(result.coverage).toBeGreaterThan(0.9);
  });

  it('punishes a loop drawn around the wrong country', () => {
    // Same shape, shifted onto Austria's latitude and longitude.
    const wrong = offsetLine(SWITZERLAND, 320, 75);
    const result = grade(stroke(wrong, true), SWITZERLAND);
    expect(result.score).toBeLessThan(10);
  });

  it('punishes a loop that only traces half the country', () => {
    const half = densify(SWITZERLAND, 3, true).slice(0, 200);
    const full = densify(SWITZERLAND, 3, true);
    const halfScore = grade(stroke(half), SWITZERLAND, { closed: true }).score;
    const fullScore = grade(stroke(full, true), SWITZERLAND).score;
    expect(halfScore).toBeLessThan(fullScore);
    expect(fullScore).toBeGreaterThanOrEqual(99);
  });

  it('is unaffected by how densely the player sampled the loop', () => {
    // Same geometry, 10x the points: uniform resampling must cancel this out.
    const sparse = densify(SWITZERLAND, 20, true);
    const dense = densify(SWITZERLAND, 2, true);
    const a = grade(stroke(sparse, true), SWITZERLAND).score;
    const b = grade(stroke(dense, true), SWITZERLAND).score;
    expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
  });
});

describe('grade — performance', () => {
  it('grades a detailed coastline against a long stroke inside a frame budget', () => {
    // Worst realistic MODE_COUNTRY round: a ~5000-vertex boundary against a
    // ~2000-point stroke. Grading runs once, on pointerup, but it must not
    // visibly stall the reveal animation.
    const truth = densify(SWITZERLAND, 0.2, true);
    const attempt = humanAttempt(SWITZERLAND, 12, 3, true);
    expect(truth.length).toBeGreaterThan(4000);

    const started = performance.now();
    const result = grade(stroke(attempt, true), truth);
    const elapsed = performance.now() - started;

    expect(result.score).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(150); // generous headroom over the ~50ms target
  });
});

describe('grade — scale independence', () => {
  it('gives a similar score for the same relative error at very different sizes', () => {
    // A 4%-of-diagonal wobble should feel the same on a small border and a huge
    // one; that is the entire reason tolerance is derived from the bbox.
    const big: Line = [
      [60, 50], [70, 52], [80, 51], [90, 53], [100, 50], [110, 48], [120, 50],
    ];
    const bigTolerance = toleranceForTruth(big);
    const smallTolerance = toleranceForTruth(FRANCE_GERMANY);
    expect(bigTolerance).toBeGreaterThan(smallTolerance * 5);

    const bigScore = grade(stroke(humanAttempt(big, bigTolerance * 0.6, 8)), big).score;
    const smallScore = grade(
      stroke(humanAttempt(FRANCE_GERMANY, smallTolerance * 0.6, 8)),
      FRANCE_GERMANY,
    ).score;
    expect(Math.abs(bigScore - smallScore)).toBeLessThan(15);
  });

  it('does not care how long the truth polyline is in vertices', () => {
    const coarse = FRANCE_GERMANY;
    const fine = densify(FRANCE_GERMANY, 1);
    expect(pathLengthKm(fine)).toBeCloseTo(pathLengthKm(coarse), 0);
    const attempt = humanAttempt(FRANCE_GERMANY, 10, 21);
    const a = grade(stroke(attempt), coarse).score;
    const b = grade(stroke(attempt), fine).score;
    expect(Math.abs(a - b)).toBeLessThanOrEqual(2);
  });
});
