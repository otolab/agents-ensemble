import { describe, expect, it } from 'vitest';
import { loadOptionalYaml } from './load-optional-yaml.js';

describe('loadOptionalYaml', () => {
  it.each(['', ' ', '\n', ' \n', '\uFEFF', '\uFEFF\n'])(
    'preserves the v4 undefined result for %j', (source) => {
      expect(loadOptionalYaml(source)).toBeUndefined();
    },
  );
  it.each(['\n\n', '\t', '\r\n', '# comment\n', '...\n', '---\n'])(
    'preserves the v4 null result for %j', (source) => {
      expect(loadOptionalYaml(source)).toBeNull();
    },
  );
  it('rejects invalid YAML and multiple documents', () => {
    expect(() => loadOptionalYaml('key: [')).toThrow();
    expect(() => loadOptionalYaml('---\na: 1\n---\nb: 2\n')).toThrow();
  });
});
