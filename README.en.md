# Git Log Desk

**Git history, the JetBrains way — inside VS Code.**

Moved from a JetBrains IDE to VS Code and still miss its Git tool window? Git Log Desk brings the branch tree, commit graph, composable filters, native diffs, blame, stash, and push preview into VS Code's Source Control sidebar. Local-first, free and open source.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.95-007ACC)
![Release](https://img.shields.io/github/v/release/tangpei666/git-log-desk)
![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)

[⬇ Download latest](../../releases/latest) · [Why](#why-git-log-desk) · [Features](#features) · [Development](#development) · [中文](README.md)

## Why Git Log Desk

VS Code's Git integration is capable, but history browsing, branch exploration, filters, blame, and stashes are spread across different views. Git Log Desk combines them into one JetBrains-style sidebar:

- **Everything in one place**: workspace changes, commit message, branch tree, commit graph, and stashes.
- **JetBrains-style graph**: branch lanes, HEAD marker, outgoing commits in amber, with parent/child links preserved while filtering.
- **Composable filters**: author, branch, date, path, commit message, and hash can be combined.
- **Native diffs**: open commits and files in VS Code's diff editor without leaving the workbench.
- **Line-level blame**: right-click a line number to see who last changed it and when.
- **Local-first**: no sign-in, no third-party service, just your local Git. Remote branches are refreshed by periodic fetch; pushes still require your confirmation.

## Who it's for

- Developers who moved from IntelliJ IDEA, WebStorm, or PyCharm to VS Code and miss the JetBrains Git tool window
- Anyone who finds VS Code's Git history view limiting but doesn't want a pile of extensions
- People who want an open-and-use local Git workbench, not another heavyweight Git client

## Install

### GitHub Releases (recommended)

1. Open the [latest release](../../releases/latest) and download `git-log-desk-<version>.vsix`.
2. Install it from a terminal:

   ```bash
   code --install-extension git-log-desk-<version>.vsix
   ```

   You can also use **Extensions: Install from VSIX...** in the Extensions view.

Requires VS Code 1.95+ and Git. The extension uses the path from the built-in Git extension when available, and falls back to `git` on `PATH`.

### From source

```bash
git clone https://github.com/tangpei666/git-log-desk.git
cd git-log-desk
code .
```

Press `F5` to launch the Extension Development Host.

## Features

Open **Git Log Desk Workbench** in the Source Control sidebar. From top to bottom it shows workspace changes, the commit message box and branch entries. Click **Open History** (or run **Git Log Desk: Open Commit History** from the Command Palette) to open the full commit graph.

- The current branch is highlighted in the branch tree, and ↑/↓ next to branch names shows the number of commits to push or pull. Git fetch runs when the workbench opens, when the window regains focus, every 3 minutes and on **Refresh**. Double-clicking a branch in the sidebar opens the workbench, switches to that repository and selects the branch. Click a branch in the history view to filter; right-click or use the `...` menu to check out, create a branch or worktree, compare, merge, rebase, fast-forward to upstream, push, rename or delete a local branch. The branch name at the top also opens the current branch menu.
- The workspace view groups unstaged, staged and conflicted files, with untracked files in a separate section at the bottom. Added files are green, modified blue, deleted gray and untracked red. Check files to include them in the next commit. Select all, deselect all and Shift-click ranges are supported. Tree mode groups files by directory and allows selecting whole folders; click again to return to the flat list.
- Ctrl-click, Shift-click and Ctrl+A select files in the workspace list. Press Delete (or click **Delete...**) to move selected files to the trash after confirmation. Double-click a file or press Enter to open its diff. Right-click a file to open it, view its diff, reveal its location, show it in the system file manager, copy relative/full paths, stage/unstage it, roll back that file, or delete it to the trash.
- **Outgoing** at the top of the workbench opens a preview of the current branch or of another local branch via **Push...**. Review the remote target and outgoing commits, choose all changes or individual commits, and browse files by directory or path. Click a file to open its diff. The preview uses already-fetched remote data.
- **Commit and Push...** creates the local commit first and then opens the same preview. Closing the preview keeps the local commit; the actual push must be confirmed separately.
- Deleted files are listed separately above other changes, split into unstaged and staged sections and collapsible. Click a file to see its content before deletion.
- **Stash Selected** saves checked changes to Git stash. Expand **Stashes** and click an entry to see its files and diff. **Pop** restores the stash and its previous selection; if the staged state cannot be restored, it automatically falls back to restoring file changes only. Git keeps the stash if popping conflicts.
- Each stash entry can be deleted individually.
- The workspace refreshes automatically after saves, additions, deletions and renames, and can be refreshed manually.
- Drag the divider below the changed-files list to resize the branches and tags section; it also supports arrow keys.
- **Rollback** opens a directory tree where files or whole directories can be selected. Local copies of newly added files are kept by default. Rollback asks for confirmation; resolve conflicts before using it.
- History filters combine author, branch, date range, file path, commit message and hash. Authors accept names or e-mail addresses and suggestions. Dates use commit time in the local timezone; paths are relative to the repository root.
- The graph colors branch lanes, marks HEAD with a hollow circle and outgoing commits in amber. Filtering still connects visible parent/child commits; short dashed lines indicate parents outside the current list.
- The commit list supports Ctrl/Cmd-click multi-select, Shift-click ranges, Ctrl+A and Escape. Right-click or click **Operate Selected** to copy hashes, cherry-pick or revert multiple commits in order; merge commits must be handled one at a time.
- Click a commit to see its changed files. Clicking a file opens a diff in the same editor area, with a button to return to Git Log Desk. Merge commits are compared against their first parent.
- Right-click a line number and choose **Toggle Git Blame** to show the last author and date for each line. Hover for the commit message and historical path; click the hash to open that revision's diff. Uncommitted lines are labeled **Uncommitted**.
- Right-click a commit to compare with the workspace, copy its hash, create a branch or tag, cherry-pick, revert, check out, rebase or reset.
- Uses your local Git installation. History, filtering and diffs stay local; fetch and push use your existing remotes.

## Development

Plain CommonJS JavaScript, no build step and no runtime npm dependencies. See [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
git clone https://github.com/tangpei666/git-log-desk.git
cd git-log-desk
code .
```

Press `F5` to start the Extension Development Host, then open any Git repository in that window. Press `Ctrl+R` to reload the extension after edits.

Package a VSIX:

```bash
npm run package
```

Then install it with:

```bash
code --install-extension git-log-desk-<version>.vsix
```

### Project layout

| Path | Purpose |
| --- | --- |
| `extension.js` | Activation, commands, webview and message handling |
| `git.js` | Git command execution, refs and file-change parsing |
| `workspace.js` | Workspace changes, commits, diffs and rollback |
| `branches.js` | Branch tree and branch operations |
| `actions.js` | Commit, checkout, merge, rebase, cherry-pick, reset |
| `stash.js` | Stash listing, pop and delete |
| `blame.js` | Line-number blame annotations |
| `push-data.js` / `push-preview.js` | Outgoing data and preview UI |
| `media/` | Webview front end: `desk.js`, `desk.css`, `commit-graph.js`, `file-status.js` |

## Releasing

1. Update `version` in `package.json` and `CHANGELOG.md`.
2. Commit and push a tag:

   ```bash
   git tag v0.7.6
   git push origin main --tags
   ```

3. GitHub Actions builds the VSIX and creates a release with the file attached. See [.github/workflows/release.yml](.github/workflows/release.yml).

## Support

If Git Log Desk brings back the JetBrains Git workflow you missed, a star or a share with a teammate goes a long way. Issues and feature ideas are welcome.

## License

[MIT](LICENSE). Free to use, modify, distribute and use commercially; keep the copyright notice.
