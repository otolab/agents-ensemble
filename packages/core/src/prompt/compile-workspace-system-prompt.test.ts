import { describe, expect, it } from 'vitest';
import { compileWorkspaceConductorSystemPrompt, createWorkspacePiKickoffPrompt } from './compile-workspace-system-prompt.js';
import { TEST_PROFILE } from './testing/test-profile.js';

describe('compileWorkspaceConductorSystemPrompt', () => {
  it('combines common conductor tools with workspace instructions without ticket guidance', () => {
    const prompt = compileWorkspaceConductorSystemPrompt({
      workspaceSlugKey: 'research', profile: TEST_PROFILE, briefText: '調査する',
    });
    expect(prompt).toContain('resolve_permission');
    expect(prompt).toContain('自分の判断で拒否するのはこの場合に限る');
    expect(prompt).toContain('`relatedPermissionId` で pending と紐付ける');
    expect(prompt).toContain('`rawIsFiltered: true`');
    expect(prompt).toContain('create_note');
    expect(prompt).toContain('調査する');
    expect(prompt).not.toMatch(/register_github_watch|github\.update|operator\.githubLogin|Issue #\d|Issue \/ PR を source of truth/);
    expect(prompt).toMatchSnapshot();
  });

  it('treats an omitted brief as a placeholder and waits for operator input', () => {
    const prompt = compileWorkspaceConductorSystemPrompt({
      workspaceSlugKey: 'research', profile: TEST_PROFILE, briefText: '(empty)',
      waitForOperatorInstruction: true,
    });
    expect(prompt).toContain('(empty)');
    expect(prompt).toContain('作業を推測せず、オペレータの指示が届くまで待つ');
    expect(createWorkspacePiKickoffPrompt('research', '(empty)', true))
      .toContain('Wait for the operator');

    const explicitBrief = compileWorkspaceConductorSystemPrompt({
      workspaceSlugKey: 'research', profile: TEST_PROFILE, briefText: '(empty)',
    });
    expect(explicitBrief).not.toContain('作業を推測せず、オペレータの指示が届くまで待つ');
    expect(createWorkspacePiKickoffPrompt('research', '(empty)'))
      .toContain('Follow the brief');
  });
});
