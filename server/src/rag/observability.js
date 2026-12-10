// RAG observability: one MySQL row per retrieval/answer (rag_queries) and per index run
// (rag_index_runs). Additive tables only: CREATE TABLE IF NOT EXISTS, never ALTER/DROP.
// Logging never breaks a request: failures are reported to the console and swallowed.
import { query } from '../db.js';
import { scrubString } from '../mcp/core/redact.js';

const DDL = [
  `CREATE TABLE IF NOT EXISTS rag_queries (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    source VARCHAR(40) NOT NULL,
    question TEXT NOT NULL,
    audience VARCHAR(20) NOT NULL,
    strategy_requested VARCHAR(20) NOT NULL,
    strategy_used VARCHAR(20) NOT NULL,
    degraded_reason VARCHAR(500) NULL,
    embedding_model VARCHAR(120) NULL,
    top_k INT NOT NULL,
    chunk_count INT NOT NULL,
    chunk_ids JSON NOT NULL,
    doc_ids JSON NOT NULL,
    scores JSON NOT NULL,
    retrieval_ms INT NULL,
    generation_ms INT NULL,
    total_ms INT NULL,
    provider VARCHAR(40) NULL,
    answer TEXT NULL,
    eval_json JSON NULL,
    eval_passed TINYINT NULL,
    INDEX idx_rag_queries_created (created_at)
  )`,
  `CREATE TABLE IF NOT EXISTS rag_index_runs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    trigger_source VARCHAR(40) NOT NULL,
    collection_name VARCHAR(200) NOT NULL,
    embedding_model VARCHAR(120) NOT NULL,
    dimensions INT NOT NULL,
    documents INT NOT NULL,
    chunks INT NOT NULL,
    embedded INT NOT NULL,
    unchanged INT NOT NULL,
    deleted INT NOT NULL,
    duplicates_skipped INT NOT NULL,
    duration_ms INT NOT NULL,
    status VARCHAR(20) NOT NULL,
    error VARCHAR(1000) NULL
  )`
];

let ready = null;
export function ensureRagSchema() {
  ready ??= (async () => { for (const sql of DDL) await query(sql); })().catch(e => { ready = null; throw e; });
  return ready;
}

const warn = (what, e) => console.warn(`[rag] could not write ${what}: ${e.message}`);

/** Insert one retrieval/answer record. Returns the row id, or null if logging failed. */
export async function logRagQuery(r) {
  try {
    await ensureRagSchema();
    const chunks = r.retrieval?.chunks || [];
    const res = await query(
      `INSERT INTO rag_queries (source, question, audience, strategy_requested, strategy_used, degraded_reason, embedding_model, top_k,
        chunk_count, chunk_ids, doc_ids, scores, retrieval_ms, generation_ms, total_ms, provider, answer)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [r.source, scrubString(r.question, 2000), r.retrieval?.audience || 'employee', r.retrieval?.strategy_requested || 'keyword',
        r.retrieval?.strategy_used || 'keyword', r.retrieval?.degraded_reason?.slice(0, 500) ?? null, r.retrieval?.embedding_model ?? null,
        r.retrieval?.top_k ?? 0, chunks.length, JSON.stringify(chunks.map(c => c.chunk_id)), JSON.stringify([...new Set(chunks.map(c => c.doc_id))]),
        JSON.stringify(chunks.map(c => ({ chunk_id: c.chunk_id, ...c.scores }))), r.retrieval?.timings?.total_ms ?? null,
        r.generation_ms ?? null, r.total_ms ?? null, r.provider ?? null, r.answer == null ? null : scrubString(r.answer, 8000)]
    );
    return res.insertId;
  } catch (e) { warn('rag_queries', e); return null; }
}

export async function attachEvaluation(id, evaluation) {
  if (!id) return;
  try { await query('UPDATE rag_queries SET eval_json = ?, eval_passed = ? WHERE id = ?', [JSON.stringify(evaluation), evaluation.passed ? 1 : 0, id]); }
  catch (e) { warn('evaluation', e); }
}

export async function logIndexRun(run) {
  try {
    await ensureRagSchema();
    await query(
      `INSERT INTO rag_index_runs (trigger_source, collection_name, embedding_model, dimensions, documents, chunks, embedded, unchanged, deleted, duplicates_skipped, duration_ms, status, error)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [run.trigger, run.collection || '-', run.embedding_model || '-', run.dimensions || 0, run.documents || 0, run.chunks || 0, run.embedded || 0,
        run.unchanged || 0, run.deleted || 0, run.duplicates_skipped || 0, run.duration_ms || 0, run.status, run.error?.slice(0, 1000) ?? null]
    );
  } catch (e) { warn('rag_index_runs', e); }
}

const parse = v => (typeof v === 'string' ? JSON.parse(v) : v);
export async function listRagQueries(limit = 50) {
  await ensureRagSchema();
  const rows = await query(`SELECT * FROM rag_queries ORDER BY id DESC LIMIT ${Math.min(Math.max(Number(limit) || 50, 1), 200)}`);
  return rows.map(r => ({ ...r, chunk_ids: parse(r.chunk_ids), doc_ids: parse(r.doc_ids), scores: parse(r.scores), eval_json: parse(r.eval_json), created_at: new Date(r.created_at).toISOString() }));
}

export async function listIndexRuns(limit = 20) {
  await ensureRagSchema();
  const rows = await query(`SELECT * FROM rag_index_runs ORDER BY id DESC LIMIT ${Math.min(Math.max(Number(limit) || 20, 1), 100)}`);
  return rows.map(r => ({ ...r, created_at: new Date(r.created_at).toISOString() }));
}
