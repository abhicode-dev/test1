// Embedding generation with a dedicated embedding model (never the Claude chat API).
//
// An embedding model reads a text and outputs a fixed-length list of numbers (a vector), e.g. 384
// numbers for all-MiniLM-L6-v2. The model was trained so that texts with similar MEANING land close
// together (small angle between vectors) even when they share no words:
//   "Can a loan be approved automatically?"  ~  "No loan is approved ... automatically. Every credit
//   decision is made by an authorised human underwriter."
// We normalise vectors to length 1, so cosine similarity = dot product, in [-1, 1].
//
// Providers (EMBEDDING_PROVIDER = auto | local | voyage):
//   local  - @huggingface/transformers runs an ONNX sentence-transformer on this machine (no key,
//            no data leaves the machine; the model is downloaded once from Hugging Face).
//   voyage - Voyage AI REST API (the embedding provider Anthropic's docs point to). Needs VOYAGE_API_KEY.
//            Distinguishes input_type "document" vs "query", which improves retrieval.
//   auto   - voyage when VOYAGE_API_KEY is set, otherwise local.
import { ragConfig, RagError } from './config.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

class LocalEmbedder {
  constructor(cfg) {
    this.provider = 'local';
    this.model = cfg.localModel;
    this.modelId = `local/${cfg.localModel}`;
    this.cacheDir = cfg.modelCacheDir;
    this.dims = null;
    this.extractor = null;
    this.loading = null;
  }

  async load() {
    if (this.extractor) return this.extractor;
    this.loading ??= (async () => {
      const t = performance.now();
      const { pipeline, env } = await import('@huggingface/transformers');
      env.cacheDir = this.cacheDir;
      try {
        this.extractor = await pipeline('feature-extraction', this.model, { dtype: 'fp32' });
      } catch (e) {
        this.loading = null;
        throw new RagError(`Could not load local embedding model ${this.model}: ${e.message}. The first run downloads it from huggingface.co into ${this.cacheDir}.`, 'EMBEDDING_MODEL_LOAD_FAILED', 503);
      }
      console.log(`[rag] local embedding model ${this.model} loaded in ${Math.round(performance.now() - t)} ms`);
      return this.extractor;
    })();
    return this.loading;
  }

  async embed(texts /* , kind */) {
    const extractor = await this.load();
    const vectors = [];
    for (let i = 0; i < texts.length; i += 16) {
      const out = await extractor(texts.slice(i, i + 16), { pooling: 'mean', normalize: true });
      vectors.push(...out.tolist());
    }
    this.dims = vectors[0]?.length ?? this.dims;
    return vectors;
  }

  async dimensions() {
    if (!this.dims) await this.embed(['dimension probe']);
    return this.dims;
  }
}

class VoyageEmbedder {
  constructor(cfg) {
    if (!cfg.voyageKey) throw new RagError('EMBEDDING_PROVIDER=voyage needs VOYAGE_API_KEY in server/.env', 'EMBEDDING_NOT_CONFIGURED', 503);
    this.provider = 'voyage';
    this.model = cfg.voyageModel;
    this.outputDimension = cfg.voyageDimension;
    this.modelId = `voyage/${cfg.voyageModel}${cfg.voyageDimension ? `@${cfg.voyageDimension}` : ''}`;
    this.key = cfg.voyageKey;
    this.dims = cfg.voyageDimension || null;
  }

  async request(texts, kind, attempt = 1) {
    const body = { input: texts, model: this.model, input_type: kind === 'query' ? 'query' : 'document' };
    if (this.outputDimension) body.output_dimension = this.outputDimension;
    let res;
    try {
      res = await fetch('https://api.voyageai.com/v1/embeddings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000)
      });
    } catch (e) {
      if (attempt < 4) { await sleep(500 * 2 ** (attempt - 1) + Math.random() * 200); return this.request(texts, kind, attempt + 1); }
      throw new RagError(`Voyage AI unreachable after ${attempt} attempts: ${e.message}`, 'EMBEDDING_UNAVAILABLE', 503);
    }
    if (res.status === 429 || res.status >= 500) {
      if (attempt < 4) {
        const retryAfter = Number(res.headers.get('retry-after')) * 1000;
        await sleep(retryAfter || 500 * 2 ** (attempt - 1) + Math.random() * 200);
        return this.request(texts, kind, attempt + 1);
      }
      throw new RagError(`Voyage AI returned HTTP ${res.status} after ${attempt} attempts`, 'EMBEDDING_UNAVAILABLE', 503);
    }
    if (!res.ok) {
      // 400/401/403: retrying will not help. The key is never included in the message.
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      throw new RagError(`Voyage AI rejected the request (HTTP ${res.status}): ${detail}`, res.status === 401 || res.status === 403 ? 'EMBEDDING_AUTH_FAILED' : 'EMBEDDING_REQUEST_INVALID', 502);
    }
    const json = await res.json();
    return json.data.sort((a, b) => a.index - b.index).map(d => d.embedding);
  }

  async embed(texts, kind = 'document') {
    const vectors = [];
    for (let i = 0; i < texts.length; i += 64) vectors.push(...await this.request(texts.slice(i, i + 64), kind));
    this.dims = vectors[0]?.length ?? this.dims;
    return vectors;
  }

  async dimensions() {
    if (!this.dims) await this.embed(['dimension probe'], 'query');
    return this.dims;
  }
}

let cached = null;
/** The configured embedder (singleton per provider/model, so the local model loads only once). */
export function getEmbedder(cfg = ragConfig()) {
  const key = cfg.provider === 'voyage' ? `voyage/${cfg.voyageModel}/${cfg.voyageDimension}` : `local/${cfg.localModel}`;
  if (cached?.key !== key) cached = { key, embedder: cfg.provider === 'voyage' ? new VoyageEmbedder(cfg) : new LocalEmbedder(cfg) };
  return cached.embedder;
}

export const embedQuery = async (text, cfg) => (await getEmbedder(cfg).embed([text], 'query'))[0];
