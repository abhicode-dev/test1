// Protocol, Transport, Security, Fault Injection, Contract and Performance testing views.
import React, { useState } from 'react';
import { api } from '../api';
import { post, del, fmtMs, useAction, usePoll, StatusBadge, Json, ErrorBox, Busy, ServerSelect, Stat, Section, SuiteRunner, SuiteResults } from './ui';

export function ProtocolTestingView() {
  const { data } = usePoll('/api/mcp/capabilities');
  return (
    <>
      <SuiteRunner suite="protocol" title="Advanced protocol testing" options={['liveLlm']}
        subtitle="Lifecycle, version negotiation, capabilities, notifications, progress, logging, cancellation, concurrency, pagination, structured output, sampling, elicitation, roots, subscriptions and error handling — each executed over a real MCP session and validated." />
      <Section title="Capability matrix" subtitle="Status labels: Implemented · Supported but not configured · Unsupported by current implementation · Not tested.">
        <table className="mcp-table"><thead><tr><th>Capability</th><th>Status</th><th>Covered by</th><th>Notes</th></tr></thead>
          <tbody>{(data?.matrix || []).map(r => <tr key={r.feature}><td className="wrap">{r.feature}</td><td>{r.status}</td><td>{(r.tests || []).join(', ') || '—'}</td><td className="wrap">{r.notes || ''}</td></tr>)}</tbody></table>
      </Section>
    </>
  );
}

export function TransportTestingView() {
  const [transport, setTransport] = useState('');
  return (
    <SuiteRunner suite="transport" extraBody={{ transport: transport || undefined }} title="Transport testing"
      subtitle="STDIO (child process, stdout hygiene, crash and restart, malformed output, slow start) and Streamable HTTP (sessions, auth, headers, kill/restart of an isolated host, malformed JSON). Legacy SSE is not used.">
      <div className="mcp-form inline">
        <label>Transport<select className="mcp-input" value={transport} onChange={e => setTransport(e.target.value)}><option value="">Both</option><option value="stdio">STDIO only</option><option value="http">Streamable HTTP only</option></select></label>
        <small className="muted">The full transport suite takes about 30–40 s.</small>
      </div>
    </SuiteRunner>
  );
}

export function SecurityTestingView() {
  const { data } = usePoll('/api/mcp/suites');
  const [selected, setSelected] = useState([]);
  const { busy, error, run } = useAction();
  const [result, setResult] = useState(null);
  const [liveLlm, setLiveLlm] = useState(false);
  const toggle = id => setSelected(selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id]);
  return (
    <Section title="Security lab" subtitle="Each scenario executes real MCP traffic with specific principals and tokens. Severity is the impact if the test fails."
      actions={<>
        <label className="mcp-check"><input type="checkbox" checked={liveLlm} onChange={e => setLiveLlm(e.target.checked)} /> Use Claude for agent scenarios</label>
        <button className="secondary" disabled={busy || !selected.length} onClick={() => run(async () => setResult(await post('/api/mcp/suites/security/run', { filter: selected, liveLlm })))}>Run selected ({selected.length})</button>
        <button className="primary" disabled={busy} onClick={() => run(async () => setResult(await post('/api/mcp/suites/security/run', { liveLlm })))}>Run all</button>
      </>}>
      <div className="mcp-sec-grid">
        {(data?.security || []).map(t => (
          <label key={t.id} className={`mcp-sec-card ${selected.includes(t.id) ? 'active' : ''}`}>
            <input type="checkbox" checked={selected.includes(t.id)} onChange={() => toggle(t.id)} />
            <div><div className="row gap"><code>{t.id}</code><StatusBadge status={t.severity} /></div><b>{t.name}</b><small>{t.objective}</small></div>
          </label>
        ))}
      </div>
      <Busy busy={busy} /><ErrorBox error={error} />
      <SuiteResults result={result} />
    </Section>
  );
}

export function FaultInjectionView() {
  const { data, reload } = usePoll('/api/mcp/faults', 4000);
  const [manual, setManual] = useState({ type: 'slow_server', serverId: 'credit', toolName: '', config: '{"delayMs": 2000}' });
  const [results, setResults] = useState({});
  const { busy, error, run, setError } = useAction();
  const runScenario = type => run(async () => { const r = await post(`/api/mcp/faults/scenarios/${type}/run`); setResults(prev => ({ ...prev, [type]: r })); reload(); });
  async function enable() {
    let config;
    try { config = JSON.parse(manual.config || '{}'); } catch (e) { setError(`config is not valid JSON: ${e.message}`); return; }
    await run(async () => { await post('/api/mcp/faults', { ...manual, toolName: manual.toolName || undefined, config }); reload(); });
  }
  return (
    <>
      <Section title="Controlled fault scenarios" subtitle="Each scenario: enable a scoped fault → execute a real MCP call → compare with the expected behaviour → disable → verify recovery. Faults live in memory and never write banking data."
        actions={<button className="primary" disabled={busy} onClick={() => run(async () => { const r = await post('/api/mcp/suites/fault/run'); const map = {}; r.results.forEach(x => { map[x.testId.replace('F-', '')] = { ...x.evidence, status: x.status }; }); setResults(map); })}>Run all scenarios</button>}>
        <Busy busy={busy} /><ErrorBox error={error} />
        <table className="mcp-table">
          <thead><tr><th>Fault</th><th>Phase</th><th>Target</th><th>Expected</th><th>Result</th><th>Recovery</th><th /></tr></thead>
          <tbody>{Object.entries(data?.scenarios || {}).map(([type, s]) => {
            const r = results[type];
            return (
              <tr key={type}>
                <td><b>{data.types[type]?.label || type}</b><br /><code>{type}</code></td>
                <td>{data.types[type]?.phase || 'test'}</td>
                <td>{s.serverId}{s.toolName ? `/${s.toolName}` : ''}</td>
                <td className="wrap">{s.expected}</td>
                <td className="wrap">{r ? <><StatusBadge status={r.status} /> <small>{r.actual}</small>{r.evidence && <Json value={r.evidence} label="evidence" collapsed />}</> : '—'}</td>
                <td>{r?.recovery ? <><StatusBadge status={r.recovery.status} /> <small>{fmtMs(r.recovery.latencyMs)}</small></> : '—'}</td>
                <td><button className="secondary" disabled={busy} onClick={() => runScenario(type)}>Run</button></td>
              </tr>
            );
          })}</tbody>
        </table>
      </Section>
      <Section title="Manual fault switchboard" subtitle="Enable a fault, then exercise the server from the Tools Explorer or Agent tabs. Remember to disable it.">
        <div className="mcp-form inline">
          <label>Type<select className="mcp-input" value={manual.type} onChange={e => setManual({ ...manual, type: e.target.value })}>{Object.entries(data?.types || {}).map(([k, v]) => <option key={k} value={k}>{v.label} ({v.phase})</option>)}</select></label>
          <label>Server<ServerSelect value={manual.serverId} onChange={v => setManual({ ...manual, serverId: v })} /></label>
          <label>Tool (optional)<input className="mcp-input" value={manual.toolName} onChange={e => setManual({ ...manual, toolName: e.target.value })} /></label>
          <label className="grow">Config JSON<input className="mcp-input" value={manual.config} onChange={e => setManual({ ...manual, config: e.target.value })} /></label>
          <button className="primary" disabled={busy} onClick={enable}>Enable</button>
          <button className="secondary" disabled={busy} onClick={() => run(async () => { await del('/api/mcp/faults'); reload(); })}>Disable all</button>
        </div>
        <table className="mcp-table"><thead><tr><th>ID</th><th>Type</th><th>Target</th><th>Config</th><th>Hits</th><th /></tr></thead>
          <tbody>{(data?.active || []).length ? data.active.map(f => <tr key={f.id}><td><code>{f.id}</code></td><td>{f.type}</td><td>{f.serverId}{f.toolName ? `/${f.toolName}` : ''}</td><td><code>{JSON.stringify(f.config)}</code></td><td>{f.hits}</td><td><button className="secondary" onClick={() => run(async () => { await del(`/api/mcp/faults/${f.id}`); reload(); })}>Disable</button></td></tr>) : <tr><td colSpan={6} className="empty">No active faults</td></tr>}</tbody></table>
      </Section>
    </>
  );
}

export function ContractTestingView() {
  const [serverId, setServerId] = useState('loans');
  const [cmp, setCmp] = useState(null);
  const [preview, setPreview] = useState(null);
  const [pform, setPform] = useState({ toolName: 'get_customer_loans', mutation: 'add_required_param' });
  const [captured, setCaptured] = useState(null);
  const { busy, error, run } = useAction();
  return (
    <>
      <Section title="Baselines & backward compatibility" subtitle="Snapshots of discovered tool contracts are stored in MySQL (mcp_tool_registry). Comparisons classify every change as breaking or compatible."
        actions={<>
          <button className="secondary" disabled={busy} onClick={() => run(async () => setCaptured((await post('/api/mcp/contract/baselines')).captured))}>Capture baselines (all servers)</button>
          <ServerSelect value={serverId} onChange={setServerId} />
          <button className="primary" disabled={busy} onClick={() => run(async () => setCmp((await api(`/api/mcp/contract/compare/${serverId}`)).comparison))}>Compare with baseline</button>
        </>}>
        <Busy busy={busy} /><ErrorBox error={error} />
        {captured && <p className="muted">Captured: {Object.entries(captured).map(([k, v]) => `${k} (${v})`).join(', ')}</p>}
        {cmp && <table className="mcp-table"><thead><tr><th>Tool</th><th>Status</th><th>Changes</th><th>Baseline</th></tr></thead>
          <tbody>{cmp.map(c => <tr key={c.toolName}><td>{c.toolName}</td><td><StatusBadge status={c.status} /></td><td className="wrap">{c.changes.map(x => `${x.path}: ${x.change}${x.breaking ? ' [BREAKING]' : ''}`).join('; ') || '—'}</td><td>{c.baselineCapturedAt ? new Date(c.baselineCapturedAt).toLocaleString() : 'no baseline'}</td></tr>)}</tbody></table>}
      </Section>
      <Section title="Change preview (private server instance)" subtitle="Applies a mutation to an isolated copy of the server and diffs the before/after definitions. Live servers are not touched.">
        <div className="mcp-form inline">
          <label>Server<ServerSelect value={serverId} onChange={setServerId} /></label>
          <label>Tool<input className="mcp-input" value={pform.toolName} onChange={e => setPform({ ...pform, toolName: e.target.value })} /></label>
          <label>Mutation<select className="mcp-input" value={pform.mutation} onChange={e => setPform({ ...pform, mutation: e.target.value })}>{['add_required_param', 'add_optional_param', 'change_param_type', 'change_description', 'remove_tool'].map(m => <option key={m}>{m}</option>)}</select></label>
          <button className="primary" disabled={busy} onClick={() => run(async () => setPreview(await post('/api/mcp/contract/preview', { serverId, ...pform })))}>Preview diff</button>
        </div>
        {preview && <>
          <div className="row gap"><StatusBadge status={preview.diff.status} /><span className="mcp-badge neutral">list_changed notifications: {preview.listChangedNotifications}</span></div>
          <ul className="mcp-changes">{preview.diff.changes.map((c, i) => <li key={i} className={c.breaking ? 'fail-text' : ''}>{c.path}: {c.change}{c.breaking ? ' — BREAKING' : ''}</li>)}</ul>
          <div className="mcp-grid-2"><Json value={preview.before} label="Before" collapsed /><Json value={preview.after} label="After" collapsed /></div>
        </>}
      </Section>
      <SuiteRunner suite="contract" title="Contract lint & compatibility suite" subtitle="Lints every tool (naming, descriptions, schema types, outputSchema compiles, annotations) and checks compatibility against stored baselines." />
    </>
  );
}

export function PerformanceTestingView() {
  const { data } = usePoll('/api/mcp/performance/targets');
  const [form, setForm] = useState({ serverId: 'customer', requests: 100, concurrency: 5, slaP95Ms: 1000, maxErrorRatePct: 1 });
  const [result, setResult] = useState(null);
  const { busy, error, run } = useAction();
  const maxCount = Math.max(1, ...(result?.histogram || []).map(h => h.count));
  return (
    <Section title="Performance & load testing" subtitle={`Read-only tools only. Safety limits: ≤ ${data?.limits?.maxRequests ?? 500} requests, ≤ ${data?.limits?.maxConcurrency ?? 20} concurrent. P95 needs ≥ 20 samples, P99 ≥ 100.`}>
      <div className="mcp-form inline">
        <label>Server<ServerSelect value={form.serverId} onChange={v => setForm({ ...form, serverId: v })} /></label>
        <label>Tool<input className="mcp-input" value={data?.targets?.[form.serverId]?.[0] || ''} readOnly /></label>
        <label>Requests<input className="mcp-input" type="number" value={form.requests} onChange={e => setForm({ ...form, requests: e.target.value })} /></label>
        <label>Concurrency<input className="mcp-input" type="number" value={form.concurrency} onChange={e => setForm({ ...form, concurrency: e.target.value })} /></label>
        <label>P95 SLA ms<input className="mcp-input" type="number" value={form.slaP95Ms} onChange={e => setForm({ ...form, slaP95Ms: e.target.value })} /></label>
        <label>Max error %<input className="mcp-input" type="number" value={form.maxErrorRatePct} onChange={e => setForm({ ...form, maxErrorRatePct: e.target.value })} /></label>
        <button className="primary" disabled={busy} onClick={() => run(async () => setResult(await post('/api/mcp/performance/run', form)))}>Run load test</button>
      </div>
      <Busy busy={busy} label="Sending requests…" /><ErrorBox error={error} />
      {result && <>
        <div className="row gap"><StatusBadge status={result.status} /><b>{result.verdict}</b></div>
        <div className="mcp-stats">
          <Stat label="Connection" value={fmtMs(result.connectionLatencyMs)} />
          <Stat label="Discovery" value={fmtMs(result.discoveryLatencyMs)} />
          <Stat label="Avg" value={fmtMs(result.invocation.avgMs)} />
          <Stat label="P50" value={fmtMs(result.invocation.p50Ms)} />
          <Stat label="P95" value={fmtMs(result.invocation.p95Ms)} hint={result.invocation.p95Ms === null ? 'not enough samples' : ''} />
          <Stat label="P99" value={fmtMs(result.invocation.p99Ms)} hint={result.invocation.p99Ms === null ? 'not enough samples' : ''} />
          <Stat label="Throughput" value={`${result.throughputRps} req/s`} />
          <Stat label="Errors" value={`${result.errorCount} (${result.errorRatePct}%)`} tone={result.errorCount ? 'bad' : ''} />
        </div>
        <div className="mcp-hist">{result.histogram.map(h => <div key={h.le} className="mcp-hist-row"><span>{h.le} ms</span><div><i style={{ width: `${(h.count / maxCount) * 100}%` }} /></div><b>{h.count}</b></div>)}</div>
        {result.sampleErrors?.length > 0 && <Json value={result.sampleErrors} label="Sample errors" />}
      </>}
    </Section>
  );
}
