import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { rpcContract } from "../contract";

test("settings select the current project, edit, save and reset both multiline fields", async (t) => {
  const dom = new JSDOM("<!doctype html><body></body>", { url: "http://localhost/" });
  Object.assign(globalThis, {
    window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node, MutationObserver: dom.window.MutationObserver,
  });
  t.after(() => dom.window.close());
  const { fireEvent, waitFor } = await import("@testing-library/react");
  const { loadPluginApp, renderSlot } = await import("@get-bb/plugin-sdk/testing/app");
  const app = await loadPluginApp(() => import("../app"));
  const blank = { workStarting: "", workStarted: "" };
  const commands = { workStarting: "line 1\nline 2", workStarted: "строка 1\nстрока 2" };
  const saved = new Map<string, typeof blank>();
  const slot = renderSlot<{}, typeof rpcContract>(app.settingsSections[0], {}, {
    context: { projectId: "b" },
    experimental_rpcContract: rpcContract,
    rpc: {
      projects: () => [{ id: "a", name: "Foo" }, { id: "b", name: "Bar" }],
      load: ({ projectId }) => saved.get(projectId) ?? blank,
      save: ({ projectId, settings }) => {
        saved.set(projectId, settings);
        return settings;
      },
    },
  });
  t.after(() => slot.lifecycle.unmount());
  const project = await slot.findByLabelText("Проект");
  assert.ok(project instanceof dom.window.HTMLSelectElement);
  assert.equal(project.value, "b");
  const field = (label: string) => {
    const textarea = slot.getByLabelText(label);
    assert.ok(textarea instanceof dom.window.HTMLTextAreaElement);
    return textarea;
  };
  await slot.findByLabelText("Work Starting");
  const before = field("Work Starting");
  const after = field("Work Started");
  fireEvent.change(before, { target: { value: commands.workStarting } });
  fireEvent.change(after, { target: { value: commands.workStarted } });
  assert.ok(project.disabled);
  fireEvent.click(slot.getByText("Сохранить"));
  await slot.findByText("Сохранено в BB");
  assert.deepEqual(saved.get("b"), commands);
  fireEvent.change(project, { target: { value: "a" } });
  await waitFor(() => assert.equal(field("Work Started").value, ""));
  fireEvent.change(project, { target: { value: "b" } });
  await waitFor(() => assert.equal(field("Work Starting").value, commands.workStarting));
  fireEvent.change(slot.getByLabelText("Work Started"), { target: { value: "discard" } });
  fireEvent.click(slot.getByText("Отменить"));
  assert.equal(field("Work Started").value, commands.workStarted);
});
