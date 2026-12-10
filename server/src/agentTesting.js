import { randomUUID } from "node:crypto";

// Store agent execution traces in memory.
//
// Reliability rules (MCP Testing Lab update):
//  * Trace bookkeeping must NEVER throw into the agent. If a trace is missing, the call is
//    recorded in traceHealth and the agent's own result or error is returned unchanged.
//    (Previously a missing trace threw, which could replace an agent's original error.)
//  * Memory is bounded: only the most recent MAX_TRACES runs are kept.
//  * Steps may carry an optional `error` and token `usage` for LLM steps.

const executionTraces = [];
const MAX_TRACES = 500;
const traceHealth = { missingTraceWrites: 0, lastProblem: null };

function findTrace(runId, operation) {
  const trace = executionTraces.find(item => item.runId === runId);
  if (!trace) {
    traceHealth.missingTraceWrites++;
    traceHealth.lastProblem = `${operation}: trace ${runId} not found at ${new Date().toISOString()}`;
    console.warn(`[agentTesting] ${traceHealth.lastProblem}`);
  }
  return trace || null;
}

export function startAgentRun({
  agentName,
  userInput,
  sessionId = null
}) {
  const trace = {
    runId: randomUUID(),
    agentName,
    userInput,
    sessionId,
    status: "RUNNING",
    startedAt: new Date().toISOString(),
    completedAt: null,
    steps: [],
    finalAnswer: null,
    error: null
  };

  executionTraces.push(trace);
  if (executionTraces.length > MAX_TRACES) executionTraces.splice(0, executionTraces.length - MAX_TRACES);

  return trace.runId;
}

export function recordAgentStep(runId, {
  stepType,
  agentName,
  action,
  input = null,
  output = null,
  status = "SUCCESS",
  latencyMs = 0,
  error = null,
  usage = null
}) {
  const trace = findTrace(runId, "recordAgentStep");
  if (!trace) return null;

  trace.steps.push({
    stepNumber: trace.steps.length + 1,
    stepType,
    agentName,
    action,
    input,
    output,
    status,
    latencyMs,
    ...(error ? { error: String(error?.message || error) } : {}),
    ...(usage ? { usage } : {}),
    timestamp: new Date().toISOString()
  });

  return trace;
}

export function completeAgentRun(runId, finalAnswer) {
  const trace = findTrace(runId, "completeAgentRun");
  if (!trace) return null;

  trace.status = "COMPLETED";
  trace.finalAnswer = finalAnswer;
  trace.completedAt = new Date().toISOString();

  return trace;
}

export function failAgentRun(runId, error) {
  const trace = findTrace(runId, "failAgentRun");
  if (!trace) return null;

  trace.status = "FAILED";
  trace.error = error?.message || String(error);
  trace.completedAt = new Date().toISOString();

  return trace;
}

export function getAgentRun(runId) {
  return executionTraces.find(
    item => item.runId === runId
  ) || null;
}

export function getAllAgentRuns() {
  return [...executionTraces].reverse();
}

export function getTraceHealth() {
  return { ...traceHealth, storedRuns: executionTraces.length, maxRuns: MAX_TRACES };
}
