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
   or: node packages/core/scripts/replay-model-judge.mjs --judge-json FILE (--issue-url URL | --github-repo OWNER/REPO) --worker-session NAME=GENERATION:SESSION_ID... [options]
  --inputs FILE     JSON array of {sessionId, toolCallId, input} child overrides
  --tool NAME       select judge records by tool name (judge-json mode)
  --defer-reason R  select judge records by defer reason (judge-json mode)
  --repo-root DIR   clone for session lookup (default: current directory)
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
    'ids-file': { type: 'string' }, 'judge-json': { type: 'string' }, 'issue-url': { type: 'string' },
    'github-repo': { type: 'string' }, 'repo-root': { type: 'string' },
    'worker-session': { type: 'string', multiple: true }, tool: { type: 'string' }, 'defer-reason': { type: 'string' },
    inputs: { type: 'string' }, repo: { type: 'string' }, 'agent-dir': { type: 'string' }, config: { type: 'string' },
    provider: { type: 'string' }, model: { type: 'string' }, 'timeout-ms': { type: 'string' },
    'max-tokens': { type: 'string' }, reasoning: { type: 'string' }, repeat: { type: 'string' },
    concurrency: { type: 'string' }, out: { type: 'string' },
  } });
  if (values.help) return { help: true };
  const judgeMode = !!values['judge-json'];
  if (judgeMode) {
    if (values.session || values.id?.length || values['ids-file']) throw new Error('judge-json and session modes are mutually exclusive');
    if ((!values['issue-url'] && !values['github-repo']) || !values['worker-session']?.length) throw new Error('judge-json requires scope and --worker-session');
  } else {
    if (!values.session || (!values.id?.length && !values['ids-file'])) throw new Error('specify --session and at least one --id or --ids-file');
    if (values['issue-url'] || values['github-repo'] || values['worker-session']?.length || values.tool || values['defer-reason'] || values['repo-root']) throw new Error('session lookup options require --judge-json');
  }
  const agentDir = resolve(values['agent-dir'] ?? (env.PI_CODING_AGENT_DIR || join(homedir(), '.ensemble/pi')));
  return {
    session: values.session ? resolve(values.session) : undefined, ids: values.id ?? [], idsFile: values['ids-file'],
    judgeJson: values['judge-json'] ? resolve(values['judge-json']) : undefined,
    issueUrl: values['issue-url'], githubRepo: values['github-repo'], repoRoot: resolve(values['repo-root'] ?? process.cwd()),
    workerSessions: values['worker-session'] ?? [], tool: values.tool, deferReason: values['defer-reason'],
    inputsFile: values.inputs ? resolve(values.inputs) : undefined,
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

export function parseChildInputs(source) {
  let entries;
  try { entries = JSON.parse(source); } catch { throw new Error('inputs file is not valid JSON'); }
  if (!Array.isArray(entries)) throw new Error('inputs file must be a JSON array');
  const seen = new Set();
  for (const item of entries) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).sort().join(',') !== 'input,sessionId,toolCallId'
      || typeof item.sessionId !== 'string' || !item.sessionId.trim() || typeof item.toolCallId !== 'string' || !item.toolCallId.trim()
      || !item.input || typeof item.input !== 'object' || Array.isArray(item.input)) throw new Error('invalid child input entry');
    const key = JSON.stringify([item.sessionId, item.toolCallId]);
    if (seen.has(key)) throw new Error('duplicate child input entry');
    seen.add(key);
  }
  return entries;
}

// Never open a SessionManager on the source: it can migrate and rewrite it.
export function selectCalls(source, ids, project, overrides = []) {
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
  const direct = new Map();
  const children = new Map();
  const results = new Map();
  for (let i = 1; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry.id !== 'string' || !entry.id || byId.has(entry.id)) throw new Error('session has missing or duplicate entry IDs');
    byId.set(entry.id, { entry, index: i });
    const message = entry.type === 'message' ? entry.message : undefined;
    if (message?.role === 'assistant' && Array.isArray(message.content)) for (const part of message.content) {
      if (part?.type !== 'toolCall' || typeof part.id !== 'string') continue;
      const matches = direct.get(part.id) ?? []; matches.push({ entry, part }); direct.set(part.id, matches);
    }
    if (message?.role === 'toolResult' && typeof message.toolCallId === 'string') {
      const matches = results.get(message.toolCallId) ?? []; matches.push(entry); results.set(message.toolCallId, matches);
    }
    if (message?.role === 'toolResult' && message.nestedCalls !== undefined) {
      if (!message.nestedCalls || !Array.isArray(message.nestedCalls.calls)) throw new Error('invalid nestedCalls record');
      for (const part of message.nestedCalls.calls) {
        if (!part || typeof part.id !== 'string' || !part.id) throw new Error('invalid nested call ID');
        const matches = children.get(part.id) ?? []; matches.push({ entry, part }); children.set(part.id, matches);
      }
    }
  }
  function branchTo(entry, id) {
    const branch = [];
    let current = byId.get(entry.id);
    while (current) {
      branch.push(current.entry);
      const parent = current.entry.parentId;
      if (parent === null) break;
      const previous = typeof parent === 'string' ? byId.get(parent) : undefined;
      if (!previous || previous.index >= current.index) throw new Error(`broken parent chain for toolCallId: ${id}`);
      current = previous;
    }
    return branch.reverse();
  }
  const calls = []; const missing = [];
  for (const id of wanted) {
    const roots = direct.get(id) ?? []; const nested = children.get(id) ?? [];
    if (roots.length + nested.length > 1) throw new Error(`ambiguous duplicate toolCallId: ${id}`);
    if (!roots.length && !nested.length) { missing.push(id); continue; }
    const override = overrides.find(item => item.sessionId === header.id && item.toolCallId === id);
    if (roots.length) {
      if (override) throw new Error(`child input supplied for direct call: ${id}`);
      const { entry, part } = roots[0];
      const input = project(branchTo(entry, id), header.cwd, id, part.name, part.arguments);
      if (!input) throw new Error(`cannot reconstruct judge input for toolCallId: ${id}`);
      calls.push({ id, name: part.name, input, inputSource: 'transcript' });
      continue;
    }
    const { entry: result, part } = nested[0];
    const parentId = result.message.toolCallId;
    const prefix = `${parentId}/`;
    if (typeof parentId !== 'string' || !id.startsWith(prefix) || !/^[1-9]\d*$/.test(id.slice(prefix.length))) throw new Error(`not a direct child: ${id}`);
    const parents = direct.get(parentId) ?? [];
    if (parents.length !== 1 || (results.get(parentId) ?? []).length !== 1 || parents[0].part.name !== 'codemode' || !['toolUse', 'stop'].includes(parents[0].entry.message.stopReason)
      || parents[0].part.argumentsError) throw new Error(`ambiguous or invalid codemode parent: ${id}`);
    const resultBranch = branchTo(result, id);
    if (!resultBranch.some(item => item.id === parents[0].entry.id)) throw new Error(`parent result is not descended from codemode call: ${id}`);
    if (typeof part.name !== 'string' || !part.name.trim()) throw new Error(`missing child tool name: ${id}`);
    if (override && (typeof header.id !== 'string' || !header.id)) throw new Error('session ID required for child inputs');
    const raw = override ? override.input : part.arguments;
    if (raw === undefined) throw new Error(`child input missing or omitted: ${id}`);
    const input = project(branchTo(parents[0].entry, id), header.cwd, id, part.name, raw, true);
    if (!input) throw new Error(`cannot reconstruct judge input for toolCallId: ${id}`);
    calls.push({ id, name: part.name, input, inputSource: override ? 'user-json' : 'nested-request' });
  }
  return { calls, missing };
}

export async function selectJudgeRecords(data, options, inputs, project, readHistory) {
  if (!data || typeof data !== 'object' || typeof data.conductorAgentId !== 'string' || !data.conductorAgentId.trim()
    || !Array.isArray(data.records) || !Array.isArray(data.workers) || data.log?.status !== 'available') throw new Error('invalid or unavailable workers judge JSON');
  if (data.log.ambiguousRequests > 0) throw new Error('workers judge reported ambiguous requests');
  const selections = new Map(); const sessionIds = new Set();
  for (const value of options.workerSessions) {
    const match = /^([^=:]+)=([1-9]\d*):([^:]+)$/.exec(value);
    if (!match || selections.has(match[1]) || sessionIds.has(match[3]) || match[1] !== match[1].trim() || match[3] !== match[3].trim()) throw new Error('invalid or duplicate --worker-session');
    sessionIds.add(match[3]);
    selections.set(match[1], { generation: positiveInt(match[2], 'generation'), sessionId: match[3] });
  }
  const records = data.records.filter(record => {
    if (!record || typeof record !== 'object' || typeof record.worker !== 'string' || typeof record.toolCallId !== 'string'
      || typeof record.requestId !== 'string' || !Array.isArray(record.deferReasons)) throw new Error('invalid workers judge record');
    return (!options.tool || record.toolName === options.tool) && (!options.deferReason || record.deferReasons.includes(options.deferReason));
  });
  if (!records.length) throw new Error('no matching judge records');
  const grouped = new Map(); const requestIds = new Set();
  for (const record of records) {
    if (!record.requestId.trim() || requestIds.has(record.requestId)) throw new Error('missing or duplicate request ID');
    requestIds.add(record.requestId);
    if (!selections.has(record.worker)) throw new Error(`missing --worker-session for ${record.worker}`);
    if (record.ambiguous || !record.toolName) throw new Error(`ambiguous or incomplete judge record: ${record.requestId}`);
    const group = grouped.get(record.worker) ?? []; group.push(record); grouped.set(record.worker, group);
  }
  const all = []; const owners = new Map(); const resolved = [];
  for (const [worker, group] of grouped) {
    const selected = selections.get(worker);
    const status = data.workers.filter(item => item.worker === worker);
    if (status.length !== 1 || status[0].status !== 'available' || status[0].incomplete) throw new Error(`unavailable or incomplete worker: ${worker}`);
    const history = await readHistory({ repoRoot: options.repoRoot, conductorAgentId: data.conductorAgentId, workerName: worker,
      issueUrl: options.issueUrl, githubRepo: options.githubRepo, generation: selected.generation, includeSourceFiles: true, includePiToolCalls: true });
    if (history.status !== 'supported' || history.reader !== 'pi-acp-jsonl' || history.sourceFiles?.length !== 1 || !history.piToolCalls || history.piToolCalls.incomplete) throw new Error(`cannot resolve Pi transcript for ${worker}`);
    const path = history.sourceFiles[0]; const source = await readFile(path, 'utf8');
    let header; try { header = JSON.parse(source.split('\n')[0]); } catch { throw new Error(`invalid transcript header for ${worker}`); }
    if (header.id !== selected.sessionId) throw new Error(`session ID mismatch for ${worker}`);
    for (const id of history.piToolCalls.ids) {
      const matches = owners.get(id) ?? []; matches.push(worker); owners.set(id, matches);
    }
    resolved.push({ worker, group, selected, path, source });
  }
  for (const { worker, group, selected, path, source } of resolved) {
    for (const record of group) {
      const matches = owners.get(record.toolCallId) ?? [];
      if (matches.length !== 1 || matches[0] !== worker) throw new Error(`ambiguous or missing active-branch ID: ${record.toolCallId}`);
    }
    const { calls, missing } = selectCalls(source, group.map(record => record.toolCallId), project, inputs);
    if (missing.length) throw new Error(`unmatched toolCallIds: ${missing.join(', ')}`);
    for (const record of group) {
      const call = calls.find(item => item.id === record.toolCallId);
      if (!call || call.name !== record.toolName) throw new Error(`tool name mismatch: ${record.toolCallId}`);
      all.push({ ...call, provenance: { conductorAgentId: data.conductorAgentId, issueUrl: options.issueUrl ?? null,
        githubRepo: options.githubRepo ?? null, worker, generation: selected.generation, sessionId: selected.sessionId, sessionFile: path, requestId: record.requestId } });
    }
  }
  return all;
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
      inputSource: job.inputSource, ...(job.provenance ? { provenance: job.provenance } : {}),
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
  const inputs = options.inputsFile ? parseChildInputs(await readFile(options.inputsFile, 'utf8')) : [];
  let calls;
  let missing = [];
  if (options.judgeJson) {
    const history = await import(pathToFileURL(join(scriptRoot, 'packages/core/dist/session/worker-session-history.js')).href);
    calls = await selectJudgeRecords(JSON.parse(await readFile(options.judgeJson, 'utf8')), options, inputs, projector.context.projectJudgeContext, history.readWorkerSessionHistory);
  } else {
    const source = await readFile(options.session, 'utf8');
    ({ calls, missing } = selectCalls(source, ids, projector.context.projectJudgeContext, inputs));
    const sessionId = JSON.parse(source.split('\n').find(line => line.trim())).id ?? null;
    calls = calls.map(call => ({ ...call, provenance: { sessionFile: options.session, sessionId } }));
  }
  if (missing.length) console.error(`Unmatched IDs (${missing.length}):\n${missing.join('\n')}`);
  if (!calls.length) throw new Error('no matching replayable tool calls');
  for (const item of inputs) {
    if (!calls.some(call => call.id === item.toolCallId && call.provenance?.sessionId === item.sessionId && call.inputSource === 'user-json')) throw new Error(`unused child input: ${item.sessionId} ${item.toolCallId}`);
  }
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
