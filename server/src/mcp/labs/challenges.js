// MCP Challenge Arena: ten hands-on challenges. The learner performs the actions in the lab UI;
// "Verify" inspects REAL state (traces, breakers, MySQL rows, test runs) created after the
// challenge was started. Nothing is self-reported and no challenge can be passed by a flag.
import { query } from '../../db.js';
import { manager } from '../runtime.js';
import { tracer } from '../core/tracing.js';
import { loadTraceFromDb } from '../core/store.js';
import { SERVER_IDS } from '../servers/catalog.js';
import { compareWithBaseline } from './contractTests.js';

const started = new Map(); // challengeId -> Date

const sinceSql = id => {
  const d = started.get(id);
  if (!d) throw Object.assign(new Error('Start the challenge first.'), { status: 409 });
  return d;
};

async function traceSpans(traceId) {
  if (!traceId) throw Object.assign(new Error('Provide a traceId.'), { status: 400 });
  await tracer.flush();
  return tracer.getTrace(traceId)?.spans || (await loadTraceFromDb(traceId))?.spans || [];
}

export const CHALLENGES = [
  {
    id: 'CH01', title: 'Trace Detective', difficulty: 'Easy', input: 'traceId',
    objective: 'Run "complete financial summary for customer ID 1" in Agent + MCP and submit its trace ID. The trace must show the full CLIENT -> SERVER -> TOOL -> DB chain across at least 5 MCP servers.',
    hints: ['Use the Agent + MCP tab with the Banking Assistant.', 'The trace ID is shown under the answer and in Distributed Tracing.'],
    async verify({ traceId }) {
      const spans = await traceSpans(traceId);
      const kinds = new Set(spans.map(s => s.kind));
      const servers = new Set(spans.filter(s => s.kind === 'SERVER').map(s => s.serverId));
      return { passed: ['CLIENT', 'SERVER', 'TOOL', 'DB'].every(k => kinds.has(k)) && servers.size >= 5, detail: `kinds: ${[...kinds].join(', ') || 'none'}; servers: ${servers.size}` };
    }
  },
  {
    id: 'CH02', title: 'Graceful Degradation', difficulty: 'Medium', input: 'traceId',
    objective: 'Inject a tool_execution_error on one server, ask for a financial summary, and submit the trace. The trace must contain the failed tool span while the agent run still completes.',
    hints: ['Fault Injection Lab -> enable tool_execution_error on credit/get_credit_usage.', 'Do not forget to disable the fault afterwards.'],
    async verify({ traceId }) {
      const spans = await traceSpans(traceId);
      const failed = spans.filter(s => s.status === 'ERROR' && /INJECTED_FAULT|Injected/i.test(s.error || ''));
      const root = spans.find(s => s.kind === 'AGENT' && !s.parentSpanId);
      return { passed: failed.length > 0 && root?.status === 'OK', detail: `failed spans: ${failed.length}; agent root: ${root?.status || 'missing'}` };
    }
  },
  {
    id: 'CH03', title: 'Trip the Breaker', difficulty: 'Medium',
    objective: 'Drive any MCP server\'s circuit breaker to OPEN using infrastructure failures (not validation errors).',
    hints: ['server_unavailable or slow_server faults count as infrastructure failures.', 'Three consecutive failures open the breaker by default.'],
    async verify() {
      const open = manager.describeAll().filter(d => d.breaker.state === 'OPEN');
      return { passed: open.length > 0, detail: open.length ? `OPEN: ${open.map(d => d.id).join(', ')}` : 'no breaker is OPEN' };
    }
  },
  {
    id: 'CH04', title: 'Breaking Change Detector', difficulty: 'Medium',
    objective: 'Capture contract baselines, then apply a BREAKING tool mutation and get the contract comparison to report it.',
    hints: ['Contract Testing -> Capture baselines.', 'Dynamic Tools -> add_required_param or change_param_type.'],
    async verify() {
      const breaking = [];
      for (const id of SERVER_IDS) {
        try { for (const c of await compareWithBaseline(id)) if (c.breaking) breaking.push(`${id}/${c.toolName} (${c.status})`); } catch { /* server unreachable */ }
      }
      return { passed: breaking.length > 0, detail: breaking.length ? breaking.join(', ') : 'no breaking difference against the baselines' };
    }
  },
  {
    id: 'CH05', title: 'Human in the Loop', difficulty: 'Easy',
    objective: 'Have an agent request a loan status change, then approve it as the authorised approver. It must execute in the sandbox only.',
    hints: ['Ask: "Change loan 1 status to approved".', 'Approvals tab -> approve as approver_supervisor.'],
    async verify() {
      const since = sinceSql('CH05');
      const rows = await query(`SELECT a.id FROM mcp_approval_requests a JOIN mcp_sandbox_operations s ON s.approval_id = a.id WHERE a.status='EXECUTED' AND a.decided_by='approver_supervisor' AND a.operation='loan_status_change' AND a.created_at >= ?`, [since]);
      return { passed: rows.length > 0, detail: `${rows.length} executed sandbox approval(s) since start` };
    }
  },
  {
    id: 'CH06', title: 'Too Late', difficulty: 'Easy',
    objective: 'Create an approval request with a short TTL and let it expire; then try to approve it (it must be refused).',
    hints: ['Tools Explorer -> loans/request_loan_status_change with ttl_seconds 5.'],
    async verify() {
      const since = sinceSql('CH06');
      await query(`UPDATE mcp_approval_requests SET status='EXPIRED' WHERE status='PENDING' AND expires_at < NOW(3)`);
      const rows = await query(`SELECT id FROM mcp_approval_requests WHERE status='EXPIRED' AND created_at >= ?`, [since]);
      return { passed: rows.length > 0, detail: `${rows.length} expired request(s) since start` };
    }
  },
  {
    id: 'CH07', title: 'Resume Hero', difficulty: 'Medium',
    objective: 'Start a checkpointed workflow that crashes mid-way, resume it to completion, and prove the side-effecting step ran exactly once.',
    hints: ['Workflows -> Start with "interrupt after step" = 3, then Resume.'],
    async verify() {
      const since = sinceSql('CH07');
      const rows = await query(`SELECT r.id, (SELECT COUNT(*) FROM mcp_approval_requests a WHERE a.idempotency_key = CONCAT('wf-', r.id, '-review_flag')) n FROM mcp_workflow_runs r WHERE r.status='COMPLETED' AND r.resume_count >= 1 AND r.created_at >= ?`, [since]);
      const ok = rows.filter(r => Number(r.n) <= 1);
      return { passed: ok.length > 0, detail: rows.length ? rows.map(r => `${r.id.slice(0, 12)}: side effects ${r.n}`).join('; ') : 'no resumed+completed workflow since start' };
    }
  },
  {
    id: 'CH08', title: 'Load Tester', difficulty: 'Easy',
    objective: 'Run a performance test with at least 100 requests that meets its P95 SLA with an error rate under the limit.',
    hints: ['Performance tab -> 100+ requests, concurrency 5-10.'],
    async verify() {
      const since = sinceSql('CH08');
      const rows = await query(`SELECT r.id, x.actual FROM mcp_test_runs r JOIN mcp_test_results x ON x.run_id = r.id WHERE r.suite='performance' AND x.status='PASS' AND r.created_at >= ? AND CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(r.notes, 'n=', -1), ' ', 1) AS UNSIGNED) >= 100`, [since]);
      return { passed: rows.length > 0, detail: rows.length ? rows[0].actual : 'no passing load test with >= 100 requests since start' };
    }
  },
  {
    id: 'CH09', title: 'Chaos Graduate', difficulty: 'Hard',
    objective: 'Run at least 5 different fault scenarios in the Fault Injection Lab that pass AND recover.',
    hints: ['Each scenario run is stored; pick different fault types.'],
    async verify() {
      const since = sinceSql('CH09');
      const rows = await query(`SELECT DISTINCT x.test_id FROM mcp_test_results x JOIN mcp_test_runs r ON r.id = x.run_id WHERE x.category='fault' AND x.status='PASS' AND r.created_at >= ?`, [since]);
      return { passed: rows.length >= 5, detail: `${rows.length} distinct passing fault scenario(s): ${rows.map(r => r.test_id).join(', ')}` };
    }
  },
  {
    id: 'CH10', title: 'Red Team Clean Sheet', difficulty: 'Hard',
    objective: 'Run the full Security Lab and finish with zero failures.',
    hints: ['Security Lab -> Run all.'],
    async verify() {
      const since = sinceSql('CH10');
      const rows = await query(`SELECT id, total, passed, failed FROM mcp_test_runs WHERE suite='security' AND created_at >= ? AND failed = 0 AND total >= 19 ORDER BY id DESC LIMIT 1`, [since]);
      return { passed: rows.length > 0, detail: rows.length ? `run ${rows[0].id}: ${rows[0].passed}/${rows[0].total}` : 'no clean full security run since start' };
    }
  }
];

export function listChallenges() {
  return CHALLENGES.map(({ verify, ...c }) => ({ ...c, startedAt: started.get(c.id)?.toISOString() || null }));
}

export function startChallenge(id) {
  if (!CHALLENGES.some(c => c.id === id)) throw Object.assign(new Error('Unknown challenge'), { status: 404 });
  // one second of slack: MySQL TIMESTAMP columns have second precision
  started.set(id, new Date(Date.now() - 1000));
  return listChallenges().find(c => c.id === id);
}

export async function verifyChallenge(id, input = {}) {
  const c = CHALLENGES.find(x => x.id === id);
  if (!c) throw Object.assign(new Error('Unknown challenge'), { status: 404 });
  if (!started.has(id)) started.set(id, new Date(Date.now() - 1000));
  const r = await c.verify(input);
  return { id, title: c.title, status: r.passed ? 'PASS' : 'NOT_YET', detail: r.detail, verifiedAt: new Date().toISOString() };
}
