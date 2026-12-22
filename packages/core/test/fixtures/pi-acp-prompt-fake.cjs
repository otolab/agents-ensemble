#!/usr/bin/env node
// Pi RPC fixture for the installed pi-acp prompt-outcome integration test.
const { appendFileSync, existsSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const root = process.env.FAKE_PI_ROOT;
const model = { provider: 'fixture', id: 'model', name: 'Fixture model', reasoning: false, contextWindow: 10000 };
const reason = "litellm.UnsupportedParamsError: vertex_ai does not support parameters: ['prompt_cache_key']";
const out = value => process.stdout.write(JSON.stringify(value) + '\n');
const assistant = (stopReason, errorMessage) => out({ type: 'message_end', message: { role: 'assistant', stopReason, errorMessage } });
let waiting = false;
let gateStats = false;

readline.createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  appendFileSync(path.join(root, 'requests.jsonl'), JSON.stringify({ type: request.type, message: request.message }) + '\n');
  const ok = data => out({ type: 'response', id: request.id, command: request.type, success: true, data });
  const fail = error => out({ type: 'response', id: request.id, command: request.type, success: false, error });
  switch (request.type) {
    case 'get_state':
      return ok({ sessionId: 'fixture-session', sessionFile: path.join(root, 'fixture-session.jsonl'), model, thinkingLevel: 'off' });
    case 'get_available_models': return ok({ models: [model] });
    case 'get_available_thinking_levels': return ok({ levels: ['off'] });
    case 'get_session_stats':
      if (!gateStats) return ok({});
      gateStats = false;
      writeFileSync(path.join(root, 'stats-ready'), 'ready');
      {
        const timer = setInterval(() => {
          if (existsSync(path.join(root, 'release-stats'))) {
            clearInterval(timer);
            ok({});
          }
        }, 10);
      }
      return;
    case 'get_commands': return ok({ commands: [] });
    case 'set_session_name': return ok({});
    case 'abort':
      writeFileSync(path.join(root, 'aborted'), 'aborted');
      ok({});
      if (waiting) {
        waiting = false;
        assistant('error', 'fixture cancellation');
        out({ type: 'agent_settled' });
      }
      return;
    case 'prompt':
      if (request.message === 'rpc-failure') return fail('fixture RPC rejected input');
      ok({ disposition: 'started' });
      out({ type: 'agent_start' });
      if (request.message === 'cancel') {
        waiting = true;
        return;
      }
      if (request.message === 'model-failure' || request.message === 'race-failure') {
        gateStats = request.message === 'race-failure';
        assistant('error', '400 ' + JSON.stringify({ error: { message: reason, metadata: { raw: 'RAW_METADATA_SENTINEL' } }, raw: 'RAW_BODY_SENTINEL' }) + '\nRAW_TRAILING_SENTINEL');
      } else {
        if (request.message === 'retry') {
          assistant('error', 'fixture transient error');
          out({ type: 'agent_end' });
          out({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 1 });
        }
        assistant('stop');
      }
      out({ type: 'agent_end' });
      return out({ type: 'agent_settled' });
    default: return ok({});
  }
});
