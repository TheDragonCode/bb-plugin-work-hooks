# Work Hooks

Work Hooks runs project-specific PowerShell commands when a new thread starts in BB. Use **Work Starting** to prepare the original project folders and **Work Started** to set up the folders BB assigns to the thread.

## Requirements

- BB 0.52.0 or later.
- A standard BB project with folders on the machine selected for the thread.
- PowerShell on that machine. On Windows, Work Hooks looks for `pwsh` on `PATH` and falls back to Windows PowerShell. On other systems, `pwsh` must be on `PATH`.

## Configure a project

1. Open **Settings → Work Hooks** or open Work Hooks from the installed plugins list. The settings section is labeled **PowerShell при запуске треда**.
2. Select your project in the **Проект** (Project) dropdown.
3. Enter a PowerShell command or a multiline script in **Work Starting**, **Work Started**, or both. Leave a field blank to skip that stage. Each field accepts up to 16,384 characters.
4. Click **Сохранить** (Save) and start a new thread in that project.

Commands are saved in BB for the selected project and run under the BB user's account on the selected machine. Use scripts you trust and keep passwords and tokens out of the command fields.

## When and where hooks run

| Hook | When it runs | Working directory |
| --- | --- | --- |
| **Work Starting** | Before BB prepares or attaches the thread environment | Each original project folder on the selected machine, including the primary folder |
| **Work Started** | Once the thread environment is ready | The worktree for each folder BB assigned one to, or the original folder otherwise |

For example, if BB assigns a worktree to the primary repository and uses the original path for a shared folder, **Work Starting** runs in both original folders. **Work Started** runs in the primary worktree and the original shared folder. If BB uses the original folders for the entire thread, both hooks use those paths.

Each enabled hook runs once per folder at thread startup. Follow-up messages skip both hooks. Personal workspace threads and threads without a selected machine also skip both hooks.

- **Work Starting** normally keeps the first message queued until the hook finishes. BB's **Send now** action can bypass the wait.
- **Work Started** can run alongside the agent's first response. It runs only if BB reaches a ready environment.
- Each folder gets a separate, non-interactive PowerShell process with profiles disabled. The field runs as one script block with `$ErrorActionPreference = 'Stop'`.
- Work Hooks runs up to four folder processes at a time per stage and thread, with a 15-minute timeout per invocation. A folder failure is logged and execution continues for the other folders.
- Each stage reads the current saved commands when it starts. A plugin reload can resume waiting for the environment. Interrupted commands are skipped on recovery.

## Try it

Paste the script below into both fields and change `$stage` to `'Work Started'` in the second field. Start a new thread. Each invocation writes its timestamp and working directory to a separate `bb-work-hooks-*.log` file in the selected machine's temporary directory.

```powershell
$stage = 'Work Starting'
$name = "bb-work-hooks-$([guid]::NewGuid()).log"
$logPath = Join-Path ([System.IO.Path]::GetTempPath()) $name
Set-Content -LiteralPath $logPath -Value "$stage | $(Get-Date -Format o) | $($PWD.Path)"
```

For troubleshooting, open the plugin log in BB or run the following command.

```shell
bb plugin logs work-hooks
```

Log entries identify the thread, stage, and folder, with an exit code when PowerShell returns one. Work Hooks discards PowerShell output and keeps the script text out of its logs.

## Install from source

With BB, Node.js, and npm installed, run these commands from the plugin directory.

```shell
npm ci --include=dev --ignore-scripts
npm run build
bb plugin install .
```

To verify a source checkout, run the following commands.

```shell
bb plugin types --check
npm run typecheck
npm test
```

The test suite uses the BB SDK test harness and runs PowerShell in temporary folders. It uses simulated threads and project settings.
