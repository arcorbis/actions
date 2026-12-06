type ReleaseComponent = { tag_name: string; sha: string };
type Outputs = { setOutput(name: string, value: string): void };

export function releasedComponents(outputs: Record<string, unknown>): Record<string, ReleaseComponent> {
  const paths = releasedPaths(outputs.paths_released);
  return Object.fromEntries(paths.map((path) => {
    const prefix = path === "." ? "" : `${path}--`;
    const tag = outputs[`${prefix}tag_name`];
    const sha = outputs[`${prefix}sha`];
    if (typeof tag !== "string" || !tag || typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha)) {
      throw new Error(`Missing or invalid release metadata for ${JSON.stringify(path)}`);
    }
    return [path, { tag_name: tag, sha }];
  }));
}

function releasedPaths(value: unknown): string[] {
  let paths: unknown;
  if (typeof value === "string") {
    try {
      paths = JSON.parse(value);
    } catch {
      throw new Error("Invalid Release Please paths_released output");
    }
  }
  if (!Array.isArray(paths) || paths.some((path) => typeof path !== "string" || path.length === 0)) {
    throw new Error("Invalid Release Please paths_released output");
  }
  return paths;
}

export function runRelease(core: Outputs, env: NodeJS.ProcessEnv = process.env): void {
  const outputs = JSON.parse(env.RELEASE_OUTPUTS ?? "{}") as Record<string, unknown>;
  const components = releasedComponents(outputs);
  const pull = JSON.parse(env.PULL_REQUEST || "null") as { number?: number | string } | null;
  core.setOutput("components", JSON.stringify(components));
  core.setOutput("number", String(pull?.number ?? ""));
}
