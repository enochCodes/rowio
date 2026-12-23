export interface Embedder {
  dimensions: number;
  embed(text: string): Promise<number[]>;
}

/**
 * Offline stand-in for development and tests. It matches shared words and word
 * fragments, NOT meaning: "sofa" will not find "couch". Use a real embedding
 * model in production by implementing `Embedder`.
 */
export function devEmbedder(dimensions = 512): Embedder {
  const hash = (s: string) => {
    let h = 2166136261;
    for (const c of s) h = Math.imul(h ^ c.codePointAt(0)!, 16777619);
    return (h >>> 0) % dimensions;
  };
  return {
    dimensions,
    async embed(text) {
      const v = new Array<number>(dimensions).fill(0);
      for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
        v[hash(word)]! += 1;
        for (let i = 0; i + 4 <= word.length; i++) v[hash("#" + word.slice(i, i + 4))]! += 0.4;
      }
      const norm = Math.hypot(...v);
      // Cosine distance is undefined for a zero vector.
      if (norm === 0) return v.map((_, i) => (i === 0 ? 1 : 0));
      return v.map((x) => x / norm);
    },
  };
}

export interface HttpEmbedderOptions {
  /** Full URL, such as https://api.openai.com/v1/embeddings */
  url: string;
  model: string;
  dimensions: number;
  apiKey?: string;
  timeoutMs?: number;
}

/** Any service with an OpenAI-compatible embeddings endpoint, hosted or local. */
export function httpEmbedder(options: HttpEmbedderOptions): Embedder {
  const { url, model, dimensions, apiKey, timeoutMs = 10_000 } = options;
  return {
    dimensions,
    async embed(text) {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(apiKey && { authorization: `Bearer ${apiKey}` }) },
        // Some services reject empty text.
        body: JSON.stringify({ model, input: text || " " }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) throw new Error(`Embedding request failed with status ${response.status}`);
      const body = (await response.json()) as { data?: { embedding?: number[] }[] };
      const vector = body.data?.[0]?.embedding;
      if (vector?.length !== dimensions) {
        throw new Error(`Expected ${dimensions} dimensions from "${model}", got ${vector?.length ?? "none"}`);
      }
      return vector;
    },
  };
}
