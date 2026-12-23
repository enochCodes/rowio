import { env, pipeline } from "@huggingface/transformers";
import type { Embedder } from "../src/index.js";

/**
 * A small embedding model that runs on your computer, so text never leaves it.
 * The first use downloads about 23 MB from huggingface.co into .data/models.
 */
export async function localEmbedder(): Promise<Embedder> {
  env.cacheDir = ".data/models";
  const extract = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", {
    dtype: "q8",
    revision: "751bff37182d3f1213fa05d7196b954e230abad9",
  });
  return {
    dimensions: 384,
    embed: async (text) => (await extract(text, { pooling: "mean", normalize: true })).tolist()[0],
  };
}
