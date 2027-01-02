import { describe, expect, it, vi } from 'vitest';
import { run, stripStatus, titleFor } from '../../../.github/scripts/pr-status-title.mjs';

describe('PR status title', () => {
  it('adds ✅ on success and ❌ on failure', () => {
    expect(titleFor('feat: admin portal', 'success')).toBe('✅ feat: admin portal');
    expect(titleFor('feat: admin portal', 'failure')).toBe('❌ feat: admin portal');
    expect(titleFor('feat: admin portal', 'timed_out')).toBe('❌ feat: admin portal');
  });

  it('replaces an existing mark instead of stacking them', () => {
    expect(titleFor('❌ fix: ci', 'success')).toBe('✅ fix: ci');
    expect(titleFor('✅ fix: ci', 'failure')).toBe('❌ fix: ci');
    expect(titleFor('✅ ✅ ❌  fix: ci', 'success')).toBe('✅ fix: ci');
    expect(titleFor('✅ fix: ci', 'success')).toBe('✅ fix: ci');
  });

  it('leaves the title alone for cancelled or skipped runs', () => {
    for (const c of ['cancelled', 'skipped', 'neutral', null]) expect(titleFor('✅ fix: ci', c)).toBeNull();
  });

  it('strips only leading marks', () => {
    expect(stripStatus('✅ fix: ci')).toBe('fix: ci');
    expect(stripStatus('✔️ fix: ci')).toBe('fix: ci');
    expect(stripStatus('fix: make ✅ work')).toBe('fix: make ✅ work');
    expect(stripStatus('fix: ci')).toBe('fix: ci');
  });
});

describe('PR status title workflow script', () => {
  const HEAD = 'a'.repeat(40);

  function fakeGithub(pr: { title: string; sha?: string; state?: string }, openPrs: unknown[] = []) {
    const update = vi.fn(async () => ({}));
    return {
      update,
      github: {
        paginate: vi.fn(async () => openPrs),
        rest: {
          pulls: {
            list: vi.fn(),
            get: vi.fn(async () => ({
              data: { title: pr.title, state: pr.state ?? 'open', head: { sha: pr.sha ?? HEAD } },
            })),
            update,
          },
        },
      },
    };
  }

  const context = (action: string, conclusion: string | null, prs = [{ number: 7 }]) => ({
    repo: { owner: 'o', repo: 'r' },
    payload: { action, workflow_run: { head_sha: HEAD, conclusion, pull_requests: prs } },
  });
  const core = { info: vi.fn() };

  it('marks the PR when CI completes', async () => {
    const { github, update } = fakeGithub({ title: 'feat: x' });
    await run({ github, context: context('completed', 'success'), core });
    expect(update).toHaveBeenCalledWith({ owner: 'o', repo: 'r', pull_number: 7, title: '✅ feat: x' });
  });

  it('clears the mark when a new run starts', async () => {
    const { github, update } = fakeGithub({ title: '❌ feat: x' });
    await run({ github, context: context('requested', null), core });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ title: 'feat: x' }));
  });

  it('ignores runs for an older commit and unchanged titles', async () => {
    const stale = fakeGithub({ title: 'feat: x', sha: 'b'.repeat(40) });
    await run({ github: stale.github, context: context('completed', 'failure'), core });
    expect(stale.update).not.toHaveBeenCalled();

    const same = fakeGithub({ title: '✅ feat: x' });
    await run({ github: same.github, context: context('completed', 'success'), core });
    expect(same.update).not.toHaveBeenCalled();
  });

  it('finds fork PRs by head commit', async () => {
    const { github, update } = fakeGithub({ title: 'feat: fork' }, [
      { number: 3, head: { sha: 'c'.repeat(40) } },
      { number: 9, head: { sha: HEAD } },
    ]);
    await run({ github, context: context('completed', 'failure', []), core });
    expect(update).toHaveBeenCalledWith({ owner: 'o', repo: 'r', pull_number: 9, title: '❌ feat: fork' });
  });
});
