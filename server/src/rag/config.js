// RAG configuration. Every value comes from server/.env and has a safe default, so an
// existing .env without any RAG_* / EMBEDDING_* / QDRANT_* keys keeps working.
// Read lazily (ragConfig()) so tests can change process.env between runs.
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(here, '../..');
dotenv.config({ path: path.join(SERVER_ROOT, '.env') });

export const STRATEGIES = ['keyword', 'semantic', 'hybrid'];

// Who is asking decides which documents may be retrieved (metadata filter on access_level).
export const AUDIENCE_LEVELS = Object.freeze({
  customer: ['public'],
  employee: ['public', 'internal'],
  compliance: ['public', 'internal', 'restricted']
});

const num = (value, fallback) => {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

export function ragConfig(env = process.env) {
  const voyageKey = env.VOYAGE_API_KEY || '';
  const requested = String(env.EMBEDDING_PROVIDER || 'auto').toLowerCase();
  const provider = requested === 'auto' ? (voyageKey ? 'voyage' : 'local') : requested;
  if (!['local', 'voyage'].includes(provider)) throw new Error(`EMBEDDING_PROVIDER must be auto, local or voyage (got "${requested}")`);

  const chunkSize = num(env.RAG_CHUNK_SIZE, 700);
  const chunkOverlap = num(env.RAG_CHUNK_OVERLAP, 120);
  if (chunkSize < 200 || chunkSize > 4000) throw new Error('RAG_CHUNK_SIZE must be between 200 and 4000 characters');
  if (chunkOverlap < 0 || chunkOverlap >= chunkSize / 2) throw new Error('RAG_CHUNK_OVERLAP must be >= 0 and less than half of RAG_CHUNK_SIZE');

  const strategy = String(env.RAG_STRATEGY || 'keyword').toLowerCase();
  if (!STRATEGIES.includes(strategy)) throw new Error(`RAG_STRATEGY must be one of ${STRATEGIES.join(', ')}`);

  return {
    strategy,                                   // default retrieval strategy for the assistants
    chunkSize, chunkOverlap,                    // characters
    topK: num(env.RAG_TOP_K, 4),                // chunks returned to the caller / given to Claude
    candidates: num(env.RAG_CANDIDATES, 20),    // per-retriever candidate pool before fusion
    // Minimum cosine similarity for a semantic hit. Model-specific, calibrated on this corpus:
    // MiniLM gives on-topic paraphrases 0.42-0.75 and off-topic questions (pets, dress code, CEO) <= 0.35.
    // Voyage scores run on a different scale; re-calibrate (tests/rag) if you switch provider.
    minScore: num(env.RAG_MIN_SCORE, provider === 'voyage' ? 0.45 : 0.38),
    rrfK: num(env.RAG_RRF_K, 60),               // Reciprocal Rank Fusion constant
    provider,
    providerRequested: requested,
    localModel: env.EMBEDDING_LOCAL_MODEL || 'Xenova/all-MiniLM-L6-v2',
    modelCacheDir: env.EMBEDDING_CACHE_DIR || path.join(SERVER_ROOT, '.model-cache'),
    voyageKey,
    voyageModel: env.VOYAGE_MODEL || 'voyage-4-lite',
    voyageDimension: env.VOYAGE_OUTPUT_DIMENSION ? num(env.VOYAGE_OUTPUT_DIMENSION, null) : null,
    qdrantUrl: env.QDRANT_URL || 'http://127.0.0.1:6333',
    qdrantApiKey: env.QDRANT_API_KEY || undefined,
    collectionPrefix: env.QDRANT_COLLECTION_PREFIX || 'policy_chunks',
    autoIndex: String(env.RAG_AUTO_INDEX ?? 'true').toLowerCase() !== 'false',
    docsDir: path.join(SERVER_ROOT, 'rag-docs'),
    mcpDocsDir: path.join(SERVER_ROOT, 'mcp-docs')
  };
}

export class RagError extends Error {
  constructor(message, code = 'RAG_ERROR', status = 500) { super(message); this.code = code; this.status = status; }
}
