import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { firstHitRank, score, type Case } from "../evals/metrics.js";
import { Bm25, tokenize } from "../src/library/bm25.js";
import { chunkPages, cleanPage, sectionOf } from "../src/library/chunk.js";
import { EMBED_MODEL } from "../src/library/embed.js";
import { Library, rrf } from "../src/library/retrieve.js";
import { loadLibrary, sha256 } from "../src/library/store.js";

describe("chunking", () => {
  it("reads the section from either header order and ignores page labels", () => {
    expect(sectionOf("Dietary Guidelines for Americans, 2020-2025 | Chapter 4: Adults | Page 95 \nBody")).toBe("Chapter 4: Adults");
    expect(sectionOf("Page 94 | Dietary Guidelines for Americans, 2020-2025 | Chapter 4: Adults\nBody")).toBe("Chapter 4: Adults");
    expect(sectionOf("Page i | Dietary Guidelines for Americans, 2020-2025\nBody")).toBeNull();
  });

  it("removes the running header and re-joins hyphenated words", () => {
    expect(cleanPage("Dietary Guidelines for Americans, 2020-2025 | Intro | Page 1\nnutrient-\ndense foods\nare good.")).toBe("nutrientdense foods are good.");
  });

  it("splits on sentences, overlaps by one sentence and carries the section forward", () => {
    const sentence = (n: number) => `Sentence number ${n} says something about food and health that is fairly long. `;
    const body = Array.from({ length: 12 }, (_, i) => sentence(i)).join("");
    const chunks = chunkPages([
      { page: 1, text: "Dietary Guidelines for Americans, 2020-2025 | Chapter 1 | Page 1\n" + body },
      { page: 2, text: body },
    ], 300);
    expect(chunks.length).toBeGreaterThan(4);
    expect(chunks.every((c) => c.section === "Chapter 1")).toBe(true);
    expect(chunks[1]!.text.startsWith(chunks[0]!.text.match(/Sentence number \d+[^.]+\.$/)![0])).toBe(true);
    expect(chunks.find((c) => c.page === 2)!.id).toBe("p2-0");
  });
});

describe("ranking", () => {
  it("tokenizes without stop words", () => {
    expect(tokenize("What is the low-fat option?")).toEqual(["low-fat", "option"]);
  });

  it("BM25 ranks the document with the rare query term first and skips non-matching documents", () => {
    const bm25 = new Bm25(["milk milk milk and cheese", "cassava is a starchy vegetable", "milk for infants"]);
    expect(bm25.search("cassava vegetable", 3).map((r) => r.index)).toEqual([1]);
    expect(bm25.search("infants milk", 3)[0]!.index).toBe(2);
  });

  it("RRF rewards agreement between rankers", () => {
    expect(rrf([[1, 2], [2, 3]])).toEqual([2, 1, 3]);
    expect(rrf([[5, 1], [1, 9]])[0]).toBe(1);
  });

  it("falls back to keyword search when there are no vectors", async () => {
    const lib = new Library([{ id: "p1-0", page: 1, section: "S", text: "cassava root" }], null, null);
    expect(lib.hasVectors).toBe(false);
    expect((await lib.search("cassava", 3, "hybrid")).map((h) => h.chunk.id)).toEqual(["p1-0"]);
  });
});

describe("eval metrics", () => {
  it("finds the first rank containing a gold phrase and aggregates", () => {
    expect(firstHitRank(["a", "the gold phrase here", "gold phrase"], ["gold phrase"])).toBe(2);
    expect(firstHitRank(["a"], ["b"])).toBe(0);
    expect(score([1, 3, 0, 5])).toEqual({ n: 4, recallAt1: 0.25, recallAt3: 0.5, recallAt5: 0.75, mrr: (1 + 1 / 3 + 1 / 5) / 4 });
  });
});

describe("committed index and golden set", () => {
  const library = loadLibrary(null);
  const cases = JSON.parse(readFileSync(new URL("../evals/golden.json", import.meta.url), "utf8")) as Case[];

  it("has embeddings that match the committed chunks", () => {
    const meta = JSON.parse(readFileSync(new URL("../data/index/meta.json", import.meta.url), "utf8"));
    expect(meta.model).toBe(EMBED_MODEL);
    expect(meta.chunksSha256).toBe(sha256(readFileSync(new URL("../data/index/chunks.json", import.meta.url), "utf8")));
    expect(meta.chunks).toBe(library.chunks.length);
  });

  it("every golden question has a gold phrase that exists in the corpus and a cached embedding", () => {
    const cache = JSON.parse(readFileSync(new URL("../evals/query-embeddings.json", import.meta.url), "utf8"));
    for (const c of cases) {
      expect(library.chunks.some((ch) => c.gold.some((g) => ch.text.includes(g))), c.q).toBe(true);
      expect(cache[sha256(`${EMBED_MODEL}\n${c.q}`).slice(0, 16)], c.q).toHaveLength(384);
    }
    expect(new Set(cases.map((c) => c.q)).size).toBe(cases.length);
  });
});
