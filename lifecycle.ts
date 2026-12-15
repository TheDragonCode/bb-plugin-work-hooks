import type { BbPluginApi, MessageDispatchHookContext, PluginThreadEventPayloads } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { hostContract, type Settings } from "./contract";
import { folderPaths } from "./folders";

type Thread = MessageDispatchHookContext["thread"];
type Entry = PluginThreadEventPayloads["message.queued"]["entry"];
type Environment = NonNullable<MessageDispatchHookContext["environment"]>;
const launchSchema = z.strictObject({
  projectId: z.string(),
  hostId: z.string(),
  phase: z.enum(["queued", "starting", "prepared"]),
});
type Launch = z.infer<typeof launchSchema>;
const prefix = "launch:";

export async function registerHooks(bb: BbPluginApi, load: (id: string) => Promise<Settings>) {
  const host = bb.hosts.experimental_client({ contract: hostContract });
  const { kv } = bb.storage;
  const launches = new Map<string, Launch>();
  const jobs = new Map<string, AbortController>();
  bb.onDispose(() => {
    for (const controller of jobs.values()) controller.abort();
  });

  async function execute(id: string, launch: Launch, signal: AbortSignal, env?: Environment) {
    const { projectId, hostId } = launch;
    const label = env ? "Work Started" : "Work Starting";
    const tag = `[${id}] ${label}`;
    try {
      const commands = await load(projectId);
      const script = env ? commands.workStarted : commands.workStarting;
      if (!script.trim()) return;
      const paths = await folderPaths(bb, projectId, hostId, signal, env);
      if (paths.length === 0) bb.log.warn(`${tag}: нет папок проекта на машине ${hostId}`);
      // Limit simultaneous PowerShell processes even on large projects.
      for (let i = 0; i < paths.length && !signal.aborted; i += 4) {
        await Promise.all(paths.slice(i, i + 4).map(async (cwd) => {
          try {
            const { exitCode } = await host.call("run", { cwd, script }, {
              hostId, signal, timeoutMs: 15 * 60_000,
            });
            const line = `${tag} · ${cwd} · код ${exitCode}`;
            if (exitCode === 0) bb.log.info(line);
            else bb.log.error(line);
          } catch {
            if (!signal.aborted) bb.log.error(`${tag} · ${cwd} · ошибка запуска PowerShell или тайм-аут`);
          }
        }));
      }
    } catch {
      if (!signal.aborted) bb.log.error(`${tag} · не удалось получить команды или папки проекта`);
    }
  }

  async function remember(id: string, launch: Launch) {
    await kv.set(prefix + id, launch);
    launches.set(id, launch);
  }

  async function forget(id: string) {
    jobs.get(id)?.abort();
    if (launches.delete(id)) await kv.delete(prefix + id);
  }

  function ours(entry: Entry) {
    return entry.waitingOn?.kind === "plugin" && entry.waitingOn.pluginId === bb.pluginId;
  }

  // Wait for BB to commit the queue entry. Another plugin may have rejected
  // the dispatch, or the user may have scheduled delivery for a future date.
  async function prepare(entry: Entry) {
    const id = entry.threadId;
    const launch = launches.get(id);
    if (!ours(entry) || (entry.sendAt ?? 0) > Date.now() ||
        launch?.phase !== "queued" || jobs.has(id)) return;
    const job = new AbortController();
    jobs.set(id, job);
    try {
      await remember(id, { ...launch, phase: "starting" });
      await execute(id, launch, job.signal);
      if (!job.signal.aborted) await remember(id, { ...launch, phase: "prepared" });
    } finally {
      jobs.delete(id);
    }
    if (!job.signal.aborted) await bb.experimental_hooks.recheck("message.dispatch");
  }

  bb.experimental_hooks.on("message.dispatch", async (ctx) => {
    const { thread, project, host } = ctx;
    if (thread.status !== "pending" || ctx.attempt !== "start-turn" ||
        project.kind !== "standard" || !host) return { action: "proceed" };

    const id = thread.id;
    let launch = launches.get(id);
    if (!launch) {
      const { workStarting, workStarted } = await load(project.id);
      if (!workStarting.trim() && !workStarted.trim()) return { action: "proceed" };
      launch = {
        projectId: project.id, hostId: host.id,
        phase: workStarting.trim() ? "queued" : "prepared",
      };
      await remember(id, launch);
    }
    if (launch.phase === "prepared") return { action: "proceed" };

    // A due row can be rechecked without a new message.queued notification.
    const queued = ctx.queuedMessages.find(ours);
    if (queued) void prepare(queued).catch(() => bb.log.error(`[${id}] Ошибка подготовки треда`));
    return { action: "wait", reason: "Work Starting · PowerShell", recheckAt: Date.now() + 5000 };
  });
  bb.events.on("message.queued", ({ entry }) => prepare(entry));
  bb.events.on("message.cancelled", async ({ entry }) => {
    if (ours(entry)) await forget(entry.threadId);
  });

  async function onWorkspace({ thread }: { thread: Thread }) {
    const { id, environmentId } = thread;
    const launch = launches.get(id);
    if (!launch || thread.status === "pending" || !environmentId ||
        launch.phase !== "prepared" || jobs.has(id)) return;

    const job = new AbortController();
    jobs.set(id, job);
    try {
      const env = await bb.sdk.environments.get({ environmentId, signal: job.signal });
      if (env.status !== "ready" || !env.path || job.signal.aborted) return;
      // Claim before calling the host. An active event, an event batch, and
      // subsequent turns must never run the same post-start script twice.
      launches.delete(id);
      await kv.delete(prefix + id);
      if (env.projectId !== launch.projectId || env.hostId !== launch.hostId) {
        bb.log.warn(`[${id}] Окружение сменило проект или машину, Work Started пропущен`);
        return;
      }
      await execute(id, launch, job.signal, env);
    } finally {
      jobs.delete(id);
    }
  }

  bb.events.on("experimental_thread.events", onWorkspace);
  bb.events.on("thread.active", onWorkspace);
  bb.events.on("thread.idle", onWorkspace);
  bb.events.on("thread.failed", onWorkspace);
  bb.events.on("thread.archived", ({ thread }) => forget(thread.id));
  bb.events.on("thread.deleted", ({ thread }) => forget(thread.id));

  // Events are not replayed on reload. Recover only starts we actually saw.
  for (const key of await kv.list(prefix)) {
    const saved = launchSchema.safeParse(await kv.get(key));
    if (!saved.success) continue;
    const id = key.slice(prefix.length);
    if (saved.data.phase === "starting") {
      bb.log.warn(`[${id}] Work Starting был прерван. Повторный запуск пропущен.`);
      await remember(id, { ...saved.data, phase: "prepared" });
    } else {
      launches.set(id, saved.data);
    }
  }
  const recovered = [...launches.keys()];
  if (recovered.length) {
    bb.background.service("recover", {
      async start(signal) {
        for (const threadId of recovered) {
          if (signal.aborted) return;
          try {
            const thread = await bb.sdk.threads.get({ threadId, signal });
            if (thread.archivedAt || thread.deletedAt) await forget(threadId);
            else await onWorkspace({ thread });
          } catch (error) {
            if (error instanceof Error && "status" in error && error.status === 404) {
              await forget(threadId);
            }
          }
        }
      },
    });
  }
}
