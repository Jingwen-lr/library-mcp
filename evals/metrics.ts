/** Scoring for a ranked retrieval run. A case is a hit at rank r when the r-th chunk contains any gold phrase. */
export type Case = { q: string; gold: string[] };
export type Scores = { n: number; recallAt1: number; recallAt3: number; recallAt5: number; mrr: number };

/** 1-based rank of the first text containing a gold phrase, or 0 when none does. */
export function firstHitRank(texts: string[], gold: string[]): number {
  return texts.findIndex((t) => gold.some((g) => t.includes(g))) + 1;
}

export function score(ranks: number[]): Scores {
  const n = ranks.length;
  const at = (k: number) => ranks.filter((r) => r > 0 && r <= k).length / n;
  return {
    n,
    recallAt1: at(1),
    recallAt3: at(3),
    recallAt5: at(5),
    mrr: ranks.reduce((s, r) => s + (r > 0 ? 1 / r : 0), 0) / n,
  };
}
