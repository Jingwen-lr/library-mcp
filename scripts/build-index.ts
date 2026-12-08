/** Rebuilds data/index from the corpus: chunks.json, embeddings.bin (Float32, row per chunk) and meta.json. */
import { readFileSync, writeFileSync } from "node:fs";
import { chunkPages, type Page } from "../src/library/chunk.js";
import { EMBED_DIM, EMBED_MODEL, localEmbedder } from "../src/library/embed.js";
import { CORPUS_FILE, INDEX_DIR, sha256, type IndexMeta } from "../src/library/store.js";

const pages = JSON.parse(readFileSync(CORPUS_FILE, "utf8")) as Page[];
const chunks = chunkPages(pages);
const chunksJson = JSON.stringify(chunks);
writeFileSync(INDEX_DIR + "chunks.json", chunksJson);

const vectors = await localEmbedder(chunks.map((c) => `${c.section}. ${c.text}`));
const flat = new Float32Array(chunks.length * EMBED_DIM);
vectors.forEach((v, i) => flat.set(v, i * EMBED_DIM));
writeFileSync(INDEX_DIR + "embeddings.bin", Buffer.from(flat.buffer));

const meta: IndexMeta = { model: EMBED_MODEL, dim: EMBED_DIM, chunks: chunks.length, chunksSha256: sha256(chunksJson) };
writeFileSync(INDEX_DIR + "meta.json", JSON.stringify(meta, null, 2) + "\n");
console.log(`indexed ${chunks.length} chunks from ${pages.length} pages`);
