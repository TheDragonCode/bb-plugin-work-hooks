import { useEffect, useId, useState } from "react";
import { definePluginApp, useBbContext, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "./components/ui/button";
import type { rpcContract, Settings } from "./contract";

type Project = { id: string; name: string };
const fields = [
  ["workStarting", "Work Starting",
    "До создания worktree, в каждой исходной папке проекта."],
  ["workStarted", "Work Started",
    "После подготовки окружения, в созданных worktree и остальных исходных папках."],
] as const;

const control = "w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60";

function SettingsSection() {
  const rpc = useRpc<typeof rpcContract>();
  const { projectId: currentProject } = useBbContext();
  const [initialProject] = useState(currentProject);
  const id = useId();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectId, setProjectId] = useState("");
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let live = true;
    rpc.call("projects").then((items) => {
      if (!live) return;
      setProjects(items);
      setProjectId((selected) => items.find((p) => p.id === (selected || initialProject))?.id ?? items[0]?.id ?? "");
    }, () => {
      if (live) setError("Не удалось загрузить список проектов.");
    });
    return () => { live = false; };
  }, [rpc, initialProject, retry]);

  useEffect(() => {
    if (!projectId) return;
    let live = true;
    setError("");
    setNotice("");
    setSaved(null);
    setDraft(null);
    rpc.call("load", { projectId }).then((value) => {
      if (!live) return;
      setSaved(value);
      setDraft(value);
    }, () => {
      if (live) setError("Не удалось загрузить команды проекта.");
    });
    return () => { live = false; };
  }, [rpc, projectId, retry]);

  const dirty = saved !== null && draft !== null &&
    fields.some(([key]) => saved[key] !== draft[key]);

  async function save() {
    if (!draft || !dirty || saving) return;
    setSaving(true);
    setError("");
    try {
      const value = await rpc.call("save", { projectId, settings: draft });
      setSaved(value);
      setDraft(value);
      setNotice("Сохранено в BB");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось сохранить команды.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-4 text-sm">
      {projects?.length === 0 && (
        <p className="text-muted-foreground">Добавьте в BB проект с папками, чтобы настроить команды.</p>
      )}
      {!!projects?.length && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="font-medium">Проект</label>
          <select id={id} value={projectId} disabled={dirty || saving}
            className={control} onChange={(e) => setProjectId(e.target.value)}>
            {projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
          {dirty && <p className="text-xs text-muted-foreground">Сохраните или отмените изменения перед сменой проекта.</p>}
        </div>
      )}
      {!error && !draft && projects?.length !== 0 && <p role="status">Загрузка…</p>}
      {draft && (
        <>
          {fields.map(([key, title, description]) => (
            <div className="flex flex-col gap-1.5" key={key}>
              <label htmlFor={id + key} className="font-medium">{title}</label>
              <p id={id + key + "-hint"} className="text-xs text-muted-foreground">{description}</p>
              <textarea
                id={id + key}
                aria-describedby={id + key + "-hint"}
                className={control + " min-h-24 resize-y font-mono leading-5"}
                rows={5}
                spellCheck={false}
                autoCapitalize="off"
                maxLength={16384}
                placeholder="Команды PowerShell"
                value={draft[key]}
                disabled={saving}
                onChange={(e) => {
                  setError("");
                  setNotice("");
                  setDraft({ ...draft, [key]: e.target.value });
                }}
              />
            </div>
          ))}
          <p className="text-xs leading-5 text-muted-foreground">
            Команды выполняются автоматически при запуске нового треда с правами пользователя машины.
            Пустое поле отключает этап. Не указывайте пароли и токены.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? "Сохранение…" : "Сохранить"}
            </Button>
            {dirty && <Button type="button" variant="ghost" disabled={saving}
              onClick={() => { setDraft(saved); setError(""); }}>Отменить</Button>}
            <span role="status" className="text-xs text-muted-foreground">{notice}</span>
          </div>
        </>
      )}
      {error && <div role="alert" className="text-destructive">
        {error}
        {!draft && <Button variant="link" type="button"
          onClick={() => { setError(""); setRetry(retry + 1); }}>Повторить</Button>}
      </div>}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "project-commands",
    title: "PowerShell при запуске треда",
    description: "Команды хранятся в BB отдельно для каждого проекта. Сохранение не меняет файлы проекта.",
    component: SettingsSection,
  });
});
