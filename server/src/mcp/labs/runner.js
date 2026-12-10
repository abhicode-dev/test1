// Common test runner for every MCP lab. A test passes ONLY when its own assertions on the
// actual protocol result pass. Exceptions are failures. Tests may report NOT_TESTED/SKIP
// explicitly (for example, live-LLM tests without an API key) and are never counted as passed.
import { saveTestRun } from '../core/store.js';
import { redact } from '../core/redact.js';

export class AssertionFailed extends Error {}

export function check(condition, message) {
  if (!condition) throw new AssertionFailed(message);
}

/**
 * tests: [{ id, name, category, serverId?, toolName?, severity?, expected, objective?, run: async (t) => ({ actual, evidence?, traceId?, latencyMs?, status? }) }]
 * The run function throws (AssertionFailed or other) to fail.
 */
export async function runSuite(suite, tests, { source = 'ui', persist = true, notes = '', filter } = {}) {
  const selected = filter?.length ? tests.filter(t => filter.includes(t.id)) : tests;
  const started = performance.now();
  const results = [];
  for (const t of selected) {
    const t0 = performance.now();
    const base = { testId: t.id, name: t.name, category: t.category || suite, serverId: t.serverId || null, toolName: t.toolName || null, severity: t.severity || 'INFO', expected: t.expected, objective: t.objective || null };
    try {
      const r = (await t.run(t)) || {};
      results.push({ ...base, status: r.status || 'PASS', actual: r.actual ?? 'Assertions passed', evidence: redact(r.evidence ?? null), traceId: r.traceId || null, latencyMs: r.latencyMs ?? round(performance.now() - t0) });
    } catch (err) {
      results.push({ ...base, status: 'FAIL', actual: err instanceof AssertionFailed ? err.message : `Unexpected error: ${err.message}`, evidence: redact(err.evidence ?? { stack: String(err.stack || '').split('\n').slice(0, 3).join(' | ') }), latencyMs: round(performance.now() - t0) });
    } finally {
      if (t.cleanup) { try { await t.cleanup(); } catch { /* cleanup must not mask the result */ } }
    }
  }
  const durationMs = round(performance.now() - started);
  let run = null;
  if (persist) {
    try { run = await saveTestRun({ suite, source, results, durationMs, notes }); }
    catch (e) { run = { persistError: e.message }; }
  }
  const counts = { total: results.length, passed: results.filter(r => r.status === 'PASS').length, failed: results.filter(r => r.status === 'FAIL').length };
  counts.skipped = counts.total - counts.passed - counts.failed;
  return { suite, ...counts, durationMs, run, results };
}

export const round = n => Math.round(n * 100) / 100;
export const sleep = ms => new Promise(r => setTimeout(r, ms));
