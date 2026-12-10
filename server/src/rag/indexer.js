// Indexing pipeline: documents -> text -> chunks -> embeddings -> Qdrant.
//
// Incremental: chunk ids are content-addressed (chunker.js), so a sync
//   * embeds only chunks whose id is not yet in Qdrant  (new or changed text),
//   * deletes points whose chunk no longer exists       (edited or removed text),
//   * leaves everything else alone                       (no repeated embedding cost).
// A policy revision published at runtime (policyLibrary.publishPolicyRevision) changes the corpus
// signature, and the next retrieval re-syncs before searching, so answers never use stale text.
import { ragConfig, RagError } from './config.js';
import { loadDocuments, corpusSignature } from './documents.js';
import { chunkCorpus } from './chunker.js';
import { getEmbedder } from './embeddings.js';
import { buildBm25 } from './keyword.js';
import * as store from './vectorStore.js';
import { logIndexRun } from './observability.js';

// ---------------------------------------------------------------- in-memory corpus (for BM25 + status)
let corpusCache = null;
/** Current documents + chunks + BM25 index. Rebuilt only when the corpus signature changes. */
export function currentCorpus(cfg = ragConfig()) {
  const docs = loadDocuments(cfg);
  const signature = `${corpusSignature(docs)}|${cfg.chunkSize}|${cfg.chunkOverlap}`;
  if (corpusCache?.signature !== signature) {
    const { chunks, duplicates } = chunkCorpus(docs, { chunkSize: cfg.chunkSize, chunkOverlap: cfg.chunkOverlap });
    corpusCache = { signature, docs, chunks, duplicates, bm25: buildBm25(chunks), byId: new Map(chunks.map(c => [c.chunk_id, c])) };
  }
  return corpusCache;
}

// ---------------------------------------------------------------- vector index sync
const state = { indexedSignature: null, collection: null, lastRun: null, running: null };

export function indexState() { return { ...state, running: Boolean(state.running) }; }

/**
 * Bring Qdrant in line with the current documents.
 * @param {{trigger?:string, force?:boolean}} opts force=true re-embeds every chunk.
 */
export function syncIndex({ trigger = 'manual', force = false } = {}) {
  if (state.running) return state.running; // one sync at a time; concurrent callers share it
  state.running = (async () => {
    await null; // run the body after state.running is assigned, even if it fails synchronously
    const started = performance.now();
    const cfg = ragConfig();
    const run = { trigger, status: 'OK' };
    try {
      const corpus = currentCorpus(cfg);
      const embedder = getEmbedder(cfg);
      const dims = await embedder.dimensions();
      const collection = store.collectionName(embedder.modelId, dims, cfg);
      Object.assign(run, { collection, embedding_model: embedder.modelId, dimensions: dims, documents: corpus.docs.length, chunks: corpus.chunks.length, duplicates_skipped: corpus.duplicates });

      await store.ensureCollection(collection, dims);
      const stored = await store.listStored(collection);
      const wanted = new Map(corpus.chunks.map(c => [store.pointId(c.chunk_id), c]));
      const toEmbed = force ? corpus.chunks : corpus.chunks.filter(c => !stored.has(store.pointId(c.chunk_id)));
      const toDelete = [...stored.keys()].filter(id => !wanted.has(id));

      if (toEmbed.length) {
        const vectors = await embedder.embed(toEmbed.map(c => c.embed_text), 'document');
        if (vectors.length !== toEmbed.length || vectors.some(v => v.length !== dims)) throw new RagError('Embedding provider returned an unexpected number or size of vectors', 'EMBEDDING_SHAPE_MISMATCH');
        await store.upsertChunks(collection, toEmbed, vectors, { embedding_model: embedder.modelId, dimensions: dims, indexed_at: new Date().toISOString() });
      }
      await store.deletePoints(collection, toDelete);

      Object.assign(run, { embedded: toEmbed.length, unchanged: corpus.chunks.length - toEmbed.length, deleted: toDelete.length });
      state.indexedSignature = corpus.signature;
      state.collection = collection;
      if (toEmbed.length || toDelete.length || trigger !== 'auto') {
        console.log(`[rag] index sync (${trigger}): ${corpus.docs.length} docs, ${corpus.chunks.length} chunks, embedded ${toEmbed.length}, unchanged ${run.unchanged}, deleted ${toDelete.length} -> ${collection}`);
      }
    } catch (e) {
      Object.assign(run, { status: 'FAILED', error: e.message });
      console.warn(`[rag] index sync (${trigger}) failed: ${e.message}`);
      throw e;
    } finally {
      run.duration_ms = Math.round(performance.now() - started);
      state.lastRun = { ...run, at: new Date().toISOString() };
      state.running = null;
      if (run.status === 'FAILED' || run.embedded || run.deleted || trigger !== 'auto') logIndexRun(run);
    }
    return state.lastRun;
  })();
  return state.running;
}

/** Called before every semantic search: re-sync if any document changed since the last sync. */
export async function ensureFresh() {
  const corpus = currentCorpus();
  if (state.indexedSignature !== corpus.signature) await syncIndex({ trigger: 'auto' });
  return { corpus, collection: state.collection };
}
