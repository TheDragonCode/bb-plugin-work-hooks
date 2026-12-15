import {
  experimental_PluginRpcRefusal as Refusal,
  type BbPluginApi,
  type ExperimentalPluginRpcHandlerContext,
} from "@get-bb/plugin-sdk";
import { rpcContract, settings, type Settings } from "./contract";
import { registerHooks } from "./lifecycle";

export default async function plugin(bb: BbPluginApi) {
  const { kv } = bb.storage;
  const key = (id: string) => `settings:${id}`;

  async function load(projectId: string): Promise<Settings> {
    const saved = await kv.get(key(projectId));
    return saved === undefined
      ? { workStarting: "", workStarted: "" }
      : settings.parse(saved);
  }

  async function requireProject(id: string, context: ExperimentalPluginRpcHandlerContext) {
    if (context.experimental_caller.kind !== "client") {
      throw new Refusal({ code: "forbidden", message: "Доступно только из клиента BB." });
    }
    const project = await bb.sdk.projects.get({
      projectId: id, signal: context.experimental_signal,
    });
    if (project.kind !== "standard" || project.id !== id) {
      throw new Refusal({ code: "invalid", message: "Выберите проект с папками." });
    }
  }

  bb.rpc.register(rpcContract, {
    async projects(_, context) {
      const projects = await bb.sdk.projects.list({
        includePersonal: false, signal: context.experimental_signal,
      });
      return projects.filter((p) => p.kind === "standard").map(({ id, name }) => ({ id, name }));
    },
    async load({ projectId }, context) {
      await requireProject(projectId, context);
      return load(projectId);
    },
    async save({ projectId, settings: value }, context) {
      await requireProject(projectId, context);
      if (!value.workStarting.trim() && !value.workStarted.trim()) {
        await kv.delete(key(projectId));
        return { workStarting: "", workStarted: "" };
      }
      await kv.set(key(projectId), value);
      return value;
    },
  }, { experimental_discoverable: false });

  await registerHooks(bb, load);
}
