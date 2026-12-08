/** Local sentence embeddings (no API key): all-MiniLM-L6-v2 through transformers.js, 384 dimensions, unit length. */
export const EMBED_MODEL = "Xenova/all-MiniLM-L6-v2";
export const EMBED_DIM = 384;

export type Embedder = (texts: string[]) => Promise<Float32Array[]>;

type Extractor = (texts: string[], opts: { pooling: "mean"; normalize: boolean }) => Promise<{ data: Float32Array }>;
let pipe: Promise<Extractor> | null = null;

export const localEmbedder: Embedder = async (texts) => {
  pipe ??= import("@huggingface/transformers").then(
    async (m) => (await m.pipeline("feature-extraction", EMBED_MODEL)) as unknown as Extractor,
  );
  const extractor = await pipe;
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += 16) {
    const batch = texts.slice(i, i + 16);
    const { data } = await extractor(batch, { pooling: "mean", normalize: true });
    for (let j = 0; j < batch.length; j++) out.push(data.slice(j * EMBED_DIM, (j + 1) * EMBED_DIM));
  }
  return out;
};

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}
