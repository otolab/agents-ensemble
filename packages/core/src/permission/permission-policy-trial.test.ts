import { describe, expect, it } from 'vitest';
import {
  evaluatePermissionPolicy,
  type PermissionPolicyRules,
  type PermissionRequest,
  type PermissionVerdict,
} from './index.js';

// [仮置き・入力] #1333 の比較前に固定した13入力。既存の期待値は使わない。
// raw の parse ではなく、型どおりの request を公開 policy export に直接渡す。
const cases: { id: string; request: PermissionRequest; rules?: PermissionPolicyRules }[] = [
  { id: 'default-read', request: { toolName: 'Read', raw: {} } },
  { id: 'default-shell', request: { toolName: 'Shell', raw: {} } },
  { id: 'deny-shell', request: { toolName: 'Shell', raw: {} }, rules: { denyTools: ['Shell'] } },
  { id: 'allow-shell', request: { toolName: 'Shell', raw: {} }, rules: { allowTools: ['Shell'] } },
  { id: 'unlisted-shell', request: { toolName: 'Shell', raw: {} }, rules: { allowTools: ['Read'] } },
  { id: 'disable-read', request: { toolName: 'Read', raw: {} }, rules: { allowReadOnlyTools: false } },
  { id: 'empty-allow', request: { toolName: 'Read', raw: {} }, rules: { allowTools: [] } },
  { id: 'case-insensitive', request: { toolName: 'ShElL', raw: {} }, rules: { allowTools: ['sHeLl'] } },
  { id: 'spaced-tool', request: { toolName: ' Read ', raw: {} } },
  { id: 'spaced-list-entry', request: { toolName: 'Shell', raw: {} }, rules: { allowTools: [' Shell '] } },
  { id: 'overlap', request: { toolName: 'Shell', raw: {} }, rules: { allowTools: ['Shell'], denyTools: ['Shell'] } },
  { id: 'explicit-read-with-disabled-default', request: { toolName: 'Read', raw: {} }, rules: { allowTools: ['Read'], allowReadOnlyTools: false } },
  { id: 'metadata-variant', request: {
    toolName: 'Read', sessionId: 'trial-session',
    options: [{ optionId: 'trial-option', kind: 'reject_once', name: 'trial' }],
    raw: { toolName: 'Shell', unrelated: ['metadata'] },
  } },
];

/** [仮置き・比較器] 三値の等値だけを比較。仮置きと実装の意味比較の自動化ではない。 */
function sameResult(left: PermissionVerdict, right: PermissionVerdict): boolean {
  return left === right;
}

describe('permission policy trial #1333', () => {
  it('records independent observations through the public module export', () => {
    const observations = cases.map(({ id, request, rules }) => ({
      id, request, rules: rules ?? null, result: evaluatePermissionPolicy(request, rules),
    }));
    console.log('PERMISSION_POLICY_TRIAL ' + JSON.stringify(observations));
    // 型域だけを確認し、Lean の計算結果を製品の正解にしない。
    for (const { result } of observations) expect(['allow', 'deny', 'ask']).toContain(result);
    expect(observations.find(({ id }) => id === 'metadata-variant')!.result)
      .toBe(observations.find(({ id }) => id === 'default-read')!.result);
  });

  it('distinguishes all three verdicts in the local equality comparison', () => {
    const values: PermissionVerdict[] = ['allow', 'deny', 'ask'];
    for (const left of values) for (const right of values) {
      expect(sameResult(left, right)).toBe(left === right);
    }
    // 実測値を他の三値へ差し替えたら一致が壊れる、という局所確認。
    const observed = evaluatePermissionPolicy({ toolName: 'Read', raw: {} });
    for (const replacement of values.filter((value) => value !== observed)) {
      expect(sameResult(observed, replacement)).toBe(false);
    }
  });
});
