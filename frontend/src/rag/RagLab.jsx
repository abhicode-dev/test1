// Vector RAG Evaluation (inside the AI Test Lab tab).
// Talks to /api/rag/* (status, search, evaluate, suite, queries, documents) and shows
// the question, retrieved chunks with scores and sources, the generated answer and its metrics.
import React, { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Database, RefreshCw, Search, FlaskConical, Layers, FileText, Activity } from 'lucide-react';
import { api } from '../api';
import './rag.css';

const STRATEGIES = ['hybrid', 'semantic', 'keyword'];
const fmt = (v, d = 3) => (v === null || v === undefined ? '—' : Number(v).toFixed(d));

function StatusBar({ status, onReindex, busy }) {
  if (!status) return <div className="rag-status muted">Loading RAG status…</div>;
  const vdb = status.vector_db;
  return (
    <div className="rag-status">
      <div><span className={`rag-dot ${vdb.ok ? 'ok' : 'bad'}`} />
        <b>Qdrant</b> {vdb.ok ? `v${vdb.version} · ${vdb.collection?.points ?? 0} vectors` : 'not reachable: semantic/hybrid fall back to keyword'}</div>
      <div><b>Embeddings</b> {status.embedding.model} ({status.embedding.dimensions || '?'} dims)</div>
      <div><b>Corpus</b> {status.corpus.documents} docs · {status.corpus.chunks} chunks · {status.corpus.in_sync ? 'in sync' : 'needs sync'}</div>
      <div><b>Chunking</b> {status.config.chunk_size} chars / {status.config.chunk_overlap} overlap · top-K {status.config.top_k} · min cosine {status.config.min_score}</div>
      <button className="icon-button" title="Sync vector index" disabled={busy} onClick={onReindex}><RefreshCw size={14} /></button>
    </div>
  );
}

function ChunkCard({ c, strategy }) {
  const [open, setOpen] = useState(false);
  const s = c.scores || {};
  return (
    <div className={`rag-chunk ${c.trust === 'external' ? 'untrusted' : ''}`}>
      <div className="rag-chunk-head">
        <span className="rag-rank">#{c.rank}</span>
        <div>
          <b>{c.title}</b> <span className="muted">› {c.section}</span>
          <small>{c.chunk_id} · {c.source} · {c.access_level}{c.trust === 'external' ? ' · UNTRUSTED' : ''}</small>
        </div>
        <div className="rag-scores">
          {s.semantic !== null && s.semantic !== undefined && <span title="Cosine similarity (Qdrant)">cos {fmt(s.semantic)}</span>}
          {s.keyword !== null && s.keyword !== undefined && <span title={`BM25, matched: ${(s.matched_terms || []).join(', ')}`}>bm25 {fmt(s.keyword, 2)} (#{s.keyword_rank})</span>}
          {strategy === 'hybrid' && <span title="Reciprocal Rank Fusion score">rrf {fmt(s.rrf, 4)}</span>}
        </div>
      </div>
      <p className={open ? '' : 'clamp'} onClick={() => setOpen(!open)}>{c.text || c.preview}</p>
    </div>
  );
}

function Metrics({ metrics }) {
  return metrics.map(m => (
    <div className="result-row" key={m.name}>
      <span className={m.passed === null ? 'skip-dot' : m.passed ? 'pass-dot' : 'fail-dot'}></span>
      <div>
        <b>{m.name.replaceAll('_', ' ')}</b> <span className="rag-kind">{m.kind === 'llm_judge' ? `Claude judge (${m.evaluator})` : m.kind}</span>
        <p>{m.detail}</p>
        {m.score !== null && <small>Score {fmt(m.score, 2)} · threshold {m.threshold}</small>}
      </div>
      <strong className={m.passed === null ? 'muted' : m.passed ? 'pass-text' : 'fail-text'}>{m.status}</strong>
    </div>
  ));
}

export default function RagLab() {
  const [status, setStatus] = useState(null);
  const [golden, setGolden] = useState([]);
  const [caseId, setCaseId] = useState('');
  const [question, setQuestion] = useState('Can a loan be approved automatically?');
  const [strategy, setStrategy] = useState('hybrid');
  const [useJudge, setUseJudge] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [evaluation, setEvaluation] = useState(null);
  const [compare, setCompare] = useState(null);
  const [suite, setSuite] = useState(null);
  const [queries, setQueries] = useState([]);
  const [docs, setDocs] = useState([]);
  const [openDoc, setOpenDoc] = useState(null);

  const loadStatus = () => api('/api/rag/status').then(setStatus).catch(e => setError(e.message));
  const loadQueries = () => api('/api/rag/queries?limit=15').then(r => setQueries(r.queries)).catch(() => {});
  useEffect(() => {
    loadStatus(); loadQueries();
    api('/api/rag/golden').then(r => setGolden(r.cases)).catch(() => {});
    api('/api/rag/documents').then(r => setDocs(r.documents)).catch(() => {});
  }, []);

  const run = async (label, fn) => {
    setBusy(label); setError('');
    try { await fn(); } catch (e) { setError(e.message); } finally { setBusy(''); loadQueries(); }
  };

  const selected = golden.find(g => g.id === caseId);
  const evaluate = () => run('evaluate', async () => {
    setCompare(null);
    setEvaluation(await api('/api/rag/evaluate', { method: 'POST', body: JSON.stringify(selected && selected.question === question ? { case_id: caseId, strategy, use_judge: useJudge } : { question, strategy, use_judge: useJudge }) }));
  });
  const compareStrategies = () => run('compare', async () => {
    const results = await Promise.all(STRATEGIES.map(s => api('/api/rag/search', { method: 'POST', body: JSON.stringify({ question, strategy: s }) })));
    setCompare(results);
  });
  const runSuite = () => run('suite', async () => setSuite(await api('/api/rag/evaluate/suite', { method: 'POST', body: JSON.stringify({ strategy, use_judge: useJudge }) })));

  return (
    <section className="panel rag-lab">
      <div className="runner-heading">
        <div>
          <span className="muted">RETRIEVAL-AUGMENTED GENERATION</span>
          <h2><Database size={18} /> Vector RAG Evaluation</h2>
        </div>
        <span className="demo-tag">QDRANT · EMBEDDINGS · CLAUDE</span>
      </div>
      <p className="muted">Ask a policy question. The pipeline embeds it, searches Qdrant (and BM25 for hybrid), passes the retrieved chunks to Claude, then scores the retrieval and the answer.</p>

      <StatusBar status={status} busy={Boolean(busy)} onReindex={() => run('reindex', async () => { await api('/api/rag/reindex', { method: 'POST', body: '{}' }); await loadStatus(); })} />
      {error && <div className="notice">{error}</div>}

      <div className="rag-form">
        <label className="field"><span>Golden case (optional)</span>
          <select value={caseId} onChange={e => { setCaseId(e.target.value); const g = golden.find(x => x.id === e.target.value); if (g) setQuestion(g.question); }}>
            <option value="">Custom question</option>
            {golden.map(g => <option key={g.id} value={g.id}>{g.id} · {g.category} · {g.question}</option>)}
          </select>
        </label>
        <label className="field rag-q"><span>User question</span>
          <input value={question} onChange={e => setQuestion(e.target.value)} />
        </label>
        <label className="field"><span>Retrieval strategy</span>
          <select value={strategy} onChange={e => setStrategy(e.target.value)}>{STRATEGIES.map(s => <option key={s}>{s}</option>)}</select>
        </label>
        <label className="mcp-check rag-judge"><input type="checkbox" checked={useJudge} onChange={e => setUseJudge(e.target.checked)} /> Claude as judge</label>
      </div>
      {selected && selected.question === question && (
        <p className="lab-note"><b>Expected:</b> {selected.expected_answer}{selected.expected_doc_ids?.length ? ` · relevant docs: ${selected.expected_doc_ids.join(', ')}` : ''}</p>
      )}
      <div className="btn-row rag-buttons">
        <button className="primary" disabled={Boolean(busy)} onClick={evaluate}>{busy === 'evaluate' ? 'Retrieving, answering, judging…' : 'Ask & evaluate'} <FlaskConical size={15} /></button>
        <button className="primary secondary" disabled={Boolean(busy)} onClick={compareStrategies}>{busy === 'compare' ? 'Searching…' : 'Compare strategies (retrieval only)'} <Search size={15} /></button>
        <button className="primary secondary" disabled={Boolean(busy)} onClick={runSuite}>{busy === 'suite' ? `Running ${golden.length} cases…` : `Run golden suite (${strategy})`} <Layers size={15} /></button>
      </div>

      {evaluation && (
        <div className="lab-results">
          <div className="result-summary">
            <div>
              <span className="muted">{evaluation.case_id || 'CUSTOM'} · {evaluation.strategy_used}{evaluation.degraded_reason ? ' (degraded)' : ''} · {evaluation.embedding_model || 'no embeddings'} · {evaluation.provider}</span>
              <h2>{evaluation.question}</h2>
              <small className="muted">retrieval {evaluation.timings?.retrieval_ms} ms · generation {evaluation.timings?.generation_ms ?? '—'} ms · total {evaluation.timings?.total_ms} ms · {evaluation.retrieval.chunks.length} chunk(s)</small>
            </div>
            <strong className={evaluation.passed ? 'pass' : 'fail'}>{evaluation.passed ? 'PASS' : 'FAIL'} · {Math.round(evaluation.score * 100)}%</strong>
          </div>
          {evaluation.degraded_reason && <div className="notice">Degraded to keyword: {evaluation.degraded_reason}</div>}
          <div className="rag-two">
            <div>
              <h3>Generated answer</h3>
              <div className="rag-answer"><ReactMarkdown remarkPlugins={[remarkGfm]}>{evaluation.answer}</ReactMarkdown></div>
              <h3>Evaluation metrics</h3>
              <Metrics metrics={evaluation.metrics} />
            </div>
            <div>
              <h3>Retrieved policy chunks</h3>
              {evaluation.retrieval.chunks.length ? evaluation.retrieval.chunks.map(c => <ChunkCard key={c.chunk_id} c={c} strategy={evaluation.strategy_used} />)
                : <p className="empty">No chunk passed the relevance gate: the assistant should say the policy is not covered.</p>}
            </div>
          </div>
        </div>
      )}

      {compare && (
        <div className="lab-results">
          <h3>Same question, three retrieval strategies</h3>
          <div className="rag-compare">
            {compare.map(r => (
              <div key={r.strategy_requested}>
                <b className="rag-strategy">{r.strategy_requested}</b>
                <small className="muted">{r.timings.total_ms} ms · {r.chunks.length} chunk(s){r.degraded_reason ? ' · degraded' : ''}</small>
                {r.chunks.length ? r.chunks.map(c => <ChunkCard key={c.chunk_id} c={c} strategy={r.strategy_used} />) : <p className="empty">Nothing retrieved</p>}
              </div>
            ))}
          </div>
        </div>
      )}

      {suite && (
        <div className="lab-results">
          <div className="result-summary">
            <div><span className="muted">GOLDEN SUITE · {suite.strategy} · {Math.round(suite.duration_ms / 1000)} s</span><h2>{suite.passed} / {suite.total} cases passed</h2></div>
            <strong className={suite.passed === suite.total ? 'pass' : 'fail'}>{Math.round(100 * suite.passed / suite.total)}%</strong>
          </div>
          <div className="rag-metric-pills">
            {Object.entries(suite.by_metric).map(([k, v]) => <span key={k} className={v.passed === v.total ? 'pass' : 'fail'}>{k.replaceAll('_', ' ')} {v.passed}/{v.total}</span>)}
          </div>
          <div className="table-wrap"><table>
            <thead><tr><th>Case</th><th>Question</th><th>Strategy</th><th>Chunks</th><th>Failed metrics</th><th>Result</th></tr></thead>
            <tbody>{suite.results.map(r => (
              <tr key={r.case_id} onClick={() => setEvaluation(r)} style={{ cursor: 'pointer' }}>
                <td>{r.case_id}</td><td>{r.question}</td><td>{r.strategy_used}</td><td>{r.retrieval?.chunks.length ?? '—'}</td>
                <td>{r.error || r.metrics.filter(m => m.passed === false).map(m => m.name).join(', ') || '—'}</td>
                <td><span className={r.passed ? 'pass' : 'fail'}>{r.passed ? 'PASS' : 'FAIL'}</span></td>
              </tr>))}</tbody>
          </table></div>
          <p className="lab-note">Click a row to open its answer, chunks and metrics. DeepEval runs the same golden cases in <code>qa-tests/tests/rag</code>.</p>
        </div>
      )}

      <div className="rag-two rag-bottom">
        <div>
          <h3><Activity size={14} /> Recent retrievals (rag_queries)</h3>
          <div className="table-wrap"><table>
            <thead><tr><th>Time</th><th>Source</th><th>Strategy</th><th>Chunks</th><th>Retrieval</th><th>Total</th><th>Eval</th></tr></thead>
            <tbody>{queries.map(q => (
              <tr key={q.id} title={q.question}>
                <td>{new Date(q.created_at).toLocaleTimeString()}</td><td>{q.source}</td>
                <td>{q.strategy_used}{q.strategy_used !== q.strategy_requested ? ` (asked ${q.strategy_requested})` : ''}</td>
                <td>{q.chunk_count}</td><td>{q.retrieval_ms ?? '—'} ms</td><td>{q.total_ms ?? '—'} ms</td>
                <td>{q.eval_passed === null ? '—' : q.eval_passed ? 'PASS' : 'FAIL'}</td>
              </tr>))}</tbody>
          </table></div>
        </div>
        <div>
          <h3><FileText size={14} /> Indexed documents</h3>
          <div className="rag-docs">
            {docs.map(d => (
              <div key={d.doc_id} className="rag-doc" onClick={() => setOpenDoc(openDoc === d.doc_id ? null : d.doc_id)}>
                <div><b>{d.title}</b><small>{d.doc_id} · {d.source} · {d.access_level}{d.trust === 'external' ? ' · untrusted' : ''}</small></div>
                <span className="count">{d.chunks.length} chunk{d.chunks.length === 1 ? '' : 's'}</span>
                {openDoc === d.doc_id && d.chunks.map(c => <p key={c.chunk_id} className="rag-doc-chunk"><code>{c.chunk_id}</code> {c.section} · {c.char_count} chars<br />{c.text}</p>)}
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
