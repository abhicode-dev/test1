// REST API for the RAG pipeline (/api/rag/*). Answers still come from the existing
// /api/ai/chat endpoint; these routes cover what the chat endpoint can't: retrieval only
// (for retrieval tests), indexing, status, the document explorer and evaluation.
import { ragConfig, RagError } from './config.js';
import { retrieve } from './retriever.js';
import { syncIndex, indexState, currentCorpus } from './indexer.js';
import { getEmbedder } from './embeddings.js';
import * as store from './vectorStore.js';
import { ensureRagSchema, listRagQueries, listIndexRuns, logRagQuery } from './observability.js';
import { evaluateCase, evaluateSuite, loadGolden } from './evaluate.js';

const route = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(err => {
  if (err instanceof RagError || err.status) return res.status(err.status || 500).json({ detail: err.message, code: err.code });
  return next(err);
});

// The REST API has no user authentication, so it can only act as an employee or a customer.
// Restricted documents are reachable only through the Policy MCP server with an authenticated
// compliance principal.
const REST_AUDIENCES = ['employee', 'customer'];

export function mountRag(app) {
  app.get('/api/rag/status', route(async (req, res) => {
    const cfg = ragConfig();
    const corpus = currentCorpus(cfg);
    const qdrant = await store.health(cfg);
    const embedder = getEmbedder(cfg);
    const st = indexState();
    let collection = null;
    if (qdrant.ok && st.collection) collection = { name: st.collection, ...await store.collectionInfo(st.collection).catch(e => ({ error: e.message })) };
    res.json({
      ready: Boolean(qdrant.ok && st.indexedSignature === corpus.signature && collection?.points > 0),
      default_strategy: cfg.strategy,
      config: { chunk_size: cfg.chunkSize, chunk_overlap: cfg.chunkOverlap, top_k: cfg.topK, min_score: cfg.minScore, rrf_k: cfg.rrfK, candidates: cfg.candidates },
      embedding: { provider: embedder.provider, provider_setting: cfg.providerRequested, model: embedder.modelId, dimensions: embedder.dims },
      vector_db: { ...qdrant, collection },
      corpus: { documents: corpus.docs.length, chunks: corpus.chunks.length, duplicates_skipped: corpus.duplicates, in_sync: st.indexedSignature === corpus.signature },
      index: { running: st.running, last_run: st.lastRun }
    });
  }));

  app.get('/api/rag/documents', route(async (req, res) => {
    const corpus = currentCorpus();
    res.json({
      documents: corpus.docs.map(d => ({
        doc_id: d.doc_id, title: d.title, category: d.category, access_level: d.access_level, trust: d.trust, source: d.source,
        source_type: d.source_type, version: d.version, char_count: d.char_count,
        chunks: corpus.chunks.filter(c => c.doc_id === d.doc_id).map(c => ({ chunk_id: c.chunk_id, chunk_index: c.chunk_index, section: c.section, char_count: c.char_count, text: c.text }))
      }))
    });
  }));

  app.post('/api/rag/reindex', route(async (req, res) => {
    res.json(await syncIndex({ trigger: 'api', force: req.body?.force === true }));
  }));

  // Retrieval only (no LLM). Body: { question, strategy?, top_k?, min_score?, audience?, category? }
  app.post('/api/rag/search', route(async (req, res) => {
    const b = req.body || {};
    const audience = b.audience || 'employee';
    if (!REST_AUDIENCES.includes(audience)) throw new RagError(`audience must be one of ${REST_AUDIENCES.join(', ')} on the REST API (restricted documents need an authenticated MCP compliance principal)`, 'INVALID_AUDIENCE', 400);
    const r = await retrieve(b.question, {
      strategy: b.strategy, topK: b.top_k, minScore: b.min_score, audience,
      categories: b.category ? [String(b.category)] : [], allowDegrade: b.allow_degrade !== false
    });
    logRagQuery({ source: 'api_search', question: r.question, retrieval: r });
    res.json(r);
  }));

  app.get('/api/rag/golden', route(async (req, res) => res.json({ cases: loadGolden() })));

  // One question, end to end. Body: { question | case_id, strategy?, use_judge?, expected_* }
  app.post('/api/rag/evaluate', route(async (req, res) => {
    const b = req.body || {};
    const golden = b.case_id ? loadGolden().find(c => c.id === b.case_id) : null;
    if (b.case_id && !golden) throw new RagError(`Unknown case_id ${b.case_id}`, 'NOT_FOUND', 404);
    const tc = golden || {
      question: b.question, expected_doc_ids: b.expected_doc_ids ?? null, expected_facts: b.expected_facts || [],
      forbidden_facts: b.forbidden_facts || [], expected_answer: b.expected_answer || null, expect_declines: Boolean(b.expect_declines)
    };
    res.json(await evaluateCase(tc, { strategy: b.strategy, useJudge: b.use_judge !== false }));
  }));

  app.post('/api/rag/evaluate/suite', route(async (req, res) => {
    const b = req.body || {};
    res.json(await evaluateSuite({ strategy: b.strategy, useJudge: b.use_judge !== false, ids: b.case_ids }));
  }));

  app.get('/api/rag/queries', route(async (req, res) => res.json({ queries: await listRagQueries(req.query.limit) })));
  app.get('/api/rag/index-runs', route(async (req, res) => res.json({ runs: await listIndexRuns(req.query.limit) })));

  // Startup: create the observability tables, then sync the vector index in the background.
  // Failures (e.g. Qdrant not started) are logged; the app keeps working with keyword retrieval.
  ensureRagSchema().catch(e => console.warn(`[rag] could not create rag tables: ${e.message}`));
  const cfg = ragConfig();
  if (cfg.autoIndex) {
    syncIndex({ trigger: 'startup' }).catch(() => {
      console.warn('[rag] vector index not available yet. Semantic/hybrid retrieval will fall back to keyword until Qdrant is running (vector-db\\start-qdrant.ps1), then POST /api/rag/reindex or just ask a question.');
    });
  }
  console.log(`[rag] default strategy=${cfg.strategy}, embeddings=${cfg.provider}, qdrant=${cfg.qdrantUrl}`);
}
