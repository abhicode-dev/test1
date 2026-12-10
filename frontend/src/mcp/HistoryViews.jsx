// Distributed tracing timeline, Execution History, Test Reports and GenAI Evaluation.
import React, { useEffect, useState } from 'react';
import { api } from '../api';
import { post, fmtMs, fmtTime, useAction, usePoll, StatusBadge, Json, ErrorBox, Busy, ServerSelect, Stat, Section } from './ui';

/** Waterfall of all spans in one trace (CLIENT → SERVER → TOOL → DB, AGENT, LLM, WORKFLOW). */
export function TraceTimeline({ traceId }) {
  const [trace, setTrace] = useState(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  useEffect(() => {
    if (!traceId) return;
    setTrace(null); setError(''); setSelected(null);
    api(`/api/mcp/traces/${traceId}`).then(setTrace).catch(e => setError(e.message));
  }, [traceId]);
  if (!traceId) return null;
  if (error) return <ErrorBox error={`Trace ${traceId}: ${error}`} />;
  if (!trace) return <p className="muted">Loading trace…</p>;
  const spans = trace.spans || [];
  const t0 = Math.min(...spans.map(s => Date.parse(s.startTime)));
  const t1 = Math.max(...spans.map(s => Date.parse(s.endTime || s.startTime) || Date.parse(s.startTime)));
  const total = Math.max(1, t1 - t0);
  const byId = new Map(spans.map(s => [s.spanId, s]));
  const depth = s => { let d = 0; let p = s.parentSpanId; while (p && byId.has(p) && d < 12) { d++; p = byId.get(p).parentSpanId; } return d; };
  return (
    <div className="mcp-trace">
      <div className="row gap wrap">
        <b>Trace</b><code>{trace.traceId}</code>
        {trace.correlationId && <small className="muted">correlation {trace.correlationId}</small>}
        <span className="mcp-badge neutral">{spans.length} spans</span>
        <span className="mcp-badge neutral">{total} ms</span>
        <span className="mcp-badge neutral">{new Set(spans.filter(s => s.serverId).map(s => s.serverId)).size} servers</span>
      </div>
      <div className="mcp-waterfall">
        {spans.map(s => {
          const start = Date.parse(s.startTime) - t0;
          const width = Math.max(0.6, ((s.latencyMs ?? 0) / total) * 100);
          return (
            <div key={s.spanId} className={`mcp-span ${selected === s.spanId ? 'active' : ''}`} onClick={() => setSelected(selected === s.spanId ? null : s.spanId)}>
              <div className="mcp-span-label" style={{ paddingLeft: depth(s) * 12 }}>
                <span className={`mcp-kind k-${String(s.kind).toLowerCase()}`}>{s.kind}</span>
                <span className="clip">{s.name}</span>
              </div>
              <div className="mcp-span-bar"><i className={s.status === 'ERROR' ? 'err' : ''} style={{ left: `${(start / total) * 100}%`, width: `${width}%` }} /></div>
              <div className="mcp-span-ms">{fmtMs(s.latencyMs)}</div>
              {selected === s.spanId && (
                <div className="mcp-span-detail" onClick={e => e.stopPropagation()}>
                  <p><b>span</b> {s.spanId} · <b>parent</b> {s.parentSpanId || '—'} · <b>status</b> {s.status}{s.serverId ? ` · ${s.serverId}` : ''}{s.toolName ? `/${s.toolName}` : ''}</p>
                  {s.error && <div className="mcp-error">{typeof s.error === 'string' ? s.error : JSON.stringify(s.error)}</div>}
                  <Json value={s.attributes} label="Attributes (redacted)" />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ExecutionHistoryView() {
  const [serverId, setServerId] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const log = usePoll(`/api/mcp/request-log?${serverId ? `serverId=${serverId}&` : ''}${errorsOnly ? 'status=error' : ''}`, 5000, [serverId, errorsOnly]);
  const traces = usePoll('/api/mcp/traces?limit=60', 8000);
  const runs = usePoll('/api/mcp/test-runs?limit=40');
  const [traceId, setTraceId] = useState('');
  const [traceInput, setTraceInput] = useState('');
  const [runDetail, setRunDetail] = useState(null);
  const { error, run } = useAction();
  return (
    <>
      <Section title="Distributed tracing" subtitle="Each agent request gets a trace ID and correlation ID; context propagates in MCP _meta so server, tool and DB spans join the client's trace. Attributes are redacted before storage.">
        <div className="mcp-form inline">
          <label className="grow">Open trace by ID<input className="mcp-input" value={traceInput} onChange={e => setTraceInput(e.target.value)} placeholder="32-hex trace id" /></label>
          <button className="primary" disabled={!traceInput} onClick={() => setTraceId(traceInput.trim())}>Open</button>
        </div>
        <ErrorBox error={traces.error} />
        <table className="mcp-table">
          <thead><tr><th>Started</th><th>Root</th><th>Spans</th><th>Servers</th><th>Status</th><th>Latency</th></tr></thead>
          <tbody>{(traces.data?.traces || []).map(t => (
            <tr key={t.traceId} className={`clickable ${traceId === t.traceId ? 'selected' : ''}`} onClick={() => setTraceId(t.traceId)}>
              <td>{new Date(t.startedAt).toLocaleTimeString()}</td><td className="wrap clip">{t.name}</td><td>{t.spanCount}</td>
              <td className="wrap">{(t.servers || []).join(', ') || '—'}</td><td><StatusBadge status={t.status} /></td><td>{fmtMs(t.latencyMs)}</td>
            </tr>
          ))}</tbody>
        </table>
        <TraceTimeline traceId={traceId} />
      </Section>
      <Section title="MCP request log" subtitle="Every client request made by the lab, the agents and the workflows (arguments redacted)."
        actions={<><ServerSelect value={serverId} onChange={setServerId} allowAll /><label className="mcp-check"><input type="checkbox" checked={errorsOnly} onChange={e => setErrorsOnly(e.target.checked)} /> Errors only</label></>}>
        <table className="mcp-table">
          <thead><tr><th>Time</th><th>Server</th><th>Method</th><th>Target</th><th>Transport</th><th>Result</th><th>Latency</th><th>Trace</th></tr></thead>
          <tbody>{(log.data?.log || []).map(e => (
            <tr key={e.id}>
              <td>{new Date(e.at).toLocaleTimeString()}</td><td>{e.serverId}</td><td>{e.method}</td>
              <td className="wrap">{e.tool || e.params?.target || ''} {e.params?.arguments && <code>{JSON.stringify(e.params.arguments)}</code>}</td>
              <td>{e.transport || '—'}</td>
              <td>{e.ok ? <StatusBadge status="OK" /> : <><StatusBadge status="FAIL" /><br /><small className="fail-text">{String(e.error || '').slice(0, 120)}</small></>}</td>
              <td>{fmtMs(e.latencyMs)}</td>
              <td>{e.traceId ? <button className="mcp-link" onClick={() => setTraceId(e.traceId)}>{e.traceId.slice(0, 8)}…</button> : '—'}</td>
            </tr>
          ))}</tbody>
        </table>
      </Section>
      <Section title="Test run history" subtitle="All suites (UI, API, node:test and pytest) are stored in mcp_test_runs / mcp_test_results." actions={<button className="secondary" onClick={runs.reload}>Refresh</button>}>
        <ErrorBox error={error} />
        <table className="mcp-table">
          <thead><tr><th>Run</th><th>Suite</th><th>Source</th><th>Total</th><th>Pass</th><th>Fail</th><th>Skip</th><th>Duration</th><th>When</th></tr></thead>
          <tbody>{(runs.data?.runs || []).map(r => (
            <tr key={r.id} className="clickable" onClick={() => run(async () => setRunDetail(await api(`/api/mcp/test-runs/${r.id}`)))}>
              <td>#{r.id}</td><td>{r.suite}</td><td>{r.source}</td><td>{r.total}</td><td className="pass-text">{r.passed}</td><td className={r.failed ? 'fail-text' : ''}>{r.failed}</td><td>{r.skipped}</td><td>{fmtMs(r.duration_ms)}</td><td>{fmtTime(r.created_at)}</td>
            </tr>
          ))}</tbody>
        </table>
        {runDetail && <div className="mcp-result">
          <h3>Run #{runDetail.id} — {runDetail.suite} <small className="muted">{runDetail.notes}</small></h3>
          <table className="mcp-table"><thead><tr><th>Test</th><th>Status</th><th>Actual</th><th>Latency</th></tr></thead>
            <tbody>{runDetail.results.map(x => <tr key={x.id}><td className="wrap"><code>{x.test_id}</code> {x.name}</td><td><StatusBadge status={x.status} /></td><td className="wrap clip">{x.actual}</td><td>{fmtMs(x.latency_ms)}</td></tr>)}</tbody></table>
        </div>}
      </Section>
    </>
  );
}

export function TestReportsView() {
  const [days, setDays] = useState(30);
  const { data, error, reload } = usePoll(`/api/mcp/reports?days=${days}`, 0, [days]);
  if (!data) return <><ErrorBox error={error} />{!error && <p className="muted">Building report from stored runs…</p>}</>;
  const maxDay = Math.max(1, ...data.trend.map(t => t.total));
  return (
    <>
      <Section title="MCP test report" subtitle="Computed from mcp_test_results and traced MCP calls. Nothing here is hard-coded."
        actions={<><select className="mcp-input" value={days} onChange={e => setDays(e.target.value)}>{[1, 7, 30, 90].map(d => <option key={d} value={d}>Last {d} day(s)</option>)}</select><button className="secondary" onClick={reload}>Refresh</button></>}>
        <div className="mcp-stats">
          <Stat label="Total tests" value={data.totals.total} />
          <Stat label="Passed" value={data.totals.passed} tone="ok" />
          <Stat label="Failed" value={data.totals.failed} tone={data.totals.failed ? 'bad' : ''} />
          <Stat label="Skipped / not tested" value={data.totals.skipped} />
          <Stat label="Pass rate" value={data.totals.passPct === null ? '—' : `${data.totals.passPct}%`} />
          <Stat label="Avg test latency" value={fmtMs(data.latency.avgMs)} />
          <Stat label="Test P95 / P99" value={`${fmtMs(data.latency.p95Ms)} / ${fmtMs(data.latency.p99Ms)}`} hint={`${data.latency.testSamples} samples`} />
          <Stat label="MCP call P95 / P99" value={`${fmtMs(data.latency.mcpCallP95Ms)} / ${fmtMs(data.latency.mcpCallP99Ms)}`} hint={`${data.latency.mcpCallSamples} traced calls`} />
        </div>
        <p className="muted">{data.latency.note}</p>
      </Section>
      <div className="mcp-grid-2">
        <Section title="By category">
          <table className="mcp-table"><thead><tr><th>Category</th><th>Total</th><th>Pass</th><th>Fail</th><th>Skip</th></tr></thead>
            <tbody>{data.byCategory.map(c => <tr key={c.category}><td>{c.category}</td><td>{c.total}</td><td className="pass-text">{c.passed}</td><td className={c.failed ? 'fail-text' : ''}>{c.failed}</td><td>{c.skipped}</td></tr>)}</tbody></table>
        </Section>
        <Section title="By server">
          <table className="mcp-table"><thead><tr><th>Server</th><th>Total</th><th>Pass</th><th>Fail</th><th>Avg latency</th></tr></thead>
            <tbody>{data.byServer.map(s => <tr key={s.server_id}><td>{s.server_id}</td><td>{s.total}</td><td className="pass-text">{s.passed}</td><td className={s.failed ? 'fail-text' : ''}>{s.failed}</td><td>{fmtMs(s.avg_latency)}</td></tr>)}</tbody></table>
        </Section>
      </div>
      <Section title="By tool">
        <table className="mcp-table"><thead><tr><th>Server</th><th>Tool</th><th>Total</th><th>Pass</th><th>Fail</th><th>Avg latency</th></tr></thead>
          <tbody>{data.byTool.map(t => <tr key={`${t.server_id}/${t.tool_name}`}><td>{t.server_id}</td><td>{t.tool_name}</td><td>{t.total}</td><td className="pass-text">{t.passed}</td><td className={t.failed ? 'fail-text' : ''}>{t.failed}</td><td>{fmtMs(t.avg_latency)}</td></tr>)}</tbody></table>
      </Section>
      <div className="mcp-grid-2">
        <Section title="Daily trend">
          <div className="mcp-hist">{data.trend.map(t => (
            <div key={t.day} className="mcp-hist-row"><span>{new Date(t.day).toLocaleDateString()}</span>
              <div><i style={{ width: `${(t.passed / maxDay) * 100}%` }} /><i className="err" style={{ width: `${(t.failed / maxDay) * 100}%` }} /></div>
              <b>{t.passed}/{t.total}</b></div>
          ))}</div>
        </Section>
        <Section title="Recent failures">
          <table className="mcp-table"><thead><tr><th>When</th><th>Category</th><th>Test</th><th>Actual</th></tr></thead>
            <tbody>{data.recentFailures.length ? data.recentFailures.map((f, i) => <tr key={i}><td>{fmtTime(f.created_at)}</td><td>{f.category}</td><td className="wrap"><code>{f.test_id}</code> {f.name}</td><td className="wrap clip">{f.actual}</td></tr>) : <tr><td colSpan={4} className="empty">No failures in this window</td></tr>}</tbody></table>
        </Section>
      </div>
    </>
  );
}

export function GenAiEvalView() {
  const { data: ds } = usePoll('/api/mcp/genai/dataset');
  const runs = usePoll('/api/mcp/genai/runs');
  const [form, setForm] = useState({ target: 'mcp_agent_planner', useJudge: false });
  const [out, setOut] = useState(null);
  const [open, setOpen] = useState(null);
  const { busy, error, run } = useAction();
  return (
    <>
      <Section title="GenAI evaluation — golden dataset" subtitle="Deterministic metrics (fact coverage, forbidden content, numeric grounding) plus an optional Claude judge. The judge is visible: its exact prompt, raw response, model and token usage are shown. A judge failure is reported as an error, never replaced by another scorer.">
        <div className="mcp-form inline">
          <label>Answer source<select className="mcp-input" value={form.target} onChange={e => setForm({ ...form, target: e.target.value })}>{(ds?.targets || []).map(t => <option key={t}>{t}</option>)}</select></label>
          <label className="mcp-check"><input type="checkbox" disabled={!ds?.judge?.available} checked={form.useJudge} onChange={e => setForm({ ...form, useJudge: e.target.checked })} /> Claude judge {ds?.judge?.available ? `(${ds.judge.model})` : '(API key not configured)'}</label>
          <button className="primary" disabled={busy} onClick={() => run(async () => { setOut(await post('/api/mcp/genai/run', form)); runs.reload(); })}>Run evaluation</button>
        </div>
        <p className="muted">{ds?.cases?.length} cases in {ds?.name} v{ds?.version}. Regression compares each case with the previous run of the same answer source.</p>
        <Busy busy={busy} label="Generating answers and evaluating…" /><ErrorBox error={error} />
        {out && <>
          <div className="mcp-stats">
            <Stat label="Cases" value={out.summary.total} /><Stat label="Passed" value={out.summary.passed} tone="ok" />
            <Stat label="Failed" value={out.summary.failed} tone={out.summary.failed ? 'bad' : ''} /><Stat label="Judge errors" value={out.summary.notTested} />
            <Stat label="Regressions" value={out.summary.regressions.length} tone={out.summary.regressions.length ? 'bad' : ''} hint={out.previousRunId ? `vs run #${out.previousRunId}` : 'first run for this source'} />
            {out.judge && <Stat label="Judge tokens" value={`${out.judge.usage.input_tokens}/${out.judge.usage.output_tokens}`} hint={`${out.judge.usage.calls} calls · cost ${out.judge.cost}`} />}
          </div>
          <table className="mcp-table">
            <thead><tr><th>Case</th><th>Question</th><th>Status</th><th>Score</th><th>Regression</th><th>Metrics</th></tr></thead>
            <tbody>{out.results.map(r => (
              <React.Fragment key={r.testId}>
                <tr className="clickable" onClick={() => setOpen(open === r.testId ? null : r.testId)}>
                  <td><code>{r.testId}</code></td><td className="wrap">{r.name}</td><td><StatusBadge status={r.status} /></td>
                  <td>{r.evidence?.score ?? '—'}{r.evidence?.previousScore !== null && r.evidence?.previousScore !== undefined ? <small className="muted"> (was {r.evidence.previousScore})</small> : ''}</td>
                  <td><StatusBadge status={r.evidence?.regression} /></td>
                  <td className="wrap">{(r.evidence?.metrics || []).map(m => <span key={m.metric} className={`mcp-badge ${m.status === 'PASS' ? 'ok' : m.status === 'ERROR' ? 'warn' : 'bad'}`}>{m.metric} {m.score ?? 'err'}</span>)}</td>
                </tr>
                {open === r.testId && <tr className="mcp-expanded"><td colSpan={6}>
                  <p><b>Answer:</b></p><pre className="mcp-pre">{r.actual}</pre>
                  <p><b>Reference context:</b> {r.evidence?.context}</p>
                  {(r.evidence?.metrics || []).map(m => (
                    <div key={m.metric} className="mcp-metric">
                      <b>{m.metric}</b> · {m.evaluator} · score {m.score ?? '—'} (threshold {m.threshold}) · <StatusBadge status={m.status} /><p>{m.reason}</p>
                      {m.judge && <><Json value={m.judge.prompt} label="Judge prompt (exact)" collapsed /><Json value={m.judge.rawResponse} label="Judge raw response" collapsed /><small className="muted">model {m.judge.model} · {fmtMs(m.judge.latencyMs)} · tokens {m.judge.usage?.input_tokens}/{m.judge.usage?.output_tokens}</small></>}
                    </div>
                  ))}
                </td></tr>}
              </React.Fragment>
            ))}</tbody>
          </table>
        </>}
      </Section>
      <Section title="Previous evaluation runs">
        <table className="mcp-table"><thead><tr><th>Run</th><th>Notes</th><th>Total</th><th>Pass</th><th>Fail</th><th>When</th></tr></thead>
          <tbody>{(runs.data?.runs || []).map(r => <tr key={r.id}><td>#{r.id}</td><td>{r.notes}</td><td>{r.total}</td><td className="pass-text">{r.passed}</td><td className={r.failed ? 'fail-text' : ''}>{r.failed}</td><td>{fmtTime(r.created_at)}</td></tr>)}</tbody></table>
      </Section>
    </>
  );
}
