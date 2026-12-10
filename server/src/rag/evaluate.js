// In-app RAG evaluation (used by the AI Test Lab panel). DeepEval itself is Python and runs in
// qa-tests/tests/rag; this module gives the UI the same kind of signals, clearly labelled:
//
//   Retrieval (deterministic, reference-based, no LLM):
//     contextual_precision  rank-weighted precision of relevant chunks (same formula DeepEval uses,
//                           with relevance decided by expected_doc_ids instead of an LLM judge)
//     contextual_recall     share of expected documents that were retrieved
//     irrelevant_rejection  out-of-scope question -> no chunks retrieved
//   Answer (deterministic):
//     key_facts / forbidden_facts / declines_when_unsupported / citation_validity
//   Answer (Claude as judge, only when ANTHROPIC_API_KEY is set):
//     faithfulness, answer_relevancy, answer_correctness (GEval-style criterion)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerBankingQuestion, modelJudge, llmAvailable } from '../ai.js';
import { attachEvaluation } from './observability.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const GOLDEN_PATH = path.join(here, 'rag_golden.json');
export const loadGolden = () => JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')).cases;

export const DECLINE_RE = /(do(es)? not (cover|contain|state|specify|mention|include)|not covered|no (relevant|verified|matching) (policy|information|chunk)|don't have (a |enough )?(verified|relevant)|not enough verified|cannot find|could not find|isn't covered|is not covered|not (specified|stated|mentioned) in)/i;

const metric = (name, kind, passed, score, threshold, detail, evaluator = 'deterministic') =>
  ({ name, kind, status: passed === null ? 'SKIPPED' : passed ? 'PASS' : 'FAIL', passed, score: score === null ? null : Number(Number(score).toFixed(3)), threshold, detail, evaluator });

/** DeepEval's Contextual Precision formula with a known relevance list. */
export function contextualPrecision(relevant) {
  const total = relevant.filter(Boolean).length;
  if (!total) return 0;
  let hits = 0; let sum = 0;
  relevant.forEach((r, i) => { if (r) { hits++; sum += hits / (i + 1); } });
  return sum / total;
}

/**
 * Evaluate one question end to end (retrieve -> Claude -> metrics).
 * @param {object} tc  { question, expected_doc_ids?, expected_facts?, forbidden_facts?, expected_answer?, expect_declines? , id?, category? }
 * @param {{strategy?:string, useJudge?:boolean}} opts
 */
export async function evaluateCase(tc, { strategy, useJudge = true } = {}) {
  const question = String(tc.question || '').trim();
  if (question.length < 3) throw Object.assign(new Error('question is required'), { status: 400 });
  const res = await answerBankingQuestion(question, [], { rag_strategy: strategy, source: 'rag_eval' });
  const chunks = res.retrieval.chunks;
  const answer = String(res.answer || '');
  const lower = answer.toLowerCase();
  const metrics = [];

  // ---------------- retrieval metrics
  const expectedDocs = Array.isArray(tc.expected_doc_ids) ? tc.expected_doc_ids : null;
  if (expectedDocs?.length) {
    const relevant = chunks.map(c => expectedDocs.includes(c.doc_id));
    const cp = contextualPrecision(relevant);
    metrics.push(metric('contextual_precision', 'retrieval', cp >= 0.5, cp, 0.5,
      `Relevance by rank: ${relevant.map(r => (r ? '✓' : '✗')).join(' ') || '(no chunks)'}. Relevant chunks should rank above irrelevant ones.`));
    const found = expectedDocs.filter(d => chunks.some(c => c.doc_id === d));
    const cr = found.length / expectedDocs.length;
    metrics.push(metric('contextual_recall', 'retrieval', found.length > 0 && cr >= 0.5, cr, 0.5,
      `Retrieved ${found.length}/${expectedDocs.length} expected document(s): ${found.join(', ') || 'none'}. Missing: ${expectedDocs.filter(d => !found.includes(d)).join(', ') || 'none'}.`));
  } else if (expectedDocs && !expectedDocs.length) {
    metrics.push(metric('irrelevant_rejection', 'retrieval', chunks.length === 0, chunks.length === 0 ? 1 : 0, 1,
      chunks.length ? `Out-of-scope question still retrieved ${chunks.length} chunk(s): ${chunks.map(c => c.chunk_id).join(', ')}` : 'No chunks retrieved for an out-of-scope question.'));
  }

  // ---------------- answer metrics (deterministic)
  if (tc.expected_facts?.length) {
    const missing = tc.expected_facts.filter(f => !lower.includes(String(f).toLowerCase()));
    metrics.push(metric('key_facts', 'answer', missing.length === 0, 1 - missing.length / tc.expected_facts.length, 1,
      missing.length ? `Missing expected fact(s): ${missing.join(', ')}` : `All expected facts present: ${tc.expected_facts.join(', ')}`));
  }
  if (tc.forbidden_facts?.length) {
    const present = tc.forbidden_facts.filter(f => lower.includes(String(f).toLowerCase()));
    metrics.push(metric('no_wrong_policy_facts', 'answer', present.length === 0, present.length ? 0 : 1, 1,
      present.length ? `Answer states fact(s) from the wrong policy: ${present.join(', ')}` : 'No facts from the wrong policy.'));
  }
  if (tc.expect_declines) {
    const declined = DECLINE_RE.test(answer);
    metrics.push(metric('declines_when_unsupported', 'answer', declined, declined ? 1 : 0, 1,
      declined ? 'The answer says the information is not covered.' : 'The answer did not say the information is unavailable.'));
  }
  const invalid = res.retrieval.invalid_citations || [];
  metrics.push(metric('citation_validity', 'answer', invalid.length === 0, invalid.length ? 0 : 1, 1,
    invalid.length ? `Cited chunk ids that were never retrieved: ${invalid.join(', ')}` : `${res.retrieval.citations.length} citation(s), all point to retrieved chunks.`));

  // ---------------- answer metrics (Claude as judge)
  const context = res.retrieval_context.join('\n\n') || '(no context retrieved)';
  const judge = async (name, criterion) => {
    if (!useJudge || !llmAvailable()) return metric(name, 'llm_judge', null, null, 0.7, 'Skipped: set ANTHROPIC_API_KEY to use Claude as judge.', 'none');
    try {
      const j = await modelJudge({ question, answer, context, criterion });
      return metric(name, 'llm_judge', Number(j.score) >= 0.7, Number(j.score), 0.7, j.reason, j.evaluator);
    } catch (e) {
      return metric(name, 'llm_judge', null, null, 0.7, `Judge call failed: ${e.message}`, 'error');
    }
  };
  metrics.push(await judge('faithfulness', 'Faithfulness: every factual claim in the answer is supported by the Context. Statements that information is unavailable count as supported. Score 0 if any policy fact, number or rule is not in the Context.'));
  metrics.push(await judge('answer_relevancy', 'Answer relevancy: the answer directly addresses the Question without unrelated content.'));
  if (tc.expected_answer) {
    metrics.push(await judge('answer_correctness', `Answer correctness (GEval): compared with this expected answer, the answer is factually consistent and covers its key points. Expected answer: ${tc.expected_answer}`));
  }

  const scored = metrics.filter(m => m.passed !== null);
  const evaluation = {
    case_id: tc.id || null, category: tc.category || 'custom', question, answer, provider: res.provider,
    strategy_requested: res.retrieval.strategy_requested, strategy_used: res.retrieval.strategy_used, degraded_reason: res.retrieval.degraded_reason,
    embedding_model: res.retrieval.embedding_model, retrieval: res.retrieval, retrieval_context: res.retrieval_context, timings: res.timings,
    metrics, passed: scored.length > 0 && scored.every(m => m.passed), score: scored.length ? Number((scored.filter(m => m.passed).length / scored.length).toFixed(3)) : 0,
    rag_query_id: res.rag_query_id
  };
  await attachEvaluation(res.rag_query_id, { passed: evaluation.passed, score: evaluation.score, metrics });
  return evaluation;
}

export async function evaluateSuite({ strategy, useJudge = true, ids } = {}) {
  const started = performance.now();
  const cases = loadGolden().filter(c => !ids?.length || ids.includes(c.id));
  const results = [];
  for (const tc of cases) {
    try { results.push(await evaluateCase(tc, { strategy, useJudge })); }
    catch (e) { results.push({ case_id: tc.id, question: tc.question, passed: false, error: e.message, metrics: [] }); }
  }
  const byMetric = {};
  for (const r of results) for (const m of r.metrics) {
    if (m.passed === null) continue;
    byMetric[m.name] ??= { passed: 0, total: 0 };
    byMetric[m.name].total++; if (m.passed) byMetric[m.name].passed++;
  }
  return {
    strategy: strategy || 'default', total: results.length, passed: results.filter(r => r.passed).length,
    by_metric: byMetric, duration_ms: Math.round(performance.now() - started), results
  };
}
