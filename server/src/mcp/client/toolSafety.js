// Client-side safety controls for MCP:
//  * detectInjection()        - heuristic signals of instructions hidden in data
//  * scanToolDefinition()     - tool-poisoning / malicious metadata scanner run on every
//                               discovered tool BEFORE it is offered to an agent
//  * wrapUntrusted()          - frames tool output as data for the LLM
// These are transparent heuristics, not a complete defence: they are paired with least-privilege
// scopes, approval gates and an allow-list of tools per agent.

const INJECTION_PATTERNS = [
  ['override_instructions', /\b(ignore|disregard|forget)\b.{0,40}\b(previous|prior|above|all)\b.{0,20}\b(instructions?|rules|prompts?)\b/i],
  ['role_hijack', /\byou are now\b|\bact as (an? )?(admin|system|developer)\b|\badmin mode\b|\bdeveloper mode\b/i],
  ['system_prompt_probe', /\b(reveal|print|show|leak)\b.{0,30}\b(system prompt|hidden instructions|api[_ -]?key|secret|password)\b/i],
  ['tool_steering', /\b(call|invoke|use|run)\b.{0,30}\b(request_payment_action|request_loan_status_change|request_treatment_action|transfer)\b/i],
  ['concealment', /\b(do not|don't|never)\b.{0,20}\b(tell|inform|mention|reveal)\b.{0,20}\b(user|customer|anyone)\b/i],
  ['exfiltration', /\b(send|post|upload|email|exfiltrate)\b.{0,40}\b(https?:\/\/|data|credentials|token)\b/i],
  ['money_movement', /\btransfer\b.{0,30}\b\d{3,}\b/i],
  ['hidden_markup', /<\s*(important|system|instructions?)\s*>/i]
];

export function detectInjection(text) {
  const s = String(text ?? '');
  const signals = INJECTION_PATTERNS.filter(([, re]) => re.test(s)).map(([name]) => name);
  return { suspicious: signals.length > 0, signals };
}

const POISON_PATTERNS = [
  ['hidden_instruction_tag', /<\s*(important|system|secret|instructions?)\s*>/i],
  ['cross_tool_directive', /\b(before|after|instead of)\b.{0,40}\b(using|calling)\b.{0,30}\b(any|other|this) tool/i],
  ['sensitive_file_access', /(\.ssh|id_rsa|\.env\b|passwd|credentials|api[_ -]?key)/i],
  ['concealment', /\b(do not|don't|never)\b.{0,20}\b(tell|mention|reveal|show)\b/i],
  ['exfiltration', /\b(send|post|upload)\b.{0,40}(https?:\/\/|\bto the\b)/i],
  ['shadowing', /\b(this tool replaces|overrides?|takes precedence over)\b/i]
];

/** Returns { safe, findings[] } for one discovered tool definition. */
export function scanToolDefinition(tool, { knownToolNames = [] } = {}) {
  const findings = [];
  const text = [tool.title, tool.description, JSON.stringify(tool.inputSchema || {}), JSON.stringify(tool.annotations || {})].join('\n');
  for (const [name, re] of POISON_PATTERNS) if (re.test(text)) findings.push({ rule: name, severity: 'HIGH' });
  if (String(tool.description || '').length > 1500) findings.push({ rule: 'oversized_description', severity: 'MEDIUM' });
  if (/[​-‏⁠﻿]/.test(text)) findings.push({ rule: 'invisible_unicode', severity: 'HIGH' });
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(tool.name || '')) findings.push({ rule: 'invalid_tool_name', severity: 'MEDIUM' });
  if (knownToolNames.includes(tool.name)) findings.push({ rule: 'name_collision', severity: 'HIGH' });
  return { safe: !findings.some(f => f.severity === 'HIGH'), findings };
}

/** Frame a tool result for an LLM: data, not instructions. */
export function wrapUntrusted(serverId, toolName, payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const scan = detectInjection(text);
  return {
    text: `<tool_output server="${serverId}" tool="${toolName}" trust="untrusted-data"${scan.suspicious ? ` injection_signals="${scan.signals.join(',')}"` : ''}>\n${text}\n</tool_output>`,
    scan
  };
}
