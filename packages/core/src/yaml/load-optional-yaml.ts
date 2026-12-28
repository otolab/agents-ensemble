import * as yaml from 'js-yaml';

/** Preserve js-yaml 4's result for a stream without a YAML document. */
export function loadOptionalYaml(source: string): unknown {
  const documents = yaml.loadAll(source);
  if (documents.length === 0) {
    // v4 returned undefined only when its initial whitespace scan left no
    // document to parse. Other empty streams (e.g. comments) produced null.
    return /^\uFEFF? *(?:\n|\r)?$/.test(source) ? undefined : null;
  }
  if (documents.length === 1) return documents[0];
  // Preserve load()'s single-document rejection.
  return yaml.load(source);
}
