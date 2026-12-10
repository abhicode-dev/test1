// Qdrant vector store (standalone qdrant.exe on 127.0.0.1:6333, talked to over its REST API).
//
// What a vector database adds over a normal table: it stores vectors next to a JSON "payload"
// (our chunk metadata) and answers "which stored vectors are closest to this query vector?" quickly,
// using an HNSW graph index instead of comparing against every row, while applying payload filters
// (access_level, category, doc_id) inside the search itself.
//
// One collection per embedding model + dimension (e.g. northstar_policy_chunks__local_xenova_all_minilm_l6_v2_384).
// Vectors from different models live in different spaces and must never be compared, so switching
// EMBEDDING_PROVIDER creates/uses a separate collection instead of mixing them.
import { QdrantClient } from '@qdrant/js-client-rest';
import { sha256 } from './documents.js';
import { ragConfig, RagError } from './config.js';

let client = null; let clientKey = '';
function qdrant(cfg = ragConfig()) {
  const key = `${cfg.qdrantUrl}|${cfg.qdrantApiKey || ''}`;
  if (!client || clientKey !== key) {
    client = new QdrantClient({ url: cfg.qdrantUrl, apiKey: cfg.qdrantApiKey, checkCompatibility: false, timeout: 15_000 });
    clientKey = key;
  }
  return client;
}

/** Qdrant point ids must be unsigned ints or UUIDs: derive a stable UUID from the chunk id. */
export function pointId(chunkId) {
  const h = sha256(chunkId);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

// Kept short on purpose: the name becomes a folder inside Qdrant's storage (Windows path limit).
export function collectionName(modelId, dims, cfg = ragConfig()) {
  const [provider, ...rest] = modelId.toLowerCase().split('/');
  const model = rest.join('/').split('/').pop().replace(/[^a-z0-9]+/g, '_').slice(0, 24);
  return `${cfg.collectionPrefix}_${provider}_${model}_${dims}`;
}

function wrap(e, action, cfg = ragConfig()) {
  if (e instanceof RagError) return e;
  const refused = /ECONNREFUSED|fetch failed|ENOTFOUND|timeout/i.test(`${e?.message} ${e?.cause?.code || ''}`);
  return new RagError(
    refused ? `Qdrant is not reachable at ${cfg.qdrantUrl} (${action}). Start it with: powershell -ExecutionPolicy Bypass -File vector-db\\start-qdrant.ps1`
      : `Qdrant ${action} failed: ${e?.data?.status?.error || e?.message || e}`,
    refused ? 'VECTOR_DB_UNAVAILABLE' : 'VECTOR_DB_ERROR', 503);
}

export async function health(cfg = ragConfig()) {
  try {
    const res = await fetch(`${cfg.qdrantUrl}/`, { headers: cfg.qdrantApiKey ? { 'api-key': cfg.qdrantApiKey } : {}, signal: AbortSignal.timeout(3000) });
    const info = await res.json();
    return { ok: res.ok, url: cfg.qdrantUrl, version: info.version };
  } catch (e) {
    return { ok: false, url: cfg.qdrantUrl, error: wrap(e, 'health check', cfg).message };
  }
}

export async function ensureCollection(name, dims) {
  try {
    const q = qdrant();
    const { exists } = await q.collectionExists(name);
    if (!exists) {
      // Small write-ahead log: the corpus is tens of chunks, the 32 MB default only wastes disk.
      await q.createCollection(name, { vectors: { size: dims, distance: 'Cosine' }, wal_config: { wal_capacity_mb: 4 } });
      // Payload indexes make metadata filters fast (and are required for filtering at scale).
      for (const field of ['access_level', 'category', 'doc_id', 'trust']) {
        await q.createPayloadIndex(name, { field_name: field, field_schema: 'keyword', wait: true });
      }
      console.log(`[rag] created Qdrant collection ${name} (${dims} dims, cosine)`);
    }
  } catch (e) { throw wrap(e, `ensure collection ${name}`); }
}

export async function collectionInfo(name) {
  try {
    const q = qdrant();
    const { exists } = await q.collectionExists(name);
    if (!exists) return { exists: false, points: 0 };
    const info = await q.getCollection(name);
    return { exists: true, points: info.points_count ?? 0, status: info.status, dims: info.config?.params?.vectors?.size, distance: info.config?.params?.vectors?.distance };
  } catch (e) { throw wrap(e, `read collection ${name}`); }
}

/** Map of pointId -> { chunk_id, content_hash } for every stored chunk (payload only, no vectors). */
export async function listStored(name) {
  try {
    const out = new Map();
    let offset;
    do {
      const page = await qdrant().scroll(name, { limit: 256, offset, with_payload: ['chunk_id', 'content_hash', 'doc_id'], with_vector: false });
      for (const p of page.points) out.set(String(p.id), p.payload);
      offset = page.next_page_offset ?? undefined;
    } while (offset !== undefined && offset !== null);
    return out;
  } catch (e) { throw wrap(e, `scroll ${name}`); }
}

export async function upsertChunks(name, chunks, vectors, extraPayload = {}) {
  if (!chunks.length) return;
  try {
    for (let i = 0; i < chunks.length; i += 128) {
      await qdrant().upsert(name, {
        wait: true,
        points: chunks.slice(i, i + 128).map((c, j) => ({
          id: pointId(c.chunk_id), vector: vectors[i + j], payload: { ...c, ...extraPayload }
        }))
      });
    }
  } catch (e) { throw wrap(e, `upsert into ${name}`); }
}

export async function deletePoints(name, ids) {
  if (!ids.length) return;
  try { await qdrant().delete(name, { wait: true, points: ids }); } catch (e) { throw wrap(e, `delete from ${name}`); }
}

/** Build a Qdrant filter from metadata constraints. */
export function buildFilter({ accessLevels, categories, docIds } = {}) {
  const must = [];
  if (accessLevels?.length) must.push({ key: 'access_level', match: { any: accessLevels } });
  if (categories?.length) must.push({ key: 'category', match: { any: categories } });
  if (docIds?.length) must.push({ key: 'doc_id', match: { any: docIds } });
  return must.length ? { must } : undefined;
}

/** k-nearest-neighbour search: returns [{ score (cosine), payload }] best first. */
export async function searchVectors(name, vector, { limit, filter }) {
  try {
    const res = await qdrant().query(name, { query: vector, limit, filter, with_payload: true, with_vector: false });
    return res.points.map(p => ({ score: p.score, payload: p.payload }));
  } catch (e) { throw wrap(e, `search ${name}`); }
}
