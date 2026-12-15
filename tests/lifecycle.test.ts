import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  createFakePluginHost, experimental_scanPublicSdkOnly, makeMessageDispatchHookContext, makeQueueEntry,
  type ExperimentalFakeHostRpcCall,
} from "@get-bb/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import plugin from "../server";
import hostEntry from "../host";
import { hostContract } from "../contract";

const pluginId = "work-hooks";
const hostId = "host-1";
const start = makeMessageDispatchHookContext({ host: { id: hostId }, environment: null });
const projectId = start.project.id;
const entry = makeQueueEntry({
  threadId: start.thread.id, waitingOn: { kind: "plugin", pluginId, reason: "PowerShell" },
});
const active = makeMessageDispatchHookContext({
  host: { id: hostId }, environment: { id: "env-1" }, thread: { status: "active" },
});
const empty = { workStarting: "", workStarted: "" };
const commands = { workStarting: "before", workStarted: "after" };

test("plugin uses only public BB APIs", () => {
  const result = experimental_scanPublicSdkOnly(process.cwd(), {
    allow: [/^(react|@radix-ui\/react-slot|class-variance-authority|clsx|tailwind-merge|jsdom|@testing-library\/react)$/],
  });
  assert.deepEqual(result.violations, []);
  assert.deepEqual(result.privateDependencies, []);
});

async function setup(
  t: TestContext,
  paths = ["C:/projects/foo", "C:/projects/bar", "C:/projects/baz", "C:/projects/baq"],
  run: (call: ExperimentalFakeHostRpcCall) => unknown = () => ({ exitCode: 0 }),
) {
  const source = {
    hostId, path: paths[0], projectId, id: "main", isDefault: true,
    type: "local_path" as const, createdAt: 0, updatedAt: 0,
  };
  const project = {
    ...start.project,
    sources: [{ ...source, id: "elsewhere", hostId: "other", path: "C:/other" }, source],
  };
  const env = { ...active.environment!, path: paths[0] };
  const { bb, harness } = createFakePluginHost({
    pluginId, experimental_callHostRpc: run,
    sdk: {
      projects: {
        get: async ({ projectId }) => ({ ...project, id: projectId }),
        list: async () => [project],
        sources: { experimental_folders: {
          list: async ({ sourceId }) => {
            assert.equal(sourceId, "main");
            return paths.slice(1).map((path, i) => ({
              path, id: String(i), projectSourceId: sourceId, createdAt: 0,
            }));
          },
        } },
      },
      environments: { get: async () => env },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  const { callRpc, emitThreadEvent } = harness.behavior;
  const dispatch = harness.inspection.registrations.hooks["message.dispatch"]!;
  const save = (settings: typeof empty) => callRpc("save", { projectId, settings });
  const queued = () => emitThreadEvent("message.queued", { entry });
  const ready = () => emitThreadEvent("thread.active", { thread: active.thread });
  const calls = () => harness.inspection.experimental_hostRpcCalls.map((call) => call.input);
  return { harness, save, dispatch, queued, ready, env, calls, emitThreadEvent, callRpc };
}

test("BB KV isolates projects, validates input and survives reload without executing commands", async (t) => {
  const { harness, save, callRpc, dispatch, calls } = await setup(t);
  assert.deepEqual(await dispatch(start), { action: "proceed" });
  assert.deepEqual(await callRpc("projects"), [{ id: projectId, name: start.project.name }]);
  assert.deepEqual(await callRpc("load", { projectId }), empty);
  await assert.rejects(callRpc("save", { projectId, settings: { ...commands, cwd: "C:/elsewhere" } }));
  await assert.rejects(callRpc("save", { projectId, settings: commands },
    { experimental_caller: { kind: "plugin", pluginId: "other" } }));
  await save(commands);
  assert.deepEqual(await callRpc("load", { projectId: "other" }), empty);
  assert.deepEqual(calls(), []);
  const next = await harness.lifecycle.reload(plugin);
  t.after(() => next.harness.lifecycle.dispose());
  assert.deepEqual(await next.harness.behavior.callRpc("load", { projectId }), commands);
  await next.harness.behavior.callRpc("save", { projectId, settings: empty });
  assert.deepEqual(await next.harness.behavior.callRpc("load", { projectId }), empty);
});

test("four original folders before provisioning, two worktrees and two original folders after", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bb work hooks "));
  t.after(() => rm(root, { force: true, recursive: true }));
  const paths = ["foo", "bar", "baz", "baq"].map((name) => join(root, name));
  const trees = ["baz tree", "baq дерево"].map((name) => join(root, name));
  for (const path of paths) await mkdir(path);

  const host = experimental_createHostEntryHarness(hostEntry);
  t.after(() => host.experimental_dispose());
  const { save, dispatch, queued, env, ready, calls, emitThreadEvent, harness } = await setup(t, paths,
    ({ input, hostId: target, signal }) => {
      assert.equal(target, hostId);
      return host.experimental_call("run", hostContract.run.input.parse(input), { signal });
    });
  const script = (phase: string) => [
    "$text = 'Папка ' + $PWD.Path",
    "if ($PWD.Path) {",
    `  [IO.File]::WriteAllText((Join-Path $PWD.Path '${phase}'), $text)`,
    "}",
  ].join("\r\n");
  await save({ workStarting: script("before"), workStarted: script("after") });
  for (const path of paths) assert.deepEqual(await readdir(path), []);
  assert.equal((await dispatch(start)).action, "wait");
  const pending = queued();
  assert.equal((await dispatch(start)).action, "wait");
  await queued();
  assert.deepEqual(await pending, { errors: [] });
  assert.equal(harness.inspection.recheckCount, 1);
  assert.equal((await dispatch(start)).action, "proceed");
  assert.equal((await dispatch(start)).action, "proceed");
  for (const path of paths) {
    assert.equal(await readFile(join(path, "before"), "utf8"), "Папка " + path);
  }

  env.status = "provisioning";
  await ready();
  assert.equal(calls().length, 4);
  for (const path of trees) await mkdir(path);
  env.additionalPaths = trees.map((path, i) => ({ path, replaces: paths[i + 2] }));
  env.status = "ready";
  await Promise.all([
    ready(), ready(), emitThreadEvent("experimental_thread.events", { thread: active.thread, sequence: 12 }),
  ]);
  assert.equal((await dispatch(active)).action, "proceed");
  await ready();
  assert.equal(calls().length, 8);
  for (const path of [...paths.slice(0, 2), ...trees]) {
    assert.equal(await readFile(join(path, "after"), "utf8"), "Папка " + path);
  }
  for (const path of paths.slice(2)) assert.deepEqual(await readdir(path), ["before"]);
});

test("post-only launch maps primary and additional worktrees, normalizes Windows paths", async (t) => {
  const { save, dispatch, ready, calls, env } = await setup(t);
  await save({ ...empty, workStarted: "post" });
  assert.equal((await dispatch(start)).action, "proceed");
  env.path = "C:/trees/foo";
  env.isWorktree = true;
  env.additionalPaths = [
    { path: "C:/trees/bar", replaces: "c:\\PROJECTS\\Bar\\" },
    { path: "C:/extra", replaces: null },
  ];
  await ready();
  assert.deepEqual(calls(), ["C:/trees/foo", "C:/trees/bar", "C:/projects/baz", "C:/projects/baq"]
    .map((cwd) => ({ cwd, script: "post" })));
});

test("no worktree, nonzero exit and disconnected folder still attempt all folders exactly once", async (t) => {
  let n = 0;
  const { save, dispatch, queued, ready, calls, harness } = await setup(t, undefined, () => {
    if (++n === 1) throw new Error("host unavailable");
    return { exitCode: n === 2 ? 42 : 0 };
  });
  await save(commands);
  await dispatch(start);
  await queued();
  assert.equal((await dispatch(start)).action, "proceed");
  await ready();
  assert.equal(calls().length, 8);
  assert.equal(harness.logEntries.filter((e) => e.level === "error").length, 2);
  assert.deepEqual(calls().slice(4), calls().slice(0, 4).map((item) => ({
    ...item as object, script: "after",
  })));
});

test("future, cancelled and unrelated messages don't execute scripts", async (t) => {
  const { save, dispatch, ready, calls, emitThreadEvent } = await setup(t);
  await save(commands);
  await dispatch(start);
  await emitThreadEvent("message.queued", { entry: { ...entry, sendAt: Date.now() + 60_000 } });
  await emitThreadEvent("message.queued", { entry: { ...entry, waitingOn: null } });
  await emitThreadEvent("message.cancelled", { entry });
  await ready();
  assert.deepEqual(calls(), []);
});

test("reload between the phases resumes Work Started without repeating Work Starting", async (t) => {
  const { harness, save, dispatch, queued } = await setup(t);
  await save(commands);
  await dispatch(start);
  await queued();
  const next = await harness.lifecycle.reload(plugin);
  t.after(() => next.harness.lifecycle.dispose());
  const again = next.harness.inspection.registrations.hooks["message.dispatch"]!;
  assert.equal((await again(start)).action, "proceed");
  next.harness.inspection.sdk.stub("threads.get", async () => active.thread);
  await next.harness.behavior.runService("recover").done;
  await next.harness.behavior.emitThreadEvent("thread.active", { thread: active.thread });
  const calls = next.harness.inspection.experimental_hostRpcCalls;
  assert.equal(calls.length, 4);
  for (const { input } of calls) assert.equal(hostContract.run.input.parse(input).script, "after");
});
