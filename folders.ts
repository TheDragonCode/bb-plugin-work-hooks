import {
  experimental_getHostPathComparisonKey as pathKey,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";

type Environment = Awaited<ReturnType<BbPluginApi["sdk"]["environments"]["get"]>>;

export async function folderPaths(
  bb: BbPluginApi,
  projectId: string,
  hostId: string,
  signal: AbortSignal,
  environment?: Environment,
): Promise<string[]> {
  const { sources } = await bb.sdk.projects.get({ projectId, signal });
  const source = sources.find((s) => s.hostId === hostId);
  if (!source) return [];

  const folders = await bb.sdk.projects.sources.experimental_folders.list({
    projectId, sourceId: source.id, signal,
  });
  const replacements = new Map<string, string>();
  for (const { path, replaces } of environment?.additionalPaths ?? []) {
    const key = replaces && pathKey(replaces);
    if (key) replacements.set(key, path);
  }

  // BB represents the main worktree as environment.path. Only additional
  // folders explicitly replaced by BB should stop using their original path.
  const paths = new Map<string, string>();
  for (const original of [source.path, ...folders.map((f) => f.path)]) {
    const key = pathKey(original);
    if (!key) throw new Error("Invalid project folder");
    const path = original === source.path && environment?.isWorktree
      ? environment.path
      : replacements.get(key) ?? original;
    const target = path && pathKey(path);
    if (!target || !path) throw new Error("Invalid worktree path");
    paths.set(target, path);
  }
  return [...paths.values()];
}
