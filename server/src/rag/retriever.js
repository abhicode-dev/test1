// Retrieval: question -> the most relevant policy chunks, with scores and source references.
//
//   keyword  : BM25 over chunks (no embeddings, no Qdrant).
//   semantic : embed the question with the SAME model used for the chunks, ask Qdrant for the
//              nearest chunk vectors (cosine), keep those above RAG_MIN_SCORE.
//   hybrid   : run both, apply a relevance gate to each list, merge with Reciprocal Rank Fusion.
//
// Relevance gates (what lets the system say "not covered" instead of returning junk):
//   semantic hit  -> cosine >= minScore
//   keyword hit   -> matches at least 2 distinct query terms (or every term of a 1-term query)
// Everything returned is filtered by access level BEFORE ranking (inside Qdrant for vectors).
//
// Failure handling: if the embedding model or Qdrant is unavailable, semantic/hybrid fall back to
// keyword and say so in `degraded_reason`; they never silently pretend to be semantic. Pass
// allowDegrade:false to get the error instead (tests do this).
import { ragConfig, RagError, STRATEGIES, AUDIENCE_LEVELS } from './config.js';
import { currentCorpus, ensureFresh } from './indexer.js';
import { getEmbedder } from './embeddings.js';
import { tokenize, reciprocalRankFusion } from './keyword.js';
import * as store from './vectorStore.js';

const ms = t => Math.round(performance.now() - t);

/** The exact text block given to the LLM for one chunk (also what DeepEval sees as retrieval_context). */
export function formatContext(c) {
  const flags = c.trust === 'external' ? '; UNTRUSTED external content' : '';
  return `[${c.chunk_id}] ${c.title} > ${c.section} (source: ${c.source}${flags})\n${c.text}`;
}

const publicChunk = (c, scores, rank) => ({
  rank, chunk_id: c.chunk_id, doc_id: c.doc_id, policy_id: c.policy_id, title: c.title, section: c.section, category: c.category,
  access_level: c.access_level, trust: c.trust, source: c.source, version: c.version, chunk_index: c.chunk_index, text: c.text, scores
});

/**
 * @param {string} question
 * @param {{strategy?:string, topK?:number, minScore?:number, audience?:'customer'|'employee'|'compliance',
 *          categories?:string[], allowDegrade?:boolean}} opts
 */
export async function retrieve(question, opts = {}) {
  const t0 = performance.now();
  const cfg = ragConfig();
  const q = String(question ?? '').trim();
  if (q.length < 2) throw new RagError('question must be at least 2 characters', 'INVALID_QUESTION', 400);
  const strategy = String(opts.strategy || cfg.strategy).toLowerCase();
  if (!STRATEGIES.includes(strategy)) throw new RagError(`strategy must be one of ${STRATEGIES.join(', ')}`, 'INVALID_STRATEGY', 400);
  const audience = opts.audience || 'employee';
  const levels = AUDIENCE_LEVELS[audience];
  if (!levels) throw new RagError(`audience must be one of ${Object.keys(AUDIENCE_LEVELS).join(', ')}`, 'INVALID_AUDIENCE', 400);
  const topK = Math.min(Math.max(Math.trunc(Number(opts.topK ?? cfg.topK)) || cfg.topK, 1), 10);
  const minScore = Number.isFinite(Number(opts.minScore)) && opts.minScore !== null && opts.minScore !== '' ? Number(opts.minScore) : cfg.minScore;
  const categories = (opts.categories || []).filter(Boolean);
  const allow = c => levels.includes(c.access_level) && (!categories.length || categories.includes(c.category));

  const timings = {};
  let corpus = currentCorpus(cfg);
  let keyword = []; let semantic = []; let degraded = null; let embeddingModel = null; let collection = null;

  if (strategy !== 'keyword') {
    try {
      const fresh = await ensureFresh();
      corpus = fresh.corpus; collection = fresh.collection;
      const embedder = getEmbedder(cfg);
      let t = performance.now();
      const [vector] = await embedder.embed([q], 'query');
      timings.embedding_ms = ms(t);
      t = performance.now();
      const hits = await store.searchVectors(collection, vector, { limit: cfg.candidates, filter: store.buildFilter({ accessLevels: levels, categories }) });
      timings.vector_search_ms = ms(t);
      embeddingModel = embedder.modelId;
      semantic = hits.map((h, i) => ({ chunk: corpus.byId.get(h.payload.chunk_id) || h.payload, score: h.score, rank: i + 1 }));
    } catch (e) {
      if (opts.allowDegrade === false) throw e;
      degraded = `${e.code || 'ERROR'}: ${e.message}`;
      console.warn(`[rag] ${strategy} retrieval degraded to keyword: ${degraded}`);
    }
  }
  const strategyUsed = degraded ? 'keyword' : strategy;
  if (strategyUsed !== 'semantic') {
    const t = performance.now();
    keyword = corpus.bm25.search(q, { limit: cfg.candidates, filter: allow });
    timings.keyword_ms = ms(t);
  }

  const queryTerms = new Set(tokenize(q)).size;
  const semById = new Map(semantic.map(s => [s.chunk.chunk_id, s]));
  const kwById = new Map(keyword.map(k => [k.chunk.chunk_id, k]));
  const scoresFor = (id, rrf = null) => {
    const s = semById.get(id); const k = kwById.get(id);
    return {
      semantic: s ? Number(s.score.toFixed(4)) : null, semantic_rank: s?.rank ?? null,
      keyword: k ? Number(k.score.toFixed(4)) : null, keyword_rank: k?.rank ?? null, matched_terms: k?.matched_terms ?? [],
      rrf: rrf === null ? null : Number(rrf.toFixed(5))
    };
  };

  let selected;
  if (strategyUsed === 'keyword') {
    selected = keyword.slice(0, topK).map(k => ({ chunk: k.chunk, scores: scoresFor(k.chunk.chunk_id) }));
  } else if (strategyUsed === 'semantic') {
    selected = semantic.filter(s => s.score >= minScore).slice(0, topK).map(s => ({ chunk: s.chunk, scores: scoresFor(s.chunk.chunk_id) }));
  } else {
    const semPass = semantic.filter(s => s.score >= minScore);
    const kwPass = keyword.filter(k => k.matched_terms.length >= Math.min(2, queryTerms));
    const fused = reciprocalRankFusion([
      semPass.map(s => ({ id: s.chunk.chunk_id })),
      kwPass.map(k => ({ id: k.chunk.chunk_id }))
    ], cfg.rrfK);
    selected = fused.slice(0, topK).map(f => ({ chunk: semById.get(f.id)?.chunk || kwById.get(f.id).chunk, scores: scoresFor(f.id, f.score) }));
  }

  const chunks = selected.map((s, i) => publicChunk(s.chunk, s.scores, i + 1));
  timings.total_ms = ms(t0);
  return {
    question: q, audience, access_levels: levels,
    strategy_requested: strategy, strategy_used: strategyUsed, degraded_reason: degraded,
    embedding_model: embeddingModel, collection, top_k: topK, min_score: strategyUsed === 'keyword' ? null : minScore,
    rrf_k: strategyUsed === 'hybrid' ? cfg.rrfK : null,
    candidates: { semantic: semantic.length, keyword: keyword.length },
    chunks,
    retrieval_context: chunks.map(formatContext),
    sources: [...new Map(chunks.map(c => [c.doc_id, { doc_id: c.doc_id, title: c.title, source: c.source }])).values()],
    timings
  };
}
