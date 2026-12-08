// Temporary Issue #970 diagnostic. All paths are created under the runner's temp directory.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const roots = [];
function makeRoot(prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(root);
  return root;
}
function errorDetails(error) {
  return { name: error.name, code: error.code, errcode: error.errcode, errstr: error.errstr, message: error.message };
}
function probe(label, dbPath) {
  const parent = path.dirname(dbPath);
  const stat = fs.statSync(parent);
  const result = {
    label, dbPath, chars: dbPath.length, utf8Bytes: Buffer.byteLength(dbPath),
    parent, parentChars: parent.length, parentExists: fs.existsSync(parent),
    parentDirectory: stat.isDirectory(), parentMode: stat.mode.toString(8),
    dbExisted: fs.existsSync(dbPath),
  };
  try {
    fs.writeFileSync(dbPath, 'probe', { flag: 'wx' });
    result.regularFile = 'created';
    fs.unlinkSync(dbPath);
  } catch (error) {
    result.regularFile = errorDetails(error);
  }
  let db;
  try {
    db = new DatabaseSync(dbPath);
    result.sqliteOpen = 'success';
    db.exec('BEGIN IMMEDIATE');
    result.beginImmediate = 'success';
    db.exec('CREATE TABLE probe (value INTEGER); INSERT INTO probe VALUES (1)');
    result.sqliteWrite = 'success';
    db.exec('ROLLBACK');
  } catch (error) {
    result.sqliteError = errorDetails(error);
  } finally {
    if (db) db.close();
  }
  console.log(JSON.stringify(result));
}

try {
  const memory = new DatabaseSync(':memory:');
  const sqliteVersion = memory.prepare('SELECT sqlite_version() AS version').get().version;
  memory.close();
  console.log(JSON.stringify({ node: process.version, sqliteVersion, platform: process.platform,
    arch: process.arch, osRelease: os.release(), tmpdir: os.tmpdir(), runnerTemp: process.env.RUNNER_TEMP }));
  const original = makeRoot('workspace-maintenance-config-');
  const shorter = makeRoot('w-');
  const config = path.join(original, 'alternate.yaml');
  fs.writeFileSync(config, 'version: 1\n');
  const scope = sha256(fs.realpathSync(config));
  function workspace(parent) {
    const dir = path.join(parent, 'operator-agents', '.config-scopes', scope, 'test');
    fs.mkdirSync(dir, { recursive: true });
    return fs.realpathSync(dir);
  }
  const actual = workspace(original);
  const shorterRoot = workspace(shorter);
  function lockPath(root) {
    return path.join(path.dirname(root), `.ensemble-workspace-lock-${sha256(root)}.sqlite`);
  }
  const originalLock = lockPath(actual);
  probe('original fixture layout and lock name', originalLock);
  probe('same parent, short DB name', path.join(path.dirname(actual), 'p.sqlite'));
  probe('shorter temp parent, original layout and lock name', lockPath(shorterRoot));
  for (const length of [250, 255, 259, 260, 261, 265, 270]) {
    const parent = path.dirname(actual);
    const filename = 'x'.repeat(length - parent.length - 1 - '.sqlite'.length) + '.sqlite';
    probe(`same parent, controlled DB path length ${length}`, path.join(parent, filename));
  }
  probe('original lock path with Windows namespace', path.toNamespacedPath(originalLock));
} finally {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}
