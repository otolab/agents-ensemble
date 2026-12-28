import { mkdir, mkdtemp as createTempDir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenQuestionRegistry } from '../escalation/open-question.js';
import { resolveEnsemblePaths } from '../ensemble-paths.js';
import { SessionOwnership } from './session-ownership.js';
import {
  loadOpenQuestionsStore,
  OPEN_QUESTIONS_STORE_VERSION,
  openQuestionsStorePath,
  saveOpenQuestionsStore as saveWithLease,
} from './open-questions-store.js';

async function saveOpenQuestionsStore(path: string, snapshot: Parameters<typeof saveWithLease>[1]) {
  const owner = await SessionOwnership.acquireProvider(`${dirname(path)}.json`);
  try {
    await owner.runWrite((lease) => saveWithLease(path, snapshot, owner, lease));
  } finally {
    await owner.closeWritesAndDrain();
    owner.release();
  }
}

const ISSUE_URL = 'https://github.com/org/repo/issues/1';

describe('open questions store', () => {
  let tempDir = '';

  afterEach(async () => {
    try {
      if (tempDir) await rm(tempDir, { recursive: true, force: true });
    } finally {
      vi.unstubAllEnvs();
      tempDir = '';
    }
  });

  async function createHome(): Promise<string> {
    const directory = await createTempDir(
      join(tmpdir(), 'ensemble-open-questions-'),
    );
    vi.stubEnv('HOME', directory);
    if (process.platform === 'win32') vi.stubEnv('USERPROFILE', directory);
    vi.stubEnv('ENSEMBLE_USER_ROOT', undefined);
    const actualRoot = resolveEnsemblePaths({ repoRoot: directory }).userRoot;
    const expectedRoot = join(directory, '.ensemble');
    if (actualRoot !== expectedRoot) {
      throw new Error(`Test HOME isolation failed: expected ${expectedRoot}, got ${actualRoot}`);
    }
    return directory;
  }

  it('rejects an empty open questions file', async () => {
    tempDir = await createHome();
    const path = join(tempDir, 'empty.yaml');
    await writeFile(path, '');
    await expect(loadOpenQuestionsStore(path)).rejects.toThrow();
  });

  it('round-trips the registry snapshot and preserves sequence for future IDs', async () => {
    tempDir = await createHome();
    const path = openQuestionsStorePath({
      repoRoot: tempDir,
      conductorAgentId: 'agent-1',
      issueUrl: ISSUE_URL,
    });
    const snapshot = {
      sequence: 4,
      openQuestions: [
        {
          id: 'inq-4',
          question: 'Which deployment target?',
          responseType: 'choice' as const,
          choices: [
            { id: 'staging', label: 'Staging' },
            { id: 'production', label: 'Production' },
          ],
          context: 'Release is ready.',
          source: 'conductor' as const,
          status: 'answered' as const,
          askedAt: 1_735_689_600_000,
          answer: 'Production',
          selectedChoice: 'production',
          answeredAt: 1_735_689_601_000,
          answeredBy: 'operator' as const,
          sourceMessage: 'Ship it.',
          rationale: 'All checks passed.',
        },
      ],
    };

    await saveOpenQuestionsStore(path, snapshot);

    expect(await loadOpenQuestionsStore(path)).toEqual(snapshot);
    expect(await readFile(path, 'utf8')).toContain(
      `version: ${OPEN_QUESTIONS_STORE_VERSION}`,
    );
    const [fileInfo, directoryInfo] = await Promise.all([
      stat(path),
      stat(dirname(path)),
    ]);
    expect(fileInfo.mode & 0o777).toBe(0o600);
    expect(directoryInfo.mode & 0o777).toBe(0o700);
    await expect(
      readFile(
        resolveEnsemblePaths({ repoRoot: tempDir })
          .legacyHashOpenQuestionsPath('agent-1'),
        'utf8',
      ),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(
      readFile(
        resolveEnsemblePaths({ repoRoot: tempDir })
          .legacyOpenQuestionsPath('agent-1'),
        'utf8',
      ),
    ).rejects.toMatchObject({ code: 'ENOENT' });

    const restored = new OpenQuestionRegistry();
    restored.restore((await loadOpenQuestionsStore(path))!);
    expect(
      restored.enqueue({
        question: 'Next question',
        responseType: 'text',
      }).id,
    ).toBe('inq-5');
  });

  it('preserves question IDs without the registry-generated inq-N form', async () => {
    tempDir = await createHome();
    const path = openQuestionsStorePath({
      repoRoot: tempDir,
      conductorAgentId: 'agent-custom-id',
      issueUrl: ISSUE_URL,
    });
    const snapshot = {
      sequence: 8,
      openQuestions: [
        {
          id: 'inq-yaml-8',
          question: 'Question from a stored snapshot',
          responseType: 'text' as const,
          source: 'conductor' as const,
          status: 'open' as const,
          askedAt: 1,
        },
      ],
    };

    await saveOpenQuestionsStore(path, snapshot);

    await expect(loadOpenQuestionsStore(path)).resolves.toEqual(snapshot);
  });

  it('returns undefined when the YAML store does not exist', async () => {
    tempDir = await createHome();

    await expect(
      loadOpenQuestionsStore(
        openQuestionsStorePath({
          repoRoot: tempDir,
          conductorAgentId: 'missing-agent',
          issueUrl: ISSUE_URL,
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it('rejects unsupported versions and malformed questions', async () => {
    tempDir = await createHome();
    const path = openQuestionsStorePath({
      repoRoot: tempDir,
      conductorAgentId: 'agent-invalid',
      issueUrl: ISSUE_URL,
    });
    await mkdir(dirname(path), { recursive: true });

    await writeFile(
      path,
      'version: 2\nsequence: 0\nopenQuestions: []\n',
      'utf8',
    );
    await expect(loadOpenQuestionsStore(path)).rejects.toThrow(
      /Unsupported open questions YAML version: 2/,
    );

    await writeFile(
      path,
      'version: 1\nsequence: 0\nopenQuestions:\n  - id: inq-1\n',
      'utf8',
    );
    await expect(loadOpenQuestionsStore(path)).rejects.toThrow(
      /openQuestions\[0\]\.question/,
    );
  });

  it('rejects a sequence behind an existing question ID before restore can overwrite it', async () => {
    tempDir = await createHome();
    const path = openQuestionsStorePath({
      repoRoot: tempDir,
      conductorAgentId: 'agent-sequence-mismatch',
      issueUrl: ISSUE_URL,
    });
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      [
        'version: 1',
        'sequence: 1',
        'openQuestions:',
        '  - id: inq-2',
        '    question: Existing question',
        '    responseType: text',
        '    status: open',
        '    source: conductor',
        '    askedAt: 1',
      ].join('\n'),
      'utf8',
    );

    await expect(loadOpenQuestionsStore(path)).rejects.toThrow(
      /sequence is behind question id inq-2/,
    );
  });

  it('rejects duplicate IDs that would overwrite each other during restore', async () => {
    tempDir = await createHome();
    const path = openQuestionsStorePath({
      repoRoot: tempDir,
      conductorAgentId: 'agent-duplicate-id',
      issueUrl: ISSUE_URL,
    });
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      [
        'version: 1',
        'sequence: 1',
        'openQuestions:',
        '  - id: inq-1',
        '    question: First question',
        '    responseType: text',
        '    status: open',
        '    source: conductor',
        '    askedAt: 1',
        '  - id: inq-1',
        '    question: Second question',
        '    responseType: text',
        '    status: open',
        '    source: conductor',
        '    askedAt: 2',
      ].join('\n'),
      'utf8',
    );

    await expect(loadOpenQuestionsStore(path)).rejects.toThrow(
      /duplicate id inq-1/,
    );
  });
});
