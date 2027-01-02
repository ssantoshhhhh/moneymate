// @ts-check
/**
 * Keeps a CI status mark at the start of pull-request titles:
 *   "✅ feat: ..." when the CI workflow passed, "❌ feat: ..." when it failed.
 * The mark is removed as soon as a new CI run starts, so a stale ✅ never sits
 * on a commit that has not been checked yet.
 *
 * Used by .github/workflows/pr-status-title.yml through actions/github-script.
 */

export const PASS = '✅';
export const FAIL = '❌';

/** Conclusions that count as a failed check. cancelled/skipped/neutral leave the title alone. */
const FAILED = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);

/** Strips any leading status marks (also repeated ones, or ones from older bot versions). */
export function stripStatus(title) {
  return title.replace(/^(?:\s*(?:✅|❌|✔️|✖️)️?)+\s*/u, '');
}

/**
 * The title for a CI conclusion, or null when this conclusion should not
 * change it (e.g. a run cancelled because a newer commit was pushed).
 * @param {string} title
 * @param {string | null} conclusion
 * @returns {string | null}
 */
export function titleFor(title, conclusion) {
  const base = stripStatus(title);
  if (conclusion === 'success') return `${PASS} ${base}`;
  if (conclusion && FAILED.has(conclusion)) return `${FAIL} ${base}`;
  return null;
}

/**
 * actions/github-script entry point for a `workflow_run` event.
 * @param {{ github: any, context: any, core: any }} args
 */
export async function run({ github, context, core }) {
  const runInfo = context.payload.workflow_run;
  const { owner, repo } = context.repo;
  const completed = context.payload.action === 'completed';

  // Same-repo PRs are listed on the run; PRs from forks are not, so fall back
  // to matching open PRs by head commit.
  let numbers = (runInfo.pull_requests ?? []).map((p) => p.number);
  if (numbers.length === 0) {
    const open = await github.paginate(github.rest.pulls.list, { owner, repo, state: 'open', per_page: 100 });
    numbers = open.filter((p) => p.head.sha === runInfo.head_sha).map((p) => p.number);
  }
  if (numbers.length === 0) {
    core.info(`No open pull request for ${runInfo.head_sha}`);
    return;
  }

  for (const number of numbers) {
    const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: number });
    if (pr.state !== 'open') continue;
    // A run for an older commit must not overwrite the status of the newest one.
    if (pr.head.sha !== runInfo.head_sha) {
      core.info(
        `#${number}: run is for ${runInfo.head_sha.slice(0, 7)}, PR head is ${pr.head.sha.slice(0, 7)} - skipped`,
      );
      continue;
    }
    const next = completed ? titleFor(pr.title, runInfo.conclusion) : stripStatus(pr.title);
    if (next === null || next === pr.title) {
      core.info(`#${number}: title unchanged (${completed ? runInfo.conclusion : 'run started'})`);
      continue;
    }
    await github.rest.pulls.update({ owner, repo, pull_number: number, title: next });
    core.info(`#${number}: "${pr.title}" -> "${next}"`);
  }
}
