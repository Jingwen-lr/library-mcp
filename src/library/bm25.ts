/** Okapi BM25 over an in-memory corpus. Small on purpose: no stemming, a short stop list. */
const STOP = new Set(
  "a an and are as at be by for from has have how in is it its of on or that the this to was what when where which who why will with do does should can i my you your".split(" "),
);

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+(?:[-'][a-z0-9]+)*/g) ?? []).filter((t) => !STOP.has(t) && t.length > 1);
}

export class Bm25 {
  private readonly docs: Map<string, number>[] = [];
  private readonly lengths: number[] = [];
  private readonly df = new Map<string, number>();
  private avgLen = 0;

  constructor(texts: string[], private readonly k1 = 1.2, private readonly b = 0.75) {
    for (const text of texts) {
      const tf = new Map<string, number>();
      const tokens = tokenize(text);
      for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
      this.docs.push(tf);
      this.lengths.push(tokens.length);
    }
    this.avgLen = this.lengths.reduce((a, b) => a + b, 0) / Math.max(1, this.lengths.length);
  }

  /** Indices of the top `k` documents with a positive score, best first. */
  search(query: string, k: number): { index: number; score: number }[] {
    const terms = [...new Set(tokenize(query))];
    const n = this.docs.length;
    const scored: { index: number; score: number }[] = [];
    for (let i = 0; i < n; i++) {
      const tf = this.docs[i]!;
      let score = 0;
      for (const t of terms) {
        const f = tf.get(t);
        if (!f) continue;
        const df = this.df.get(t)!;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        score += (idf * f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * this.lengths[i]!) / this.avgLen));
      }
      if (score > 0) scored.push({ index: i, score });
    }
    return scored.sort((a, b) => b.score - a.score || a.index - b.index).slice(0, k);
  }
}
