import { execFile } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";

const execute = promisify(execFile);
const POLL_MS = 10_000;

type Gh = (args: string[], token: string) => Promise<string>;
type Clock = { now(): number; sleep(ms: number): Promise<void> };
export type MergeOptions = {
  repo: string;
  pullRequest: string;
  mergeMethod: string;
  checksToken: string;
  mergeToken: string;
  startTimeout: number;
  requiredTimeout: number;
  requiredChecks: string[];
};

type CheckRun = {
  id: number;
  name: string;
  head_sha: string;
  app: { slug: string } | null;
  status: string;
  conclusion: string | null;
};

export function readOptions(env: NodeJS.ProcessEnv): MergeOptions {
  const checks: unknown = JSON.parse(env.REQUIRED_CHECKS_JSON ?? "[]");
  if (!Array.isArray(checks) || checks.some((name) => typeof name !== "string" || !name.trim())) {
    throw new Error("required-checks must be a JSON array of nonempty check names.");
  }
  const start = env.START_TIMEOUT ?? "300";
  const required = env.REQUIRED_CHECKS_TIMEOUT ?? "1800";
  if (!/^\d{1,5}$/.test(start) || !/^\d{1,5}$/.test(required)) {
    throw new Error("Check timeouts must be integers between 0 and 99999 seconds.");
  }
  const mergeMethod = env.MERGE_METHOD ?? "merge";
  if (!["merge", "squash", "rebase"].includes(mergeMethod)) {
    throw new Error("merge-method must be merge, squash or rebase.");
  }
  const pullRequest = env.PULL_REQUEST ?? "";
  if (!/^[1-9]\d*$/.test(pullRequest)) {
    throw new Error("pull-request-number must be a positive integer.");
  }
  return {
    repo: env.GH_REPO ?? "",
    pullRequest,
    mergeMethod,
    checksToken: env.CHECKS_TOKEN ?? "",
    mergeToken: env.MERGE_TOKEN ?? "",
    startTimeout: Number(start),
    requiredTimeout: Number(required),
    requiredChecks: checks,
  };
}

function namedResults(runs: CheckRun[], names: string[], head: string) {
  const latest = new Map<string, CheckRun>();
  for (const run of runs) {
    if (run.head_sha !== head || run.app?.slug !== "github-actions") continue;
    const previous = latest.get(run.name);
    if (!previous || previous.id < run.id) latest.set(run.name, run);
  }
  return names.map((name) => {
    const run = latest.get(name);
    if (!run) return { name, result: "missing" };
    return { name, result: run.status === "completed" ? (run.conclusion ?? "unknown") : "pending" };
  });
}

export async function mergeRelease(options: MergeOptions, gh: Gh, clock: Clock): Promise<void> {
  const { repo, pullRequest, mergeMethod, requiredChecks } = options;
  const read = (args: string[]) => gh(args, options.checksToken);
  const merge = (args: string[]) => gh(args, options.mergeToken);
  const readHead = async () => (await read(["pr", "view", pullRequest, "--json", "headRefOid", "--jq", ".headRefOid"])).trim();
  const watch = () => read(["pr", "checks", pullRequest, "--watch", "--fail-fast", "--interval", "30"]);
  const head = await readHead();
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error("GitHub returned an invalid release pull request head.");

  if (!requiredChecks.length) {
    const deadline = clock.now() + options.startTimeout * 1000;
    while (!(await read(["pr", "checks", pullRequest, "--json", "name", "--jq", ".[].name"]).catch(() => "")).trim()) {
      if (clock.now() >= deadline) throw new Error(`No check started for pull request ${pullRequest}.`);
      await clock.sleep(POLL_MS);
    }
    await watch();
    await merge(["pr", "merge", pullRequest, `--${mergeMethod}`, "--admin", "--match-head-commit", head]);
    return;
  }

  const deadline = clock.now() + options.requiredTimeout * 1000;
  async function waitForRequiredChecks(): Promise<void> {
    while (true) {
      if (await readHead() !== head) throw new Error(`Release pull request ${pullRequest} head changed from ${head}.`);
      const pages = JSON.parse(await read([
        "api", "--paginate", "--slurp", `repos/${repo}/commits/${head}/check-runs?filter=all&per_page=100`,
      ])) as { check_runs: CheckRun[] }[];
      const checks = namedResults(pages.flatMap((page) => page.check_runs), requiredChecks, head);
      const failed = checks.filter(({ result }) => !["success", "missing", "pending"].includes(result));
      if (failed.length) throw new Error(`Required release checks failed on ${head}. ${JSON.stringify(failed)}`);
      if (checks.every(({ result }) => result === "success")) return;
      if (clock.now() >= deadline) {
        throw new Error(`Timed out waiting for required release checks on ${head}. ${JSON.stringify(checks)}`);
      }
      await clock.sleep(POLL_MS);
    }
  }

  await waitForRequiredChecks();
  await watch();
  await waitForRequiredChecks();
  const response = JSON.parse(await merge([
    "api", "--method", "PUT", `repos/${repo}/pulls/${pullRequest}/merge`,
    "-f", `sha=${head}`, "-f", `merge_method=${mergeMethod}`,
  ])) as { merged: boolean; message?: string };
  if (response.merged !== true) throw new Error(response.message ?? "GitHub did not merge the release pull request");
}

export function runMerge(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const gh: Gh = async (args, token) => {
    const result = await execute("gh", args, {
      env: { ...env, GH_TOKEN: token },
      maxBuffer: 16 * 1024 * 1024,
    });
    return result.stdout;
  };
  return mergeRelease(readOptions(env), gh, { now: () => performance.now(), sleep: setTimeout });
}
