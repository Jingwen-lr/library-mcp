/** Loads the committed index (chunks + embeddings) from data/index. */
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Chunk } from "./chunk.js";
import { EMBED_DIM, EMBED_MODEL, localEmbedder, type Embedder } from "./embed.js";
import { Library } from "./retrieve.js";

export const INDEX_DIR = fileURLToPath(new URL("../../data/index/", import.meta.url));
export const CORPUS_FILE = fileURLToPath(new URL("../../data/corpus/dga-2020-2025.pages.json", import.meta.url));

export type IndexMeta = { model: string; dim: number; chunks: number; chunksSha256: string };

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function decodeVectors(buf: Buffer, dim = EMBED_DIM): Float32Array[] {
  const all = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const out: Float32Array[] = [];
  for (let i = 0; i < all.length; i += dim) out.push(all.slice(i, i + dim));
  return out;
}

/** Vectors are used only if they were built from exactly these chunks with the current model. */
export function loadLibrary(embed: Embedder | null = localEmbedder, dir = INDEX_DIR): Library {
  const chunksJson = readFileSync(dir + "chunks.json", "utf8");
  const chunks = JSON.parse(chunksJson) as Chunk[];
  let vectors: Float32Array[] | null = null;
  if (existsSync(dir + "embeddings.bin") && existsSync(dir + "meta.json")) {
    const meta = JSON.parse(readFileSync(dir + "meta.json", "utf8")) as IndexMeta;
    if (meta.model === EMBED_MODEL && meta.chunksSha256 === sha256(chunksJson)) {
      vectors = decodeVectors(readFileSync(dir + "embeddings.bin"), meta.dim);
      if (vectors.length !== chunks.length) vectors = null;
    }
  }
  return new Library(chunks, vectors, embed);
}
