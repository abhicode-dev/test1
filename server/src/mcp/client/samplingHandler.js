// Client-side handling of sampling/createMessage (server -> client LLM request).
// Modes (set per server connection):
//   anthropic     - real completion through the Anthropic API (ANTHROPIC_API_KEY required)
//   deterministic - no LLM; echoes a fixed, labelled response (cost-free automated tests)
//   fail          - client refuses with an MCP error
//   malformed     - schema-valid but semantically wrong (image instead of text)
import Anthropic from '@anthropic-ai/sdk';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';

const apiKey = process.env.ANTHROPIC_API_KEY;
const anthropic = apiKey ? new Anthropic({ apiKey }) : null;
const model = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6';

export const SAMPLING_MODES = ['anthropic', 'deterministic', 'fail', 'malformed'];
export const samplingAvailable = () => Boolean(anthropic);

const textOf = content => (Array.isArray(content) ? content : [content]).filter(c => c?.type === 'text').map(c => c.text).join('\n');

export async function handleSampling(params, mode, onLlmCall) {
  if (mode === 'fail') throw new McpError(ErrorCode.InternalError, 'Sampling refused by client policy (test mode: fail).');
  if (mode === 'malformed') return { model: 'malformed-test-sampler', role: 'assistant', content: { type: 'image', data: '', mimeType: 'image/png' }, stopReason: 'endTurn' };
  if (mode === 'deterministic' || !anthropic) {
    const prompt = params.messages.map(m => textOf(m.content)).join('\n');
    return {
      model: anthropic ? 'deterministic-test-sampler' : 'deterministic-test-sampler (no ANTHROPIC_API_KEY)',
      role: 'assistant',
      content: { type: 'text', text: `[deterministic sampler] Received ${prompt.length} characters of grounded context. No LLM was called.` },
      stopReason: 'endTurn'
    };
  }
  const started = performance.now();
  const response = await anthropic.messages.create({
    model,
    max_tokens: Math.min(params.maxTokens || 300, 1000),
    system: params.systemPrompt || undefined,
    messages: params.messages.map(m => ({ role: m.role, content: textOf(m.content) }))
  });
  onLlmCall?.({ model, latencyMs: performance.now() - started, usage: response.usage });
  return {
    model: response.model,
    role: 'assistant',
    content: { type: 'text', text: response.content.filter(b => b.type === 'text').map(b => b.text).join('\n') },
    stopReason: response.stop_reason === 'end_turn' ? 'endTurn' : response.stop_reason === 'max_tokens' ? 'maxTokens' : response.stop_reason
  };
}
