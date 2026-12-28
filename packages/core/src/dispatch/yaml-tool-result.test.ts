import * as yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { yamlToolResult } from './yaml-tool-result.js';

describe('yamlToolResult', () => {
  it('preserves structured values in both the YAML block and structured content', () => {
    const data = { status: 'ready', ambiguous: '2026-01-02', blank: ' ', multiline: 'one\ntwo', nested: ['yes', 12] };
    const result = yamlToolResult('worker status', data);
    expect(result.structuredContent).toEqual(data);
    const text = result.content[0];
    expect(text.type).toBe('text');
    if (text.type !== 'text') throw new Error('expected text content');
    expect(text.text).toMatch(/^```yaml\n# worker status\n/);
    expect(yaml.load(text.text.replace(/^```yaml\n# worker status\n/, '').replace(/\n```$/, ''))).toEqual(data);
  });
});
