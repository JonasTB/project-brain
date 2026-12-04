# Installing and operating Project Brain

This guide backs the three-step Quick Start in the [README](../README.md). Scope: Stable **v0.1.1**, build `0.1.1+2788fe4c8a53`, Trusted Local profile, macOS, Node.js 24.4.1. It documents only what the installer actually does.

## The guided installer

```sh
sh ./install.sh [options]          # from a checkout
sh ./install.sh --ref <40-hex-commit-sha> [options]   # fetch and verify that exact commit first
```

| Option | Effect |
| --- | --- |
| `--yes`, `-y` | Accept every recommended answer; never prompts. Does not change your `PATH` unless `--path` says so. |
| `--no-color` | Plain text. Color is also off when the output is not a terminal or `NO_COLOR` is set. |
| `--vault-root DIR` | Folder that holds one vault per project (default `~/Obsidian/ProjectBrain`). |
| `--clients auto\|both\|claude\|codex\|none` | Which clients `brain init` will configure later (default `auto`: those that are installed). The choice is saved as `clients=` in `onboarding.conf`, and `brain init` configures only those clients. Run the installer again with another value to change it. |
| `--path ask\|append\|prepend\|none` | `PATH` handling for `zsh` (`~/.zshrc`) and `bash` (`~/.bash_profile`). `ask` prompts on a terminal and does nothing otherwise. |
| `--ref SHA`, `--repo URL` | Fetch exactly that commit (full 40-character SHA) and refuse to continue if the fetched `HEAD` differs. |

What it does, in order: checks macOS, Node.js 24.4.1 and the installed clients; verifies every one of the 26 runtime files against the bundled SHA-256 manifest (itself checked against `42bbde269d7736e14274c310c5b05cd55d1f7b6e5420987840e965ee10999a28`); runs the existing static gate; installs with the existing R3 installer into `~/.local/share/project-brain/runtime-0.1.1` (new directory, atomic, read-only afterwards); installs `brain` and `project-brain` under `~/.local/share/project-brain/bin`; optionally edits your shell startup file.

It writes only inside `~/.local/share/project-brain/` and, with your consent, your shell startup file (after a private backup). Any divergence stops the run without installing; an existing runtime directory that is not a clean Stable v0.1.1 is left untouched.

### A `brain` command that is not ours

The installer scans `PATH` and your shell startup files for another `brain` (an executable, an alias or a function). If it finds one it says so and defaults to *append* (your command keeps priority). Ours is always also available as `project-brain`. `prepend` is possible only by explicit choice (a prompt answer, which then asks a second confirmation, or `--path prepend`). If you decline that confirmation, nothing is written to your startup file (same as `none`); choose `append` explicitly in another run if you want it. A file named `brain` in our `bin` folder that is not ours is never overwritten.

### From GitHub, by an immutable reference

The `v0.1.1` tag predates the installer and does not contain it, so the reference is a commit. The recipe: download `install.sh` from that exact commit, compare its SHA-256 with the value below, and only then run it. The script then fetches the same commit and aborts if the fetched `HEAD` is not the one requested. A branch name such as `main` is never used for remote code.

```sh
(
  set -eu
  PB_REF='32c522eb6f743c54b9f63710814d1f9af8ed37dd'
  PB_SHA=f8be986c81e003b2104d538a4cfaeb26195e1a7b4763871f4b56b754e767999c
  [ "${#PB_REF}" -eq 40 ] || { echo "Set PB_REF to the 40-character commit SHA first." >&2; exit 1; }
  cd "$(mktemp -d)"
  curl -fsSLo install.sh "https://raw.githubusercontent.com/JonasTB/project-brain/$PB_REF/install.sh"
  printf '%s  install.sh\n' "$PB_SHA" | shasum -a 256 -c -
  sh ./install.sh --ref "$PB_REF"
)
```

Never publish this guide while the temporary SHA token remains in its command. Follow [Publish the pinned installer](#publish-the-pinned-installer) so the public README and guide are added only after the immutable installer commit exists. Never pipe a download straight into a shell.

## Publish the pinned installer

Use two commits so no published Quick Start contains a placeholder:

1. Commit and push the installer code and its focused tests only. Do not include `README.md` or this guide in the first commit. Record its full SHA and verify the committed installer bytes:

   ```sh
   PB_REF=$(git rev-parse HEAD)
   PB_SHA=$(git show "$PB_REF:install.sh" | shasum -a 256 | awk '{print $1}')
   printf 'Installer commit: %s\nInstaller SHA-256: %s\n' "$PB_REF" "$PB_SHA"
   ```

2. Replace the temporary SHA token in the README and this guide with `PB_REF`. Remove the README's pre-publication comment. Set the installer checksum in both command examples to `PB_SHA`. Check that no tokens remain, then commit and push the README, this guide, the linked documentation, and image assets together.

The published download URL must use the full SHA from step 1, verify the script checksum before execution, and invoke `install.sh --ref` with the same SHA. Do not use a branch or movable tag for executable code.

## What `brain init` changes in a project

| Where | What | Kept out of Git |
| --- | --- | --- |
| `<vault root>/<project id>/` | The vault (Stable `init`; safe to repeat) | outside the repo |
| Claude Code, local scope for this folder | MCP server `project-brain`, role `builder` | n/a (stored by Claude Code) |
| `.codex/config.toml` | A `[mcp_servers.project-brain]` table, appended | yes, via `.git/info/exclude` |
| `CLAUDE.local.md` | Marked instructions block | yes, via `.git/info/exclude` |
| `AGENTS.md` | Marked instructions block (this file is normally committed; review it) | no |

The project id is the folder name plus six characters of the folder path hash, as the Stable `init` defines it. Existing content is preserved: new text is appended, our own marked blocks are refreshed in place, and anything that would change an existing different `project-brain` entry is reported and skipped. Each changed file is first copied to `~/.local/share/project-brain/backups/<UTC time>-init-<id>/` (directory mode 700, files 600). Trust is never granted for you: Codex asks you whether to trust the folder.

`brain init NAME ...` and any command run with explicit `BRAIN_*` variables go straight to the Stable CLI, exactly as before.

## Reindexing

After editing notes outside Project Brain (for example in Obsidian), inside the project folder:

```sh
brain reindex
```

Use the exact executable printed by `init` and append `reindex`. It may be `brain`, `project-brain`, or an absolute path. Never run another tool's `brain` command.

## Rollback

Rollback removes Project Brain's client wiring while keeping your data by default. Backups, audit logs, runtime files and vaults remain in place.

1. Project: run `claude mcp remove project-brain --scope local`; remove only Project Brain's `[mcp_servers.project-brain]` and `[mcp_servers.project-brain.env]` tables from `.codex/config.toml`; remove only the marked Project Brain block from `CLAUDE.local.md` and `AGENTS.md`. Keep unrelated settings. Remove the matching `.git/info/exclude` lines only if desired.
2. Shell: remove only the marked Project Brain block from your startup file. Keep the backup under `~/.local/share/project-brain/backups/`.
3. Runtime, backups and audit logs: leave `~/.local/share/project-brain/` untouched by default. If you later choose to remove it, first copy or archive the entire directory and verify the copy; then remove it intentionally. Do not remove the vault root unless you separately decide to delete those notes.
4. Vaults: keep them in place. They contain your Markdown notes and are independent of the client wiring.

## Recovery from a failed or interrupted run

Run the same command again. The installer verifies and reuses a clean runtime; `brain init` reuses a finished vault and finished client entries and completes the rest. A failure in one client does not undo the other. If the installer's R3 step fails after publishing, it moves the tree aside to a `.runtime-gate-rejected-*` name instead of deleting it; inspect it, move it away, and run again.

## Honest limits

Consulting the vault and recording lessons are instructions to the agent, not mechanical automation. Trusted Local does not isolate a hostile process running as your user. The installer is validated only on macOS with Node.js 24.4.1. Real Claude Code and Codex sessions (which need your own sign-in) were not part of the automated tests; the tests cover the configuration, the local MCP connection and a simulated STDIO client.

## Manual installation from the tag

Build from the release tag in a fresh directory. The commands below use POSIX-style shell syntax and work with Bash or Zsh. The installer creates a new destination and refuses any existing path. Keep the installer and tests in the checkout, separate from the runtime package.

```sh
git clone --branch v0.1.1 --single-branch https://github.com/JonasTB/project-brain.git
cd project-brain
PB_SOURCE="$(pwd -P)"
PB_STAGE="$(mktemp -d)"
PB_PACKAGE="$PB_STAGE/package"
PB_MANIFEST="$PB_STAGE/operational-0.1.1.sha256"
PB_EXPECTED="42bbde269d7736e14274c310c5b05cd55d1f7b6e5420987840e965ee10999a28"
PB_NODE="$(command -v node)"
PB_INSTALL="$HOME/.local/share/project-brain/runtime-0.1.1"
```

Confirm that `"$PB_NODE" --version` reports `v24.4.1`. Then run the reproduction and installation as one guarded block.

```sh
(
  set -eu
  set -o pipefail
  test "$("$PB_NODE" --version)" = v24.4.1
  test "$(git rev-parse 'v0.1.1^{commit}')" = f2e08dbbe003f9548d441b38179f0c6d3dc98cdd
  mkdir "$PB_PACKAGE"
  git archive v0.1.1 -- bin src templates docs package.json | tar -x -C "$PB_PACKAGE"
  (
    cd "$PB_PACKAGE"
    find . -type f | sed 's|^\./||' | LC_ALL=C sort |
      while IFS= read -r file; do shasum -a 256 "$file"; done
  ) > "$PB_MANIFEST"
  test "$(wc -l < "$PB_MANIFEST" | tr -d ' ')" = 26
  test "$(shasum -a 256 "$PB_MANIFEST" | awk '{print $1}')" = "$PB_EXPECTED"
  (cd "$PB_PACKAGE" && shasum -a 256 -c "$PB_MANIFEST")
  "$PB_NODE" "$PB_SOURCE/tools/verify-operational.mjs" "$PB_PACKAGE" --expect 0.1.1+2788fe4c8a53
  chmod -R a-w "$PB_PACKAGE"
  mkdir -p "$(dirname "$PB_INSTALL")"
  /usr/bin/python3 -B "$PB_SOURCE/tools/install-candidate.py" \
    --source "$PB_PACKAGE" --manifest "$PB_MANIFEST" --dest "$PB_INSTALL" \
    --expect-sha "$PB_EXPECTED"
)
```

The manifest lives outside the package and is generated before the package becomes read-only. For Trusted Local use, provision the executable, launcher settings, and destination parent outside agent-writable locations. The example path is a starting point; verify the actual host policy and each agent route before treating it as protected.


## Manual setup of one project

All commands in this section are self-contained: they use the Node.js binary and the installed runtime directly, so no `brain` command has to exist in your terminal.

### 1. Install and create a vault

On macOS, follow [Manual installation from the tag](#manual-installation-from-the-tag) with Node.js 24.4.1. If you already have the Stable build, reuse its absolute installation path. Start with a new vault ID, such as `my-project`.

```sh
PB_NODE="$(command -v node)"
PB_INSTALL="$HOME/.local/share/project-brain/runtime-0.1.1"
PB_ROOT="$HOME/Obsidian/ProjectBrain"
PB_AUDIT="$HOME/.local/state/project-brain/my-project"
mkdir -p "$PB_ROOT" "$PB_AUDIT"
(
  unset BRAIN_REPO
  BRAIN_ROLE=manager BRAIN_PROJECT=my-project BRAIN_ROOT="$PB_ROOT" \
    BRAIN_HOME="$PB_AUDIT" "$PB_NODE" --no-warnings "$PB_INSTALL/src/cli.ts" init my-project
)
```

### 2. Connect your assistant

In **Claude Code**, run this from the repository root to keep the entry local to that project.

```sh
claude mcp add --scope local --transport stdio project-brain \
  -e BRAIN_ROLE=builder -e BRAIN_PROJECT=my-project \
  -e "BRAIN_ROOT=$PB_ROOT" -e "BRAIN_HOME=$PB_AUDIT" \
  -- "$PB_NODE" --no-warnings "$PB_INSTALL/src/mcp.ts"
```

In **Codex**, put the block below in the repository's `.codex/config.toml`. Replace the example paths with the absolute values from step 1 and trust the repository if prompted. Keep this file out of commits, because it holds local paths.

```toml
[mcp_servers.project-brain]
command = "/absolute/path/to/node"
args = ["--no-warnings", "/absolute/path/to/runtime/src/mcp.ts"]

[mcp_servers.project-brain.env]
BRAIN_ROLE = "builder"
BRAIN_PROJECT = "my-project"
BRAIN_ROOT = "/absolute/path/to/Obsidian/ProjectBrain"
BRAIN_HOME = "/absolute/path/to/audit/my-project"
```

If you are moving a working server from user scope, archive and remove its global entry after adding the local entry. A global entry can still be visible in other projects. In a fresh session, use `/mcp` to inspect the catalog and `brain_whoami` to check the binding. Your client may ask for tool approval. [Claude Code scopes](https://code.claude.com/docs/en/mcp#installation-scopes) · [Codex project scope](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

### 3. Open Obsidian and add daily instructions

In Obsidian, open `$PB_ROOT/my-project` as a vault and start with `00_HOME/INDEX.md`. Use Markdown links or wikilinks to connect related notes. Project Brain updates its index after an authorized MCP write. After editing Markdown in Obsidian, refresh the index so the changes show up in MCP search. This command runs the CLI directly and works in a new terminal:

```sh
PB_NODE="$(command -v node)"
PB_INSTALL="$HOME/.local/share/project-brain/runtime-0.1.1"
PB_ROOT="$HOME/Obsidian/ProjectBrain"
PB_AUDIT="$HOME/.local/state/project-brain/my-project"
(
  unset BRAIN_REPO
  BRAIN_ROLE=manager BRAIN_PROJECT=my-project BRAIN_ROOT="$PB_ROOT" \
    BRAIN_HOME="$PB_AUDIT" "$PB_NODE" --no-warnings "$PB_INSTALL/src/cli.ts" reindex
)
```

Add these instructions to `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`. Replace the example project with your authorized workspace and use the [Project Brain skill](../templates/SKILL.md) if it is installed.

```markdown
In the authorized my-project workspace, confirm the local project-brain binding,
then search for relevant notes before substantial work. After a verified delivery,
record only useful lessons in 08_LEARNINGS. Search for duplicates first.
Use the same operation_key and payload when retrying a write.
Keep secrets and sensitive information out of notes.
```

Open the assistant in the project root and ask for work as usual. These instructions guide the model and require no hooks. The model may miss a lookup or write. A stopped turn alone is insufficient evidence of delivery.

### 4. Add another project

Initialize a distinct vault ID with a separate audit path (repeat step 1 with a new ID), then repeat the project-local client setup from step 2. Every process serves one vault. To reuse general patterns across personal projects, provision a separate catalog, populate it with reviewed and sanitized notes, and expose only its query tools in the authorized workspaces. Stable has no federated search or automatic promotion across vaults. See [MCP configuration](mcp-and-cli.md#mcp-configuration) for role and repository bindings.
