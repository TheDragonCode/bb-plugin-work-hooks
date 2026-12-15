## What you can automate

Run PowerShell commands when a new BB thread starts. Configure each project separately, for example to fetch Git refs before setup and install dependencies once the worktree is ready.

## When commands run

- **Work Starting** runs in the project's original folders on the selected machine. BB normally holds the first message in the queue until these commands finish.
- **Work Started** runs once the thread environment is ready. It uses worktrees where BB assigned them and the original paths for the other folders. This hook can run alongside the agent's first response.

Open **Settings → Work Hooks**, choose a project, and save one or both command blocks. Leave a field blank to skip that stage. BB stores the commands per project. To check a run, open the plugin log or run `bb plugin logs work-hooks` for the stage, folder, and exit code.

## Requirements

Use BB 0.52.0 or later and a project with folders on the machine that runs the thread. That machine needs PowerShell (`pwsh`). On Windows, the plugin falls back to Windows PowerShell. Commands run under the machine's BB user account.
