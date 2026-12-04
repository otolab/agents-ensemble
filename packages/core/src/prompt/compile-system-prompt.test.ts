import { describe, expect, it } from 'vitest';
import {
  KIND_FILTER_PROFILE,
  TEST_ISSUE_URL,
  TEST_PROFILE,
} from './testing/test-profile.js';
import { compileConductorSystemPrompt } from './compile-system-prompt.js';

const TEST_ISSUE_CONTEXT = {
  issue: {
    owner: 'org',
    repo: 'repo',
    number: 42,
    url: TEST_ISSUE_URL,
  },
  title: 'Test issue title',
  body: 'Test issue body for conductor.',
  state: 'OPEN',
  labels: ['bug'],
  comments: [
    {
      author: 'reviewer',
      body: 'Please check acceptance criteria.',
      createdAt: '2026-08-07T12:00:00Z',
    },
  ],
};

describe('compileConductorSystemPrompt', () => {
  it('captures the issue conductor compile output after module separation', () => {
    expect(compileConductorSystemPrompt({ issueUrl: TEST_ISSUE_URL, profile: TEST_PROFILE, issueContext: TEST_ISSUE_CONTEXT })).toMatchSnapshot();
  });

  it('includes ensemble base and conductor instructions', () => {
    const prompt = compileConductorSystemPrompt({
      issueUrl: TEST_ISSUE_URL,
      profile: TEST_PROFILE,
    });

    expect(prompt).toContain('**conductor**');
    expect(prompt).toContain('Issue #42');
    expect(prompt).toContain('Current State');
    expect(prompt).toContain('**implementer**: `implementer`');
    expect(prompt).toContain('**harness**');
    expect(prompt).toContain('常駐する');
    expect(prompt).toContain('作業フローの連鎖');
    expect(prompt).toContain('resolve_permission');
    expect(prompt).toContain('明らかなミスか攻撃に類する操作に限ります');
    expect(prompt).toContain('拒否に相当する直接選択');
    expect(prompt).toContain('`ask_human` と `relatedPermissionId`');
    expect(prompt).toContain('`rawIsFiltered: true`');
  });

  it('merges profile agent module after ensemble instructions', () => {
    const prompt = compileConductorSystemPrompt({
      issueUrl: TEST_ISSUE_URL,
      profile: TEST_PROFILE,
      agentModule: {
        instructions: ['profile 固有の指示。'],
      },
    });

    expect(prompt).toContain('profile 固有の指示');
    expect(prompt).toContain('演奏しない');
    expect(prompt).toContain('Instructions');
  });

  it('includes profile materials in Prepared Materials', () => {
    const prompt = compileConductorSystemPrompt({
      issueUrl: TEST_ISSUE_URL,
      profile: {
        ...TEST_PROFILE,
        materials: [
          {
            id: 'team',
            title: 'Team definition',
            content: '# team\n\nprofile team 定義',
          },
        ],
      },
    });

    expect(prompt).toContain('記載された役割に従って参照し、適用される指示に従う');
    expect(prompt).toContain('## Prepared Materials');
    expect(prompt).toContain('### Team definition');
    expect(prompt).toContain('profile team 定義');
  });

  it('includes user instructions before profile materials without depending on the profile', () => {
    const prompt = compileConductorSystemPrompt({
      issueUrl: TEST_ISSUE_URL,
      profile: TEST_PROFILE,
      userInstructions: {
        id: 'user-instructions',
        title: 'User instructions (~/.ensemble/AGENTS.md)',
        content: '共有するオペレータ前提',
      },
    });

    expect(prompt).toContain('### User instructions (~/.ensemble/AGENTS.md)');
    expect(prompt).toContain('共有するオペレータ前提');
    expect(prompt).toContain('Prepared Materials の文書は');
  });

  it('includes common and conductor-only materials, excluding worker-only materials', () => {
    const prompt = compileConductorSystemPrompt({
      issueUrl: TEST_ISSUE_URL,
      profile: KIND_FILTER_PROFILE,
    });

    expect(prompt).toContain('fixture common material');
    expect(prompt).toContain('fixture conductor-only material');
    expect(prompt).not.toContain('fixture implementer-only material');
    expect(prompt).not.toContain('fixture reviewer-only material');
  });

  it('includes issue context in Prepared Materials when provided', () => {
    const prompt = compileConductorSystemPrompt({
      issueUrl: TEST_ISSUE_URL,
      profile: TEST_PROFILE,
      issueContext: TEST_ISSUE_CONTEXT,
    });

    expect(prompt).toContain('### Issue context (#42)');
    expect(prompt).toContain('Test issue title');
    expect(prompt).toContain('Test issue body for conductor.');
    expect(prompt).toContain('Please check acceptance criteria.');
    expect(prompt).toContain('# issue.context');
    expect(prompt).toContain('Test issue title');
  });
});
