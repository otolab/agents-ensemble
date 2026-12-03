import { describe, expect, it } from 'vitest';
import { compile } from '@modular-prompt/core';
import { ensembleContext } from './contexts/kind.js';
import { workerEnsembleModule } from './modules/ensemble/index.js';
import { renderCompiledPrompt } from './render-compiled-prompt.js';
import { TEST_SESSION_STATE } from './testing/test-profile.js';

describe('renderCompiledPrompt', () => {
  it('retains message roles, names, and structured output schema', () => {
    const prompt = renderCompiledPrompt({
      instructions: [],
      data: [
        { type: 'message', role: 'user', name: 'conductor', content: 'Do the work' },
        { type: 'message', role: 'assistant', content: 'Working' },
        { type: 'message', role: 'tool', name: 'read', toolCallId: '1', kind: 'text', value: 'result' },
      ],
      output: [{ type: 'json', content: { type: 'object' } }],
    });
    expect(prompt).toContain('{"role":"user","name":"conductor","content":"Do the work"}');
    expect(prompt).toContain('{"role":"assistant","content":"Working"}');
    expect(prompt).toContain('{"role":"tool","name":"read","toolCallId":"1"');
    expect(prompt).toContain('{"type":"object"}');
  });

  it('renders worker ensemble system prompt with kind context', () => {
    const prompt = renderCompiledPrompt(
      compile(
        workerEnsembleModule,
        ensembleContext(
          'implementer',
          'https://github.com/org/repo/issues/1',
          TEST_SESSION_STATE,
        ),
      ),
    );

    expect(prompt).toContain('**implementer**');
    expect(prompt).toContain('Issue #1');
    expect(prompt).toContain('Issue / PR');
  });
});
