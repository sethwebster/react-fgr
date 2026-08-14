// Statistics: medians, bootstrap CI of the median difference, Mann-Whitney U.

export function quantile(values, q) {
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export const median = (values) => quantile(values, 0.5);

/** Deterministic PRNG so a report is regenerable bit-for-bit from raw samples. */
function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bootstrap 95% CI of median(b) - median(a). */
export function bootstrapDiffCI(a, b, iterations = 5000, seed = 1) {
  const rand = mulberry32(seed);
  const diffs = new Array(iterations);
  for (let i = 0; i < iterations; i++) {
    const ra = a.map(() => a[(rand() * a.length) | 0]);
    const rb = b.map(() => b[(rand() * b.length) | 0]);
    diffs[i] = median(rb) - median(ra);
  }
  diffs.sort((x, y) => x - y);
  return { lo: diffs[Math.floor(iterations * 0.025)], hi: diffs[Math.ceil(iterations * 0.975) - 1] };
}

/** Two-sided Mann-Whitney U (normal approximation, tie-corrected). */
export function mannWhitney(a, b) {
  const all = [...a.map((v) => [v, 0]), ...b.map((v) => [v, 1])].sort((x, y) => x[0] - y[0]);
  const ranks = new Array(all.length);
  const tieGroups = [];
  for (let i = 0; i < all.length; ) {
    let j = i;
    while (j < all.length && all[j][0] === all[i][0]) j++;
    const rank = (i + j + 1) / 2;
    for (let k = i; k < j; k++) ranks[k] = rank;
    if (j - i > 1) tieGroups.push(j - i);
    i = j;
  }
  let rankSumA = 0;
  all.forEach(([, group], i) => {
    if (group === 0) rankSumA += ranks[i];
  });
  const n1 = a.length;
  const n2 = b.length;
  const u1 = rankSumA - (n1 * (n1 + 1)) / 2;
  const u = Math.min(u1, n1 * n2 - u1);
  const n = n1 + n2;
  const tieTerm = tieGroups.reduce((sum, t) => sum + (t ** 3 - t), 0);
  const sigma = Math.sqrt(((n1 * n2) / 12) * (n + 1 - tieTerm / (n * (n - 1))));
  if (sigma === 0) return { u, p: 1 };
  const z = Math.abs((u - (n1 * n2) / 2 + 0.5) / sigma);
  const p = 2 * (1 - normalCdf(z));
  return { u, p: Math.min(1, p) };
}

function normalCdf(z) {
  const t = 1 / (1 + 0.2316419 * z);
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  return 1 - d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
}

/**
 * Two-sided permutation test on the rank-sum statistic (exact-MW analogue that
 * handles ties and small n, where the normal approximation is unreliable).
 * Ranks are computed once on the pooled sample; each permutation is a seeded
 * shuffle of group assignment, so the p-value is deterministic.
 */
export function permutationP(a, b, iterations = 20000, seed = 7) {
  const pooled = [...a, ...b].sort((x, y) => x - y);
  const rankOf = new Map();
  for (let i = 0; i < pooled.length; ) {
    let j = i;
    while (j < pooled.length && pooled[j] === pooled[i]) j++;
    const rank = (i + j + 1) / 2;
    for (let k = i; k < j; k++) rankOf.set(pooled[k] + ":" + (k - i), rank); // tie-aware midranks
    i = j;
  }
  // midranks per value occurrence: rebuild rank array aligned with pooled order
  const ranks = [];
  {
    const seen = new Map();
    for (const v of [...a, ...b]) {
      const c = seen.get(v) ?? 0;
      seen.set(v, c + 1);
      ranks.push(rankOf.get(v + ":" + c) ?? rankOf.get(v + ":0"));
    }
  }
  const n1 = a.length;
  const n = ranks.length;
  const observed = Math.abs(ranks.slice(0, n1).reduce((s, r) => s + r, 0) - (n1 * (n + 1)) / 2);
  const rand = mulberry32(seed);
  const idx = ranks.map((_, i) => i);
  let extreme = 0;
  for (let it = 0; it < iterations; it++) {
    for (let i = n - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    let sum = 0;
    for (let k = 0; k < n1; k++) sum += ranks[idx[k]];
    if (Math.abs(sum - (n1 * (n + 1)) / 2) >= observed - 1e-9) extreme++;
  }
  return (extreme + 1) / (iterations + 1);
}

/** Holm step-down adjustment. Input raw p-values in test order; returns adjusted. */
export function holm(ps) {
  const order = ps.map((p, i) => [p, i]).sort((x, y) => x[0] - y[0]);
  const adjusted = new Array(ps.length);
  let running = 0;
  order.forEach(([p, i], rank) => {
    running = Math.max(running, Math.min(1, (ps.length - rank) * p));
    adjusted[i] = running;
  });
  return adjusted;
}

/** Full comparison of candidate vs baseline sample arrays (milliseconds). */
export function compare(baseline, candidate) {
  const ci = bootstrapDiffCI(baseline, candidate);
  const p = permutationP(baseline, candidate);
  return {
    baselineMedian: median(baseline),
    candidateMedian: median(candidate),
    ratio: median(candidate) / median(baseline),
    diffCI: ci,
    p,
  };
}

/**
 * Family-wise comparisons for a whole run: one comparison per op, Holm-adjusted
 * across the family. `significant` requires adjusted p < alpha AND the CI of
 * the median difference to exclude zero.
 */
export function opComparisons(timed, baselineKey, candidateKey, alpha = 0.01) {
  const ops = Object.keys(timed);
  const results = ops.map((op) => {
    const ms = (k) => timed[op][k].map((s) => s.ms);
    return { op, ...compare(ms(baselineKey), ms(candidateKey)) };
  });
  const adjusted = holm(results.map((r) => r.p));
  results.forEach((r, i) => {
    r.pAdj = adjusted[i];
    r.significant = r.pAdj < alpha && (r.diffCI.hi < 0 || r.diffCI.lo > 0);
  });
  return results;
}
