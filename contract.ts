import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

// Even with JSON escaping, two fields fit in one 256 KiB BB KV entry.
export const script = z.string().max(16_384).refine((text) => !text.includes("\0"));
export const settings = z.strictObject({
  workStarting: script,
  workStarted: script,
});
export type Settings = z.infer<typeof settings>;

const projectId = z.string().min(1).max(128);
export const rpcContract = defineRpcContract({
  projects: {
    input: z.null(),
    output: z.array(z.object({ id: projectId, name: z.string() })),
  },
  load: {
    input: z.strictObject({ projectId }),
    output: settings,
  },
  save: {
    input: z.strictObject({ projectId, settings }),
    output: settings,
  },
});

export const hostContract = defineRpcContract({
  run: {
    input: z.strictObject({ cwd: z.string().min(1), script }),
    output: z.strictObject({ exitCode: z.number().int() }),
  },
});
