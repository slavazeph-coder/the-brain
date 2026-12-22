// Read only one completed, plain JSON proposal. Never run tool calls, accept
// truncated output or infer missing fields from the expected answer.
function one(items) {
  if (!Array.isArray(items) || items.length !== 1) throw new Error('Expected exactly one proposal.');
  return items[0];
}

export function candidateFromResponse(model, response) {
  let text;
  if (model === 'openai' && Array.isArray(response?.choices) && !response.output) {
    const { finish_reason, message } = one(response.choices);
    if (finish_reason === 'stop' && message?.role === 'assistant' && !message.refusal &&
        !message.tool_calls?.length && !message.function_call) text = message.content;
  } else if (model === 'openai' && response?.status === 'completed' && !response.choices) {
    // OpenAI Responses can include reasoning items alongside a single answer.
    const message = one(response.output?.filter(item => item.type !== 'reasoning'));
    const content = one(message.content);
    if (message.type === 'message' && message.role === 'assistant' &&
        message.status === 'completed' && content.type === 'output_text') text = content.text;
  } else if (model === 'anthropic' && response?.stop_reason === 'end_turn' && response.role === 'assistant') {
    const block = one(response.content);
    if (block.type === 'text') text = block.text;
  } else if (model === 'gemini' && !response?.promptFeedback?.blockReason) {
    const { finishReason, content } = one(response?.candidates);
    const part = one(content?.parts);
    if (finishReason === 'STOP' && content.role === 'model' && !part.thought &&
        !part.functionCall && !part.executableCode) text = part.text;
  }
  if (typeof text !== 'string' || text.length > 16384) throw new Error('Missing or incomplete model answer.');
  const candidate = JSON.parse(text);
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate))
    throw new Error('Expected a JSON proposal.');
  return candidate; // The caller must still run validateSuccessor against independent facts.
}

// Deterministic test doubles, never provider inference. The planner supplies
// its own route so a direct path can contradict a blocked-corridor handoff.
export function simulatedCandidate(snapshot, model, robot, { route = 'detour' } = {}) {
  const { principal, scope, mission, revision, evidence, rule, reason } = snapshot;
  const text = JSON.stringify({
    principal, scope, mission, revision, evidence, rule, reason, model, robot,
    steps: ['pickup', route, 'handoff']
  });
  const response = {
    openai: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text } }] },
    anthropic: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] },
    gemini: { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text }] } }] }
  };
  return candidateFromResponse(model, response[model]);
}
