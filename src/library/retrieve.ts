/** Three retrieval modes over the same chunks: keyword (BM25), vector (cosine), and hybrid (reciprocal-rank fusion). */
import { Bm25 } from "./bm25.js";
import type { Chunk } from "./chunk.js";
import { dot, type Embedder } from "./embed.js";

export type Mode = "keyword" | "vector" | "hybrid";
export type Hit = { chunk: Chunk; rank: number };

/** How many candidates each ranker contributes before fusion. */
const CANDIDATES = 30;
/** The usual RRF constant; larger values flatten the difference between ranks. */
const RRF_K = 60;

export function rrf(rankings: number[][], k = RRF_K): number[] {
  const score = new Map<number, number>();
  for (const ranking of rankings) ranking.forEach((id, i) => score.set(id, (score.get(id) ?? 0) + 1 / (k + i + 1)));
  return [...score.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([id]) => id);
}

export class Library {
  private readonly bm25: Bm25;

  constructor(
    readonly chunks: Chunk[],
    private readonly vectors: Float32Array[] | null,
    private readonly embed: Embedder | null,
  ) {
    this.bm25 = new Bm25(chunks.map((c) => `${c.section}. ${c.text}`));
  }

  /** True when vector search is available; without it every mode falls back to keyword search. */
  get hasVectors(): boolean {
    return !!this.vectors && !!this.embed;
  }

  get(id: string): Chunk | undefined {
    return this.chunks.find((c) => c.id === id);
  }

  private keywordRanking(query: string, k: number): number[] {
    return this.bm25.search(query, k).map((r) => r.index);
  }

  private vectorRanking(queryVector: Float32Array, k: number): number[] {
    return this.vectors!.map((v, index) => ({ index, score: dot(v, queryVector) }))
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, k)
      .map((r) => r.index);
  }

  /** `queryVector` lets a caller (the eval) pass a cached embedding instead of running the model. */
  async search(query: string, k: number, mode: Mode = "hybrid", queryVector?: Float32Array): Promise<Hit[]> {
    let ids: number[];
    if (mode === "keyword" || !this.hasVectors) {
      ids = this.keywordRanking(query, k);
    } else {
      const qv = queryVector ?? (await this.embed!([query]))[0]!;
      ids =
        mode === "vector"
          ? this.vectorRanking(qv, k)
          : rrf([this.keywordRanking(query, CANDIDATES), this.vectorRanking(qv, CANDIDATES)]).slice(0, k);
    }
    return ids.map((index, i) => ({ chunk: this.chunks[index]!, rank: i + 1 }));
  }
}
