import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract } from "./contract";

// Windows looks in the child's cwd before PATH. Never run a pwsh.exe
// supplied by a checkout just because it is the working directory.
function powerShell(): string {
  if (process.platform !== "win32") return "pwsh";
  const dirs = (process.env.PATH ?? "").split(delimiter)
    .map((dir) => dir.replace(/^"|"$/g, ""))
    .filter(isAbsolute);
  for (const dir of dirs) {
    const exe = join(dir, "pwsh.exe");
    if (existsSync(exe)) return exe;
  }
  return join(process.env.SystemRoot ?? "C:\\Windows", "System32",
    "WindowsPowerShell", "v1.0", "powershell.exe");
}

// Read one complete script, including blocks, quotes and Unicode, without
// exposing the user's commands in process arguments or writing a .ps1 file.
const bootstrap = [
  "$ErrorActionPreference = 'Stop'",
  "$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())",
  "& ([ScriptBlock]::Create([Text.Encoding]::Unicode.GetString($bytes)))",
  "if (!$?) { exit 1 }",
  "if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }",
].join("\n");

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    async run({ cwd, script }, context) {
      if (!isAbsolute(cwd)) throw new Error("Expected an absolute project path");
      const signal = AbortSignal.any([context.signal, context.lifecycle.signal]);
      signal.throwIfAborted();
      return new Promise<{ exitCode: number }>((resolve, reject) => {
        const child = spawn(powerShell(), [
          "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", bootstrap,
        ], {
          cwd, signal, windowsHide: true, stdio: ["pipe", "ignore", "ignore"],
        });
        child.once("error", reject);
        child.once("close", (code) => resolve({ exitCode: code ?? -1 }));
        child.stdin.once("error", reject);
        child.stdin.end(Buffer.from(script, "utf16le").toString("base64"));
      });
    },
  },
});
