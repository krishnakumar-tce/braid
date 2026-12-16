export const EMBEDDING_DIMS = 384;

export interface Embedder {
  readonly dims: number;
  readonly kind: 'onnx' | 'hash';
  embed(text: string): Promise<Float32Array>;
  embedBatch(texts: string[]): Promise<Float32Array[]>;
}

function l2Normalize(vec: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm > 1e-12) {
    for (let i = 0; i < vec.length; i += 1) {
      vec[i] /= norm;
    }
  }
  return vec;
}

function fnv1a(str: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Deterministic 384-dim feature-hashing embedder (zero external downloads).
 * Used in unit tests and as an automatic offline fallback if ONNX cannot load.
 */
export class HashEmbedder implements Embedder {
  readonly dims = EMBEDDING_DIMS;
  readonly kind = 'hash' as const;

  async embed(text: string): Promise<Float32Array> {
    const vec = new Float32Array(this.dims);
    const normalized = text
      .toLowerCase()
      .replace(/[^a-z0-9_\-/\s]+/g, ' ')
      .trim();

    if (!normalized) {
      vec[0] = 1;
      return vec;
    }

    const tokens = normalized.split(/\s+/).filter(Boolean);
    for (const token of tokens) {
      const h = fnv1a(token);
      const idx = h % this.dims;
      const sign = (h & 1) === 0 ? 1 : -1;
      vec[idx] += sign * 2.0;

      // Add character trigrams for morphological/substring similarity
      if (token.length >= 4) {
        const padded = `_${token}_`;
        for (let i = 0; i <= padded.length - 3; i += 1) {
          const tri = padded.slice(i, i + 3);
          const th = fnv1a(tri);
          vec[th % this.dims] += ((th & 1) === 0 ? 1 : -1) * 0.5;
        }
      }
    }

    return l2Normalize(vec);
  }

  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return Promise.all(texts.map((t) => this.embed(t)));
  }
}

type FeatureExtractionPipeline = (
  input: string | string[],
  options?: { pooling?: string; normalize?: boolean },
) => Promise<{ data: Float32Array; dims: number[] }>;

/**
 * Local in-process ONNX embedder using Xenova/bge-small-en-v1.5 (384 dims, CPU).
 * Lazily initializes on first embed call and gracefully falls back to HashEmbedder
 * if offline and model files are not yet cached.
 */
export class OnnxEmbedder implements Embedder {
  readonly dims = EMBEDDING_DIMS;
  readonly kind = 'onnx' as const;
  private pipelinePromise: Promise<FeatureExtractionPipeline | null> | null = null;
  private fallback = new HashEmbedder();
  private warnedFallback = false;

  constructor(
    private readonly cacheDir: string,
    private readonly modelId = 'Xenova/bge-small-en-v1.5',
  ) {}

  private async getPipeline(): Promise<FeatureExtractionPipeline | null> {
    if (!this.pipelinePromise) {
      this.pipelinePromise = (async () => {
        try {
          const transformers = await import('@huggingface/transformers');
          transformers.env.cacheDir = this.cacheDir;
          transformers.env.allowLocalModels = true;
          const extractor = await transformers.pipeline('feature-extraction', this.modelId, {
            dtype: 'q8',
          });
          return extractor as unknown as FeatureExtractionPipeline;
        } catch (err) {
          if (!this.warnedFallback) {
            this.warnedFallback = true;
            const message = err instanceof Error ? err.message : String(err);
            console.warn(
              `[braid] ONNX embedder unavailable (${message}); falling back to deterministic local hash embedder.`,
            );
          }
          return null;
        }
      })();
    }
    return this.pipelinePromise;
  }

  async embed(text: string): Promise<Float32Array> {
    const pipe = await this.getPipeline();
    if (!pipe) return this.fallback.embed(text);

    const clipped = text.slice(0, 2000) || ' ';
    const out = await pipe(clipped, { pooling: 'mean', normalize: true });
    const slice = out.data.slice(0, this.dims);
    return l2Normalize(new Float32Array(slice));
  }

  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    const pipe = await this.getPipeline();
    if (!pipe) return this.fallback.embedBatch(texts);

    const results: Float32Array[] = [];
    for (const text of texts) {
      results.push(await this.embed(text));
    }
    return results;
  }
}

export function createEmbedder(options: { kind: 'onnx' | 'hash'; cacheDir: string }): Embedder {
  if (options.kind === 'hash') {
    return new HashEmbedder();
  }
  return new OnnxEmbedder(options.cacheDir);
}
