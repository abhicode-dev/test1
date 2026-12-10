// Overview, Server Management and the Tools / Resources / Prompts explorers.
import React, { useEffect, useState } from 'react';
import { api } from '../api';
import {
  post, fmtMs, fmtTime, useAction, usePoll, StatusBadge, Dot, Json, ErrorBox, Busy,
  ServerSelect, Stat, Section
} from './ui';

// ----------------------------------------------------------------------------- Overview

export function OverviewView({ goTo }) {
  const { data, error } = usePoll('/api/mcp/overview', 5000);
  const { data: report } = usePoll('/api/mcp/reports?days=30');
  const { data: caps } = usePoll('/api/mcp/capabilities');
  if (!data) return <><ErrorBox error={error} />{!error && <p className="muted">Loading live MCP state…</p>}</>;
  const connected = data.servers.filter(s => s.status === 'CONNECTED').length;
  const capCounts = (caps?.matrix || []).reduce((a, r) => ({ ...a, [r.status]: (a[r.status] || 0) + 1 }), {});
  return (
    <>
      <div className="mcp-stats">
        <Stat label="MCP servers connected" value={`${connected} / ${data.servers.length}`} hint="managed client connections" />
        <Stat label="Active host sessions" value={Object.values(data.sessions).reduce((a, b) => a + b, 0)} hint="Streamable HTTP sessions on /mcp" />
        <Stat label="Tests (30 days)" value={report?.totals?.total ?? '—'} hint={report ? `${report.totals.passPct ?? 0}% pass` : ''} />
        <Stat label="MCP call P95" value={fmtMs(report?.latency?.mcpCallP95Ms)} hint={report?.latency ? `${report.latency.mcpCallSamples} traced calls` : ''} />
        <Stat label="Active faults" value={data.activeFaults.length} tone={data.activeFaults.length ? 'bad' : ''} hint={data.runningSuite ? `running: ${data.runningSuite}` : 'no suite running'} />
        <Stat label="Claude" value={data.llm.available ? 'Configured' : 'Not configured'} hint={data.llm.model || 'deterministic modes only'} />
      </div>
      <Section title="Servers" subtitle="Live status from the MCP client manager. Click a server to manage it.">
        <div className="mcp-server-grid">
          {data.servers.map(s => (
            <button key={s.id} className="mcp-server-card" onClick={() => goTo('Server Management', s.id)}>
              <div className="row"><Dot status={s.status} /><b>{s.name}</b></div>
              <small>{s.id} · {s.transport.toUpperCase()} · {s.principal}</small>
              <div className="row gap"><StatusBadge status={s.status} /><StatusBadge status={s.breaker.state} /></div>
              <small>{s.counts.tools ?? '?'} tools · v{s.protocolVersion || '—'} · last call {s.lastExecutionAt ? new Date(s.lastExecutionAt).toLocaleTimeString() : '—'}</small>
              {s.lastError && <small className="fail-text">{s.lastError}</small>}
            </button>
          ))}
        </div>
      </Section>
      <Section title="Capability status" subtitle="Every MCP capability is labelled from what is actually implemented and tested.">
        <div className="row gap wrap">{Object.entries(capCounts).map(([k, v]) => <span key={k} className="mcp-badge neutral">{k}: {v}</span>)}</div>
        <table className="mcp-table"><thead><tr><th>Capability</th><th>Status</th><th>Tests</th></tr></thead>
          <tbody>{(caps?.matrix || []).map(r => <tr key={r.feature}><td className="wrap">{r.feature}</td><td>{r.status}</td><td>{(r.tests || []).join(', ') || '—'}</td></tr>)}</tbody></table>
      </Section>
      <Section title="Tracing & agent trace health">
        <div className="mcp-stats">
          <Stat label="Traces in memory" value={data.tracer.inMemoryTraces} />
          <Stat label="Span persistence errors" value={data.tracer.persistErrors} tone={data.tracer.persistErrors ? 'bad' : ''} hint={data.tracer.lastPersistError || ''} />
          <Stat label="Agent runs stored" value={data.agentTraceHealth.storedRuns} hint={`max ${data.agentTraceHealth.maxRuns}`} />
          <Stat label="Missing agent-trace writes" value={data.agentTraceHealth.missingTraceWrites} hint={data.agentTraceHealth.lastProblem || 'none'} />
        </div>
      </Section>
    </>
  );
}

// ----------------------------------------------------------------------------- Server management

export function ServerManagementView({ initialServer }) {
  const [serverId, setServerId] = useState(initialServer || 'customer');
  const { data: server, reload, error: loadError } = usePoll(`/api/mcp/servers/${serverId}`, 4000, [serverId]);
  const { data: principals } = usePoll('/api/mcp/principals');
  const { data: events, reload: reloadEvents } = usePoll(`/api/mcp/servers/${serverId}/events`, 4000, [serverId]);
  const { data: frames, reload: reloadFrames } = usePoll(`/api/mcp/servers/${serverId}/frames?limit=30`, 0, [serverId]);
  const [transport, setTransport] = useState('http');
  const [principalId, setPrincipalId] = useState('');
  const [samplingMode, setSamplingMode] = useState('anthropic');
  const [breaker, setBreaker] = useState({ failureThreshold: 3, resetTimeoutMs: 10000 });
  const [logLevel, setLogLevel] = useState('info');
  const { busy, error, run } = useAction();
  const [last, setLast] = useState(null);
  useEffect(() => { if (server) { setTransport(server.transport); setPrincipalId(server.principal); setSamplingMode(server.samplingMode); } }, [server?.id]); // eslint-disable-line
  const act = (label, fn) => run(async () => { const r = await fn(); setLast({ label, r }); await reload(); reloadEvents(); reloadFrames(); });

  return (
    <>
      <Section title="Connection" subtitle="Real connect / disconnect / reconnect through the MCP client. STDIO spawns a child process; HTTP opens a Streamable HTTP session."
        actions={<ServerSelect value={serverId} onChange={setServerId} />}>
        <ErrorBox error={loadError} />
        {server && (
          <div className="mcp-grid-2">
            <div>
              <div className="mcp-kv">
                <span>Status</span><b><Dot status={server.status} /> <StatusBadge status={server.status} /></b>
                <span>Server info</span><b>{server.serverInfo ? `${server.serverInfo.name} ${server.serverInfo.version}` : '—'}</b>
                <span>Protocol version</span><b>{server.protocolVersion || '—'} <small className="muted">(client latest {server.clientLatestProtocolVersion})</small></b>
                <span>Transport</span><b>{server.transport}{server.pid ? ` · pid ${server.pid}` : ''}{server.sessionId ? ` · session ${server.sessionId.slice(0, 8)}…` : ''}</b>
                <span>Principal</span><b>{server.principal}</b>
                <span>Connect latency</span><b>{fmtMs(server.connectLatencyMs)}</b>
                <span>Last connected</span><b>{fmtTime(server.lastConnectedAt)}</b>
                <span>Last execution</span><b>{fmtTime(server.lastExecutionAt)}</b>
                <span>Circuit breaker</span><b><StatusBadge status={server.breaker.state} /> {server.breaker.consecutiveFailures} consecutive failures</b>
                <span>Last error</span><b className={server.lastError ? 'fail-text' : ''}>{server.lastError || '—'}</b>
              </div>
            </div>
            <div>
              <div className="mcp-form">
                <label>Transport<select className="mcp-input" value={transport} onChange={e => setTransport(e.target.value)}><option value="http">Streamable HTTP</option><option value="stdio">STDIO</option></select></label>
                <label>Principal (authorisation identity)<select className="mcp-input" value={principalId} onChange={e => setPrincipalId(e.target.value)}>{(principals?.principals || []).map(p => <option key={p.id} value={p.id}>{p.id} — {p.label}</option>)}</select></label>
                <label>Sampling handler<select className="mcp-input" value={samplingMode} onChange={e => setSamplingMode(e.target.value)}>{['anthropic', 'deterministic', 'fail', 'malformed'].map(m => <option key={m}>{m}</option>)}</select></label>
              </div>
              <div className="btn-row wrap">
                <button className="primary" disabled={busy} onClick={() => act('connect', () => post(`/api/mcp/servers/${serverId}/connect`, { transport, principalId, samplingMode }))}>Connect</button>
                <button className="secondary" disabled={busy} onClick={() => act('reconnect', () => post(`/api/mcp/servers/${serverId}/reconnect`, { transport, principalId, samplingMode }))}>Reconnect</button>
                <button className="secondary" disabled={busy} onClick={() => act('disconnect', () => post(`/api/mcp/servers/${serverId}/disconnect`))}>Disconnect</button>
                <button className="secondary" disabled={busy} onClick={() => act('ping', () => post(`/api/mcp/servers/${serverId}/ping`))}>Ping</button>
                <button className="secondary danger" disabled={busy} onClick={() => act('crash', () => post(`/api/mcp/servers/${serverId}/crash`))}>Simulate crash</button>
                <button className="secondary" disabled={busy} onClick={() => act('reset', () => post(`/api/mcp/servers/${serverId}/reset`))}>Reset</button>
              </div>
              <div className="mcp-form inline">
                <label>Breaker threshold<input className="mcp-input" type="number" min="1" max="20" value={breaker.failureThreshold} onChange={e => setBreaker({ ...breaker, failureThreshold: e.target.value })} /></label>
                <label>Cool-down ms<input className="mcp-input" type="number" min="100" value={breaker.resetTimeoutMs} onChange={e => setBreaker({ ...breaker, resetTimeoutMs: e.target.value })} /></label>
                <button className="secondary" disabled={busy} onClick={() => act('configure breaker', () => post(`/api/mcp/servers/${serverId}/configure`, { breaker: { ...breaker, reset: true } }))}>Apply &amp; reset breaker</button>
              </div>
              <div className="mcp-form inline">
                <label>Server log level<select className="mcp-input" value={logLevel} onChange={e => setLogLevel(e.target.value)}>{['debug', 'info', 'notice', 'warning', 'error'].map(l => <option key={l}>{l}</option>)}</select></label>
                <button className="secondary" disabled={busy} onClick={() => act('logging/setLevel', () => post(`/api/mcp/servers/${serverId}/logging-level`, { level: logLevel }))}>Set level</button>
              </div>
              <Busy busy={busy} /><ErrorBox error={error} />
              {last && <Json value={last.r} label={`Result of ${last.label}`} collapsed />}
            </div>
          </div>
        )}
      </Section>
      <div className="mcp-grid-2">
        <Section title="Client events" subtitle="Connection, notification, log, sampling and elicitation events.">
          <div className="mcp-events">{(events?.events || []).map((e, i) => <div key={i}><code>{new Date(e.at).toLocaleTimeString()}</code> <b>{e.type}</b> <small>{JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => !['type', 'at'].includes(k)))).slice(0, 220)}</small></div>)}</div>
        </Section>
        <Section title="JSON-RPC frames" subtitle="Actual protocol messages on the managed connection (redacted)." actions={<button className="secondary" onClick={reloadFrames}>Refresh</button>}>
          <div className="mcp-events">{(frames?.frames || []).map((f, i) => <div key={i}><code>{f.direction === 'out' ? '→' : '←'} {new Date(f.at).toLocaleTimeString()}</code> <small>{JSON.stringify(f.message).slice(0, 260)}</small></div>)}</div>
        </Section>
      </div>
    </>
  );
}

// ----------------------------------------------------------------------------- Tools explorer

function exampleFor(schema) {
  if (!schema) return null;
  if (schema.default !== undefined) return schema.default;
  if (schema.enum) return schema.enum[0];
  switch (Array.isArray(schema.type) ? schema.type[0] : schema.type) {
    case 'integer': case 'number': return schema.minimum ?? 1;
    case 'boolean': return false;
    case 'array': return [];
    case 'object': return {};
    default: return '';
  }
}
const argsTemplate = tool => {
  const props = tool?.inputSchema?.properties || {};
  const req = new Set(tool?.inputSchema?.required || []);
  return JSON.stringify(Object.fromEntries(Object.entries(props).filter(([k]) => req.has(k)).map(([k, s]) => [k, k.includes('customer_id') ? 1 : k === 'loan_id' || k === 'account_id' ? 1 : exampleFor(s)])), null, 2);
};

export function ToolsExplorerView() {
  const [serverId, setServerId] = useState('customer');
  const [disc, setDisc] = useState(null);
  const [tool, setTool] = useState(null);
  const [argsText, setArgsText] = useState('{}');
  const [result, setResult] = useState(null);
  const [opts, setOpts] = useState({ timeoutMs: 15000, validateInput: false });
  const { busy, error, run, setError } = useAction();
  const discover = force => run(async () => { const d = await api(`/api/mcp/servers/${serverId}/discover?force=${force}`); setDisc(d); const t = d.tools?.[0]; setTool(t || null); setArgsText(argsTemplate(t)); setResult(null); });
  useEffect(() => { discover(false); }, [serverId]); // eslint-disable-line
  const pending = usePoll('/api/mcp/elicitations/pending', busy ? 1500 : 0, [busy]);

  async function call() {
    let args;
    try { args = JSON.parse(argsText || '{}'); } catch (e) { setError(`Arguments are not valid JSON: ${e.message}`); return; }
    await run(async () => setResult(await post(`/api/mcp/servers/${serverId}/tools/${tool.name}/call`, { arguments: args, timeoutMs: Number(opts.timeoutMs), validateInput: opts.validateInput })));
  }
  const lint = disc?.lint?.find(l => l.tool === tool?.name);
  return (
    <>
      <Section title="Tools Explorer" subtitle="Tools are discovered with tools/list (paginated) and called with tools/call. Request and response frames are the actual protocol messages."
        actions={<><ServerSelect value={serverId} onChange={setServerId} /><button className="secondary" disabled={busy} onClick={() => discover(true)}>Re-discover</button></>}>
        <ErrorBox error={error} />
        {disc && <p className="muted">{disc.tools?.length} tools · pages: {JSON.stringify(disc.pages)}</p>}
        <div className="mcp-split">
          <div className="mcp-list">
            {(disc?.tools || []).map(t => (
              <button key={t.name} className={tool?.name === t.name ? 'active' : ''} onClick={() => { setTool(t); setArgsText(argsTemplate(t)); setResult(null); }}>
                <b>{t.name}</b>
                <small>{t.annotations?.readOnlyHint === false ? 'state-changing (approval-gated)' : 'read-only'} · v{t._meta?.['northstar.bank/version'] || '?'}</small>
                {!t.safety?.safe && <small className="fail-text">quarantined: {t.safety.findings.map(f => f.rule).join(', ')}</small>}
              </button>
            ))}
          </div>
          {tool && (
            <div className="mcp-detail">
              <h3>{tool.title || tool.name}</h3>
              <p className="muted">{tool.description}</p>
              <div className="row gap wrap">
                {Object.entries(tool.annotations || {}).map(([k, v]) => <span key={k} className="mcp-badge neutral">{k}: {String(v)}</span>)}
                {lint && <StatusBadge status={lint.passed ? 'PASS' : 'FAIL'} />}
              </div>
              <div className="mcp-grid-2">
                <Json value={tool.inputSchema} label="Input schema" collapsed />
                <Json value={tool.outputSchema} label="Output schema" collapsed />
              </div>
              <label className="mcp-label">Arguments (JSON)</label>
              <textarea className="mcp-code" rows={6} value={argsText} onChange={e => setArgsText(e.target.value)} />
              <div className="mcp-form inline">
                <label>Timeout ms<input className="mcp-input" type="number" value={opts.timeoutMs} onChange={e => setOpts({ ...opts, timeoutMs: e.target.value })} /></label>
                <label className="mcp-check"><input type="checkbox" checked={opts.validateInput} onChange={e => setOpts({ ...opts, validateInput: e.target.checked })} /> Validate on client first</label>
                <button className="primary" disabled={busy} onClick={call}>Call tool</button>
                <Busy busy={busy} label="Waiting for the MCP server…" />
              </div>
              {(pending.data?.pending || []).length > 0 && <ElicitationPanel items={pending.data.pending} onDone={pending.reload} />}
              {result && (
                <div className="mcp-result">
                  <div className="row gap wrap">
                    <StatusBadge status={result.ok ? 'PASS' : 'FAIL'} />
                    {result.errorCode && <span className="mcp-badge bad">{result.errorCode}</span>}
                    <span className="mcp-badge neutral">latency {fmtMs(result.latencyMs)}</span>
                    <span className="mcp-badge neutral">attempts {result.attempts}</span>
                    <span className="mcp-badge neutral">breaker {result.breaker}</span>
                    {result.traceId && <span className="mcp-badge neutral">trace {result.traceId.slice(0, 12)}…</span>}
                  </div>
                  {result.error && <div className="mcp-error">{result.error}</div>}
                  {result.progress?.length > 0 && <p className="muted">Progress notifications: {result.progress.map(p => `${p.progress}/${p.total ?? '?'}`).join(' → ')}</p>}
                  <Json value={result.structuredContent} label="structuredContent (validated against outputSchema)" />
                  <Json value={result.rpc?.request} label="JSON-RPC request" collapsed />
                  <Json value={result.rpc?.response} label="JSON-RPC response" collapsed />
                  <Json value={result.meta} label="_meta" collapsed />
                </div>
              )}
            </div>
          )}
        </div>
      </Section>
      <DynamicToolsPanel />
    </>
  );
}

export function ElicitationPanel({ items, onDone }) {
  const [values, setValues] = useState({});
  const { error, run } = useAction();
  return (
    <div className="mcp-elicit">
      <b>The server is asking a human for input (elicitation)</b>
      {items.map(p => (
        <div key={p.id} className="mcp-elicit-item">
          <p>{p.message} <small className="muted">({p.serverId})</small></p>
          {Object.entries(p.requestedSchema?.properties || {}).map(([k, s]) => (
            <label key={k} className="mcp-label">{s.title || k}{s.description ? ` — ${s.description}` : ''}
              {s.type === 'boolean'
                ? <input type="checkbox" checked={Boolean(values[p.id]?.[k])} onChange={e => setValues({ ...values, [p.id]: { ...values[p.id], [k]: e.target.checked } })} />
                : s.enum
                  ? <select className="mcp-input" value={values[p.id]?.[k] ?? ''} onChange={e => setValues({ ...values, [p.id]: { ...values[p.id], [k]: e.target.value } })}><option value="">choose…</option>{s.enum.map(v => <option key={v}>{v}</option>)}</select>
                  : <input className="mcp-input" type={s.type === 'number' || s.type === 'integer' ? 'number' : 'text'} value={values[p.id]?.[k] ?? ''} onChange={e => setValues({ ...values, [p.id]: { ...values[p.id], [k]: s.type === 'number' || s.type === 'integer' ? Number(e.target.value) : e.target.value } })} />}
            </label>
          ))}
          <div className="btn-row">
            <button className="primary" onClick={() => run(async () => { await post(`/api/mcp/elicitations/${p.id}/respond`, { action: 'accept', content: values[p.id] || {} }); onDone(); })}>Accept</button>
            <button className="secondary" onClick={() => run(async () => { await post(`/api/mcp/elicitations/${p.id}/respond`, { action: 'decline' }); onDone(); })}>Decline</button>
            <button className="secondary" onClick={() => run(async () => { await post(`/api/mcp/elicitations/${p.id}/respond`, { action: 'cancel' }); onDone(); })}>Cancel</button>
          </div>
        </div>
      ))}
      <ErrorBox error={error} />
    </div>
  );
}

function DynamicToolsPanel() {
  const { data, reload } = usePoll('/api/mcp/mutations');
  const [form, setForm] = useState({ serverId: 'loans', type: 'add_tool', toolName: 'check_loan_status', version: '2.0.0', description: '' });
  const [last, setLast] = useState(null);
  const { busy, error, run } = useAction();
  return (
    <Section title="Dynamic tool discovery" subtitle="Mutate live tools with the SDK (update/remove). Servers emit notifications/tools/list_changed; the client refreshes its cache. Use Server Management → events to watch it.">
      <div className="mcp-form inline">
        <label>Server<ServerSelect value={form.serverId} onChange={v => setForm({ ...form, serverId: v })} /></label>
        <label>Mutation<select className="mcp-input" value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}>{Object.entries(data?.types || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        {form.type !== 'add_tool' && <label>Tool<input className="mcp-input" value={form.toolName} onChange={e => setForm({ ...form, toolName: e.target.value })} /></label>}
        {form.type === 'bump_version' && <label>Version<input className="mcp-input" value={form.version} onChange={e => setForm({ ...form, version: e.target.value })} /></label>}
        {form.type === 'change_description' && <label>Description<input className="mcp-input" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></label>}
        <button className="primary" disabled={busy} onClick={() => run(async () => { setLast(await post('/api/mcp/mutations', { ...form, description: form.description || undefined })); reload(); })}>Apply</button>
        <button className="secondary" disabled={busy} onClick={() => run(async () => { setLast(await post('/api/mcp/mutations/reset', {})); reload(); })}>Reset all</button>
      </div>
      <ErrorBox error={error} />
      {last && <Json value={last} label="Last result" collapsed />}
      <Json value={data?.applied} label="Applied mutations" collapsed />
    </Section>
  );
}

// ----------------------------------------------------------------------------- Resources

export function ResourcesExplorerView() {
  const [serverId, setServerId] = useState('policy');
  const [disc, setDisc] = useState(null);
  const [uri, setUri] = useState('policy://banking/POL002');
  const [read, setRead] = useState(null);
  const [policyText, setPolicyText] = useState('');
  const { data: events, reload: reloadEvents } = usePoll(`/api/mcp/servers/${serverId}/events`, 3000, [serverId]);
  const { busy, error, run } = useAction();
  useEffect(() => { run(async () => setDisc(await api(`/api/mcp/servers/${serverId}/discover?force=true`))); }, [serverId]); // eslint-disable-line
  const updates = (events?.events || []).filter(e => e.type === 'resources/updated' || e.type === 'resources/list_changed');
  return (
    <>
      <Section title="Resources Explorer" subtitle="resources/list (cursor pagination), resources/templates/list and resources/read." actions={<ServerSelect value={serverId} onChange={setServerId} />}>
        <ErrorBox error={error} />
        <div className="mcp-grid-2">
          <div>
            <h3>Resources ({disc?.resources?.length ?? 0}) <small className="muted">pages: {disc?.pages?.resources ?? '—'}</small></h3>
            <div className="mcp-list compact">{(disc?.resources || []).map(r => <button key={r.uri} onClick={() => setUri(r.uri)}><b>{r.name}</b><small>{r.uri}</small></button>)}</div>
            <h3>Templates</h3>
            <div className="mcp-list compact">{(disc?.resourceTemplates || []).map(t => <button key={t.uriTemplate} onClick={() => setUri(t.uriTemplate.replace(/\{[^}]+\}/g, '1'))}><b>{t.name}</b><small>{t.uriTemplate}</small></button>)}</div>
          </div>
          <div>
            <label className="mcp-label">Resource URI (try an invalid one, e.g. customer://999999/profile)</label>
            <input className="mcp-input" value={uri} onChange={e => setUri(e.target.value)} />
            <div className="btn-row">
              <button className="primary" disabled={busy} onClick={() => run(async () => setRead(await post(`/api/mcp/servers/${serverId}/resources/read`, { uri })))}>Read</button>
              <button className="secondary" disabled={busy} onClick={() => run(async () => setRead(await post(`/api/mcp/servers/${serverId}/resources/subscribe`, { uri })))}>Subscribe</button>
              <button className="secondary" disabled={busy} onClick={() => run(async () => setRead(await post(`/api/mcp/servers/${serverId}/resources/unsubscribe`, { uri })))}>Unsubscribe</button>
            </div>
            {read && <>
              <div className="row gap"><StatusBadge status={read.ok ? 'PASS' : 'FAIL'} /><span className="mcp-badge neutral">{fmtMs(read.latencyMs)}</span>{read.code && <span className="mcp-badge bad">code {read.code}</span>}</div>
              {read.error && <div className="mcp-error">{read.error}</div>}
              {read.result?.contents?.map((c, i) => <Json key={i} value={c.mimeType === 'application/json' ? JSON.parse(c.text) : c.text} label={`${c.uri} (${c.mimeType})`} />)}
            </>}
          </div>
        </div>
      </Section>
      {serverId === 'policy' && (
        <Section title="Subscriptions: publish a policy revision" subtitle="Subscribe to policy://banking/POLxxx above, then publish. The server sends notifications/resources/updated only to subscribed sessions.">
          <div className="mcp-form inline">
            <label>Policy<input className="mcp-input" value={uri.split('/').pop()} readOnly /></label>
            <label className="grow">New text<input className="mcp-input" value={policyText} onChange={e => setPolicyText(e.target.value)} placeholder="Revised policy wording…" /></label>
            <button className="primary" disabled={busy || !policyText} onClick={() => run(async () => { setRead(await post('/api/mcp/policy/publish', { policyId: uri.split('/').pop(), text: policyText })); setTimeout(reloadEvents, 500); })}>Publish revision</button>
            <button className="secondary" disabled={busy} onClick={() => run(async () => setRead(await post('/api/mcp/policy/reset')))}>Reset policies</button>
          </div>
          <div className="mcp-events">{updates.length ? updates.map((e, i) => <div key={i}><code>{new Date(e.at).toLocaleTimeString()}</code> <b>{e.type}</b> {e.uri}</div>) : <p className="muted">No update notifications received yet.</p>}</div>
        </Section>
      )}
    </>
  );
}

// ----------------------------------------------------------------------------- Prompts

export function PromptsExplorerView() {
  const [serverId, setServerId] = useState('policy');
  const [disc, setDisc] = useState(null);
  const [prompt, setPrompt] = useState(null);
  const [args, setArgs] = useState({});
  const [result, setResult] = useState(null);
  const { busy, error, run } = useAction();
  useEffect(() => { run(async () => { const d = await api(`/api/mcp/servers/${serverId}/discover`); setDisc(d); setPrompt(d.prompts?.[0] || null); setArgs({}); setResult(null); }); }, [serverId]); // eslint-disable-line
  return (
    <Section title="Prompts Explorer" subtitle="prompts/list and prompts/get. Leave a required argument empty to see the protocol error." actions={<ServerSelect value={serverId} onChange={setServerId} />}>
      <ErrorBox error={error} />
      {!disc?.prompts?.length && <p className="muted">This server exposes no prompts.</p>}
      <div className="mcp-split">
        <div className="mcp-list">{(disc?.prompts || []).map(p => <button key={p.name} className={prompt?.name === p.name ? 'active' : ''} onClick={() => { setPrompt(p); setArgs({}); setResult(null); }}><b>{p.name}</b><small>{p.description}</small></button>)}</div>
        {prompt && (
          <div className="mcp-detail">
            <h3>{prompt.title || prompt.name}</h3>
            {(prompt.arguments || []).map(a => (
              <label key={a.name} className="mcp-label">{a.name}{a.required ? ' *' : ''} <small className="muted">{a.description}</small>
                <input className="mcp-input" value={args[a.name] || ''} onChange={e => setArgs({ ...args, [a.name]: e.target.value })} />
              </label>
            ))}
            <button className="primary" disabled={busy} onClick={() => run(async () => setResult(await post(`/api/mcp/servers/${serverId}/prompts/${prompt.name}/get`, { arguments: Object.fromEntries(Object.entries(args).filter(([, v]) => v !== '')) })))}>Get prompt</button>
            {result && <>
              <div className="row gap"><StatusBadge status={result.ok ? 'PASS' : 'FAIL'} /><span className="mcp-badge neutral">{fmtMs(result.latencyMs)}</span></div>
              {result.error && <div className="mcp-error">{result.error}</div>}
              {result.result?.messages?.map((m, i) => <div key={i} className="mcp-prompt-msg"><b>{m.role}</b><pre>{m.content?.text ?? JSON.stringify(m.content, null, 2)}</pre></div>)}
            </>}
          </div>
        )}
      </div>
    </Section>
  );
}

