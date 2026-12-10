// MySQL persistence for MCP audit logs, trace spans, test runs and contract baselines.
// Reuses the existing mysql2 pool from db.js.
import { randomUUID } from 'node:crypto';
import { query } from '../../db.js';
import { redact } from './redact.js';

const pad = (n, w = 2) => String(n).padStart(w, '0');
const toSqlTime = iso => { if (!iso) return null; const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`; }; // local time, matching mysql2 reads and NOW()
const json = v => (v === undefined ? null : JSON.stringify(redact(v)));
const parse = v => (typeof v === 'string' ? JSON.parse(v) : v);

export async function recordAudit({ traceId, correlationId, principal, serverId, operation, target, args, outcome, detail = '' }) {
  try {
    await query(
      `INSERT INTO mcp_audit_log (trace_id, correlation_id, principal, server_id, operation, target, arguments_json, outcome, detail)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [traceId || null, correlationId || null, principal || 'anonymous', serverId, operation, String(target).slice(0, 200), json(args ?? {}), outcome, String(detail).slice(0, 500)]
    );
    return true;
  } catch { return false; } // audit failure is reported via store health, never masks the tool result
}

export async function persistSpans(spans) {
  if (!spans.length) return;
  const rows = spans.map(s => [s.traceId, s.spanId, s.parentSpanId, s.correlationId, String(s.name).slice(0, 160), s.kind, s.serverId, s.toolName,
    s.status, s.error, toSqlTime(s.startTime), toSqlTime(s.endTime), s.latencyMs, JSON.stringify(s.attributes || {})]);
  const marks = rows.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',');
  await query(
    `INSERT IGNORE INTO mcp_trace_spans (trace_id, span_id, parent_span_id, correlation_id, name, kind, server_id, tool_name, status, error, start_time, end_time, latency_ms, attributes_json)
     VALUES ${marks}`, rows.flat());
}

export async function loadTraceFromDb(traceId) {
  const rows = await query('SELECT * FROM mcp_trace_spans WHERE trace_id = ? ORDER BY start_time, id', [traceId]);
  if (!rows.length) return null;
  return {
    traceId, correlationId: rows[0].correlation_id, name: rows.find(r => !r.parent_span_id)?.name || rows[0].name,
    spans: rows.map(r => ({
      traceId: r.trace_id, spanId: r.span_id, parentSpanId: r.parent_span_id, correlationId: r.correlation_id, name: r.name, kind: r.kind,
      serverId: r.server_id, toolName: r.tool_name, status: r.status, error: r.error,
      startTime: new Date(r.start_time).toISOString(), endTime: r.end_time ? new Date(r.end_time).toISOString() : null,
      latencyMs: r.latency_ms === null ? null : Number(r.latency_ms), attributes: parse(r.attributes_json)
    }))
  };
}

export async function listPersistedTraces(limit = 100) {
  return query(
    `SELECT trace_id, MIN(correlation_id) correlation_id, MIN(start_time) started_at, COUNT(*) span_count,
            SUM(status='ERROR') errors, MAX(latency_ms) max_latency,
            GROUP_CONCAT(DISTINCT server_id) servers, GROUP_CONCAT(DISTINCT tool_name) tools,
            (SELECT name FROM mcp_trace_spans r WHERE r.trace_id = s.trace_id AND r.parent_span_id IS NULL LIMIT 1) root_name
     FROM mcp_trace_spans s GROUP BY trace_id ORDER BY started_at DESC LIMIT ${Math.min(Number(limit) || 100, 500)}`);
}

/**
 * results: [{ testId, name, category, serverId, toolName, status, severity, latencyMs, expected, actual, evidence, traceId }]
 */
export async function saveTestRun({ suite, source = 'ui', results, durationMs = 0, notes = '' }) {
  const counts = { total: results.length, passed: 0, failed: 0, skipped: 0 };
  for (const r of results) {
    if (r.status === 'PASS') counts.passed++;
    else if (r.status === 'FAIL') counts.failed++;
    else counts.skipped++;
  }
  const runUuid = randomUUID();
  const run = await query(
    `INSERT INTO mcp_test_runs (run_uuid, suite, source, total, passed, failed, skipped, duration_ms, notes) VALUES (?,?,?,?,?,?,?,?,?)`,
    [runUuid, suite, source, counts.total, counts.passed, counts.failed, counts.skipped, Math.round(durationMs * 100) / 100, String(notes).slice(0, 500)]);
  for (const r of results) {
    await query(
      `INSERT INTO mcp_test_results (run_id, test_id, name, category, server_id, tool_name, status, severity, latency_ms, expected, actual, evidence_json, trace_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [run.insertId, String(r.testId).slice(0, 80), String(r.name).slice(0, 200), String(r.category || suite).slice(0, 40), r.serverId || null, r.toolName || null,
        r.status, r.severity || 'INFO', r.latencyMs ?? null, r.expected == null ? null : String(r.expected), r.actual == null ? null : String(r.actual).slice(0, 4000),
        json(r.evidence ?? null), r.traceId || null]);
  }
  return { id: run.insertId, runUuid, suite, source, ...counts, durationMs };
}

export async function listTestRuns({ suite, limit = 50 } = {}) {
  const lim = Math.min(Number(limit) || 50, 500);
  return suite
    ? query(`SELECT * FROM mcp_test_runs WHERE suite = ? ORDER BY id DESC LIMIT ${lim}`, [suite])
    : query(`SELECT * FROM mcp_test_runs ORDER BY id DESC LIMIT ${lim}`);
}

export async function getTestRun(id) {
  const [run] = await query('SELECT * FROM mcp_test_runs WHERE id = ?', [id]);
  if (!run) return null;
  const results = await query('SELECT * FROM mcp_test_results WHERE run_id = ? ORDER BY id', [id]);
  return { ...run, results: results.map(r => ({ ...r, evidence: parse(r.evidence_json), evidence_json: undefined })) };
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

/** Aggregated report built only from stored execution data. */
export async function buildReport({ days = 30 } = {}) {
  const since = `NOW() - INTERVAL ${Math.max(1, Math.min(Number(days) || 30, 365))} DAY`;
  const [totals] = await query(`SELECT COUNT(*) total, SUM(status='PASS') passed, SUM(status='FAIL') failed, SUM(status IN ('SKIP','NOT_TESTED')) skipped FROM mcp_test_results WHERE created_at >= ${since}`);
  const byCategory = await query(`SELECT category, COUNT(*) total, SUM(status='PASS') passed, SUM(status='FAIL') failed, SUM(status IN ('SKIP','NOT_TESTED')) skipped FROM mcp_test_results WHERE created_at >= ${since} GROUP BY category ORDER BY category`);
  const byServer = await query(`SELECT server_id, COUNT(*) total, SUM(status='PASS') passed, SUM(status='FAIL') failed, ROUND(AVG(latency_ms),2) avg_latency FROM mcp_test_results WHERE created_at >= ${since} AND server_id IS NOT NULL GROUP BY server_id ORDER BY server_id`);
  const byTool = await query(`SELECT server_id, tool_name, COUNT(*) total, SUM(status='PASS') passed, SUM(status='FAIL') failed, ROUND(AVG(latency_ms),2) avg_latency FROM mcp_test_results WHERE created_at >= ${since} AND tool_name IS NOT NULL GROUP BY server_id, tool_name ORDER BY total DESC LIMIT 60`);
  const latRows = await query(`SELECT latency_ms FROM mcp_test_results WHERE created_at >= ${since} AND latency_ms IS NOT NULL ORDER BY latency_ms`);
  const lat = latRows.map(r => Number(r.latency_ms));
  const spanRows = await query(`SELECT latency_ms FROM mcp_trace_spans WHERE start_time >= ${since} AND kind = 'CLIENT' AND latency_ms IS NOT NULL ORDER BY latency_ms`);
  const spanLat = spanRows.map(r => Number(r.latency_ms));
  const trend = await query(`SELECT DATE(created_at) day, COUNT(*) total, SUM(status='PASS') passed, SUM(status='FAIL') failed FROM mcp_test_results WHERE created_at >= ${since} GROUP BY DATE(created_at) ORDER BY day`);
  const recentFailures = await query(`SELECT r.id, r.run_id, r.test_id, r.name, r.category, r.server_id, r.tool_name, r.severity, r.actual, r.created_at FROM mcp_test_results r WHERE r.status='FAIL' AND r.created_at >= ${since} ORDER BY r.id DESC LIMIT 25`);
  const runs = await listTestRuns({ limit: 30 });
  const n = Number(totals.total) || 0;
  const MIN_SAMPLES = 20;
  return {
    windowDays: Number(days) || 30,
    totals: { total: n, passed: Number(totals.passed) || 0, failed: Number(totals.failed) || 0, skipped: Number(totals.skipped) || 0, passPct: n ? Math.round(((Number(totals.passed) || 0) / n) * 1000) / 10 : null },
    latency: {
      testSamples: lat.length,
      avgMs: lat.length ? Math.round((lat.reduce((a, b) => a + b, 0) / lat.length) * 100) / 100 : null,
      p95Ms: lat.length >= MIN_SAMPLES ? percentile(lat, 95) : null,
      p99Ms: lat.length >= MIN_SAMPLES ? percentile(lat, 99) : null,
      mcpCallSamples: spanLat.length,
      mcpCallP95Ms: spanLat.length >= MIN_SAMPLES ? percentile(spanLat, 95) : null,
      mcpCallP99Ms: spanLat.length >= MIN_SAMPLES ? percentile(spanLat, 99) : null,
      note: `Percentiles are shown only with at least ${MIN_SAMPLES} samples.`
    },
    byCategory, byServer, byTool, trend, recentFailures, runs
  };
}

export async function saveToolSnapshot(serverId, tool, hash, isBaseline) {
  if (isBaseline) await query('UPDATE mcp_tool_registry SET is_baseline = 0 WHERE server_id = ? AND tool_name = ?', [serverId, tool.name]);
  await query('INSERT INTO mcp_tool_registry (server_id, tool_name, schema_hash, definition_json, is_baseline) VALUES (?,?,?,?,?)',
    [serverId, tool.name, hash, JSON.stringify(tool), isBaseline ? 1 : 0]);
}

export async function getBaselines(serverId) {
  const rows = await query('SELECT tool_name, schema_hash, definition_json, captured_at FROM mcp_tool_registry WHERE server_id = ? AND is_baseline = 1', [serverId]);
  return rows.map(r => ({ toolName: r.tool_name, hash: r.schema_hash, definition: parse(r.definition_json), capturedAt: r.captured_at }));
}

export { percentile };
