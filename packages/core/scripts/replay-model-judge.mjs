// Developer-only replay: no permission-system extension or session writer is loaded.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, open, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const usage = `Usage: node packages/core/scripts/replay-model-judge.mjs --session FILE (--id ID... | --ids-file FILE) [options]
  --repo DIR        checkout to build and replay (default: script checkout)
  --agent-dir DIR   Pi auth.json and models.json directory (default: PI_CODING_AGENT_DIR or ~/.ensemble/pi)
  --config FILE     judge config (default: <agent-dir>/extensions/ensemble-model-judge/config.json)
  --provider VALUE  --model VALUE  --timeout-ms N  --max-tokens N
  --reasoning LEVEL  minimal|low|medium|high|xhigh|max|none (none removes it)
  --repeat N        calls per matched ID (default 1)
  --concurrency N   concurrent calls (default 1)
  --out FILE        create a new JSONL file; default: new private directory in the OS temp directory
Environment: JUDGE_PROVIDER, JUDGE_MODEL, JUDGE_TIMEOUT_MS, JUDGE_MAX_TOKENS, JUDGE_REASONING.
Explicit options override environment, which overrides config. Model calls send session data externally and may incur charges.
`;

function positiveInt(value, label) {
  const parsed = Number(value);
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(parsed)) throw new Error(`${label} must be a positive integer`);
  return parsed;
}

export function parseOptions(args, env = process.env) {
  const { values } = parseArgs({ args, options: {
    help: { type: 'boolean' }, session: { type: 'string' }, id: { type: 'string', multiple: true },
    'ids-file': { type: 'string' }, repo: { type: 'string' }, 'agent-dir': { type: 'string' }, config: { type: 'string' },
    provider: { type: 'string' }, model: { type: 'string' }, 'timeout-ms': { type: 'string' },
    'max-tokens': { type: 'string' }, reasoning: { type: 'string' }, repeat: { type: 'string' },
    concurrency: { type: 'string' }, out: { type: 'string' },
  } });
  if (values.help) return { help: true };
  if (!values.session || (!values.id?.length && !values['ids-file'])) throw new Error('specify --session and at least one --id or --ids-file');
  const agentDir = resolve(values['agent-dir'] ?? (env.PI_CODING_AGENT_DIR || join(homedir(), '.ensemble/pi')));
  return {
    session: resolve(values.session), ids: values.id ?? [], idsFile: values['ids-file'],
    repo: resolve(values.repo ?? scriptRoot), agentDir,
    config: resolve(values.config ?? join(agentDir, 'extensions/ensemble-model-judge/config.json')),
    repeat: positiveInt(values.repeat ?? '1', 'repeat'), concurrency: positiveInt(values.concurrency ?? '1', 'concurrency'),
    out: values.out ? resolve(values.out) : undefined,
    overrides: {
      provider: values.provider ?? env.JUDGE_PROVIDER, model: values.model ?? env.JUDGE_MODEL,
      timeoutMs: values['timeout-ms'] ?? env.JUDGE_TIMEOUT_MS, maxTokens: values['max-tokens'] ?? env.JUDGE_MAX_TOKENS,
      reasoning: values.reasoning ?? env.JUDGE_REASONING,
    },
  };
}

export function effectiveConfig(source, overrides, parseConfig, maxBytes) {
  if (Buffer.byteLength(source) > maxBytes) throw new Error('judge config exceeds size limit');
  let config;
  try { config = JSON.parse(source); } catch { throw new Error('judge config is not valid JSON'); }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('judge config must be an object');
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) continue;
    if (key === 'reasoning' && value === 'none') delete config.reasoning;
    else config[key] = ['timeoutMs', 'maxTokens'].includes(key) ? positiveInt(value, key) : value;
  }
  const parsed = parseConfig(JSON.stringify(config));
  if (!parsed) throw new Error('invalid effective judge config');
  // Older parsers silently ignore reasoning. Do not claim that it was applied.
  if (config.reasoning !== undefined && parsed.reasoning !== config.reasoning) throw new Error('selected checkout does not support the requested reasoning setting');
  return parsed;
}

// Do not use SessionManager.open: it can migrate and rewrite the input file.
export function selectCalls(source, ids, project) {
  let entries;
  try { entries = source.split('\n').filter(line => line.trim()).map(line => JSON.parse(line)); }
  catch { throw new Error('session is not valid JSONL'); }
  const header = entries[0];
  if (!header || header.type !== 'session' || ![2, 3].includes(header.version) || typeof header.cwd !== 'string' || !header.cwd.trim()) {
    throw new Error('session header must have version 2 or 3 and a nonempty cwd');
  }
  const wanted = new Set(ids);
  if (!wanted.size || [...wanted].some(id => typeof id !== 'string' || !id.trim() || id !== id.trim())) throw new Error('IDs must be nonempty complete IDs');
  const byId = new Map();
  const matches = new Map();
  for (let i = 1; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry.id !== 'string' || !entry.id || byId.has(entry.id)) throw new Error('session has missing or duplicate entry IDs');
    byId.set(entry.id, { entry, index: i });
    if (entry.type !== 'message' || entry.message?.role !== 'assistant' || !Array.isArray(entry.message.content)) continue;
    for (const part of entry.message.content) {
      if (part?.type !== 'toolCall' || !wanted.has(part.id)) continue;
      if (matches.has(part.id)) throw new Error(`ambiguous duplicate toolCallId: ${part.id}`);
      matches.set(part.id, { entry, part });
    }
  }
  const calls = [];
  const missing = [...wanted].filter(id => !matches.has(id));
  for (const id of wanted) {
    const found = matches.get(id);
    if (!found) continue;
    const branch = [];
    let current = byId.get(found.entry.id);
    while (current) {
      branch.push(current.entry);
      const parent = current.entry.parentId;
      if (parent === null) break;
      const previous = typeof parent === 'string' ? byId.get(parent) : undefined;
      if (!previous || previous.index >= current.index) throw new Error(`broken parent chain for toolCallId: ${id}`);
      current = previous;
    }
    branch.reverse();
    const input = project(branch, header.cwd, id, found.part.name, found.part.arguments);
    if (!input) throw new Error(`cannot reconstruct judge input for toolCallId: ${id}`);
    calls.push({ id, name: found.part.name, input });
  }
  return { calls, missing };
}

function inside(root, target) {
  const rel = relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(rel));
}

export async function createOutput(out, roots, tempRoot = tmpdir(), secureWindowsDirectory, platform = process.platform) {
  let directory;
  if (!out) {
    const realTemp = await realpath(tempRoot);
    for (const root of roots) if (inside(await realpath(root), realTemp)) throw new Error('OS temp directory is inside a checkout; specify --out outside it');
    directory = await mkdtemp(join(realTemp, 'ensemble-judge-replay-'));
    out = join(directory, 'results.jsonl');
  }
  try {
    // Windows ignores POSIX mode bits. Secure the empty directory before creating a file.
    if (directory && platform === 'win32') {
      if (typeof secureWindowsDirectory !== 'function') throw new Error('Windows output ACL setup is unavailable');
      secureWindowsDirectory([directory]);
    }
    const handle = await open(out, 'wx', 0o600);
    return { path: out, handle };
  } catch (error) {
    if (directory) await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

function partsOf(message) {
  if (!message || !Array.isArray(message.content)) return null;
  return message.content.map(part => ({
    type: part.type,
    length: typeof part.text === 'string' ? part.text.length : typeof part.thinking === 'string' ? part.thinking.length : null,
    ...(typeof part.text === 'string' ? { text: part.text } : {}),
    ...(typeof part.thinking === 'string' ? { thinking: part.thinking } : {}),
  }));
}

// A single serialized write queue prevents concurrent workers from interleaving JSONL records.
export async function runReplay({ calls, repeat, concurrency, config, version, registry, judge, handle }) {
  let next = 0;
  const total = calls.length * repeat;
  if (!Number.isSafeInteger(total)) throw new Error('too many replay calls');
  const tally = {};
  let writes = Promise.resolve();
  let compatibilityError;
  async function one(job) {
    let captured;
    let finished = false;
    let diagnostic;
    const wrapped = {
      find: (provider, model) => registry.find(provider, model),
      streamSimple: (model, context, options) => {
        if (config.reasoning && options?.reasoning !== config.reasoning) {
          compatibilityError = 'selected judge does not pass the requested reasoning setting to Pi';
          throw new Error(compatibilityError);
        }
        const stream = registry.streamSimple(model, context, options);
        return { result: async () => { const result = await stream.result(); if (!finished) captured = result; return result; } };
      },
    };
    const start = performance.now();
    const result = await judge(job.input, { ...config, registry: wrapped }, value => { diagnostic = value; });
    finished = true;
    if (compatibilityError) throw new Error(compatibilityError);
    const elapsedMs = Math.floor(performance.now() - start);
    const parts = partsOf(captured);
    const classification = diagnostic ?? null;
    const key = [result.outcome, result.reason ?? (result.outcome === 'defer' ? 'model_deferred' : 'verdict'), diagnostic?.kind, diagnostic?.failure ?? diagnostic?.stopReason].filter(Boolean).join(':');
    const row = {
      version, config, toolCallId: job.id, tool: job.name, iteration: job.iteration,
      inputSha256: createHash('sha256').update(JSON.stringify(job.input)).digest('hex'),
      outcome: result.outcome, reason: result.reason ?? null, classification,
      risk: result.risk_level ?? null, authorization: result.user_authorization ?? null,
      elapsedMs, stopReason: captured?.stopReason ?? null,
      usage: captured?.usage ? { output: captured.usage.output ?? null, reasoning: captured.usage.reasoning ?? null } : null,
      responseText: parts ? parts.filter(p => p.type === 'text').map(p => p.text ?? '').join('') : null,
      parts, responseMissing: !captured,
    };
    writes = writes.then(() => handle.writeFile(`${JSON.stringify(row)}\n`));
    await writes;
    tally[key] = (tally[key] ?? 0) + 1;
  }
  const workers = Array.from({ length: Math.min(concurrency, total) }, async () => {
    while (next < total) {
      const index = next++;
      await one({ ...calls[Math.floor(index / repeat)], iteration: index % repeat + 1 });
    }
  });
  const results = await Promise.allSettled(workers);
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
  return tally;
}

async function sourceHash(core) {
  const hash = createHash('sha256');
  async function visit(dir, prefix = '') {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of entries) {
      const name = `${prefix}${entry.name}`;
      if (entry.isDirectory()) await visit(join(dir, entry.name), `${name}/`);
      else if (entry.isFile()) {
        const bytes = await readFile(join(dir, entry.name));
        hash.update(`${name}\0${bytes.length}\0`).update(bytes);
      }
    }
  }
  await visit(join(core, 'src'));
  return hash.digest('hex');
}

export function buildCore(repo, platform = process.platform, run = spawnSync) {
  // pnpm is a .cmd shim on Windows; the command line is fixed and has no user input.
  const command = platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : 'pnpm';
  const args = platform === 'win32' ? ['/d', '/s', '/c', 'pnpm exec tsc --build --force'] : ['exec', 'tsc', '--build', '--force'];
  const build = run(command, args, { cwd: join(repo, 'packages/core'), stdio: 'inherit' });
  if (build.error || build.status !== 0) throw new Error(`core build failed: ${build.error?.message ?? build.status}`);
}

async function loadCheckout(repo) {
  buildCore(repo);
  const core = join(repo, 'packages/core');
  const load = path => import(pathToFileURL(path).href);
  const [judge, context, config, pi] = await Promise.all([
    load(join(core, 'dist/pi/model-judge/judge.js')),
    load(join(core, 'dist/pi/model-judge/session-context.js')),
    load(join(core, 'dist/pi/model-judge/configuration.js')),
    load(join(core, 'node_modules/@earendil-works/pi-coding-agent/dist/index.js')),
  ]);
  if (typeof judge.judgeBuiltinOperation !== 'function' || typeof context.projectJudgeContext !== 'function' || typeof config.parseJudgeConfiguration !== 'function' || !pi.ModelRegistry || !pi.ModelRuntime) throw new Error('selected checkout has incompatible judge or Pi APIs');
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  return { judge, context, config, pi, version: { commit: git('rev-parse', 'HEAD'), trackedDirty: !!git('status', '--porcelain', '--untracked-files=no'), coreSourceSha256: await sourceHash(core) } };
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (options.help) { console.log(usage); return; }
  const ids = [...options.ids];
  if (options.idsFile) ids.push(...(await readFile(options.idsFile, 'utf8')).split(/\r?\n/).filter(Boolean));
  const checkout = await loadCheckout(options.repo);
  // Use one fixed projector across versions so judge comparisons receive the same input.
  const projector = await realpath(options.repo) === await realpath(scriptRoot) ? checkout : await loadCheckout(scriptRoot);
  const config = effectiveConfig(await readFile(options.config, 'utf8'), options.overrides, projector.config.parseJudgeConfiguration, projector.config.JUDGE_CONFIG_MAX_BYTES);
  const { calls, missing } = selectCalls(await readFile(options.session, 'utf8'), ids, projector.context.projectJudgeContext);
  if (missing.length) console.error(`Unmatched IDs (${missing.length}; codemode child IDs are not transcript calls):\n${missing.join('\n')}`);
  if (!calls.length) throw new Error('no matching replayable tool calls');
  const secureWindowsDirectory = process.platform === 'win32' && !options.out
    ? (await import(pathToFileURL(join(scriptRoot, 'packages/core/dist/acp/pi-session-map.js')).href)).setWindowsOwnerOnlyAcl
    : undefined;
  const output = await createOutput(options.out, [options.repo, scriptRoot], undefined, secureWindowsDirectory);
  console.log(`Output: ${output.path}\nMatched: ${calls.length}; unmatched: ${missing.length}; calls: ${calls.length * options.repeat}`);
  try {
    const runtime = await checkout.pi.ModelRuntime.create({ authPath: join(options.agentDir, 'auth.json'), modelsPath: join(options.agentDir, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
    const registry = new checkout.pi.ModelRegistry(runtime);
    const tally = await runReplay({ ...options, calls, config, version: { judge: checkout.version, projector: projector.version }, registry, judge: checkout.judge.judgeBuiltinOperation, handle: output.handle });
    console.log(`Counts: ${JSON.stringify(tally)}`);
  } finally { await output.handle.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`judge replay: ${error.message}`); process.exitCode = 1; });
}
