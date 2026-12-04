#!/usr/bin/python3
"""`brain init` without arguments: sets up the CURRENT project (vault, Claude Code and Codex local MCP entries, persistent instructions).
Reuses the Stable `init`. Safe to rerun: equivalent pieces are reused, conflicting ones are reported and left untouched, changed files are
backed up first. Python 3.9+, standard library only."""
import argparse, hashlib, json, os, re, shlex, shutil, subprocess, sys, time, unicodedata
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pbui import UI

BEGIN, END = "<!-- project-brain:begin v1 -->", "<!-- project-brain:end -->"
SERVER = "project-brain"

class Stop(Exception):
    pass

def slug(s):
    s = unicodedata.normalize("NFKD", s.lower())
    return re.sub(r"^-+|-+$", "", re.sub(r"[^a-z0-9]+", "-", s)) or "project"

def read_conf(pb_home):
    c = {}
    try:
        for line in open(os.path.join(pb_home, "onboarding.conf"), encoding="utf-8"):
            k, _, v = line.rstrip("\n").partition("=")
            if k: c[k] = v
    except (OSError, UnicodeDecodeError): pass
    return c

def usage_cmd(pb_home):
    """The command to show in follow-up instructions: the name the user ran if it resolves to ours on PATH, else our absolute path."""
    name = os.path.basename(os.environ.get("PB_INVOKED", "")); name = name if name in ("brain", "project-brain") else "brain"
    ours = os.path.join(pb_home, "bin", name); found = shutil.which(name)
    return name if found and os.path.realpath(found) == os.path.realpath(ours) else shlex.quote(ours)

def project_root(ui):
    r = subprocess.run(["/usr/bin/git", "rev-parse", "--show-toplevel"], capture_output=True, text=True)
    if r.returncode == 0 and r.stdout.strip(): return os.path.realpath(r.stdout.strip()), True
    if ui.tty and ui.confirm("This folder is not a Git repository. Use %s as the project?" % os.getcwd(), False): return os.path.realpath(os.getcwd()), False
    raise Stop("run this inside your project folder (a Git repository), then try again.")

def toml_str(s): return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'

def instructions(pid):
    return ("%s\n## Project Brain\nThis project has a Project Brain vault (MCP server `%s`, project `%s`).\n"
            "- Before substantial work, search it for relevant rules, decisions and past learnings (`brain_search`, `brain_context`) and read only what helps.\n"
            "- Do the task normally.\n"
            "- After a verified delivery (not merely the end of a turn), record one concise reusable lesson in `08_LEARNINGS` with `brain_record`. Search for a duplicate first and extend the existing note instead. Use a stable `operation_key` and repeat the same call on retries.\n"
            "- Never record secrets, credentials, or personal or sensitive data.\n"
            "- These are instructions to you, not an automation: consulting and recording depend on your judgment.\n%s\n") % (BEGIN, SERVER, pid, END)

class Backup:
    def __init__(self, pb_home, pid):
        self.dir = os.path.join(pb_home, "backups", time.strftime("%Y%m%dT%H%M%S", time.gmtime()) + "-init-" + pid); self.made = False
    def save(self, path):
        if not os.path.isfile(path): return
        if not self.made: os.makedirs(self.dir, mode=0o700, exist_ok=True); os.chmod(self.dir, 0o700); self.made = True
        dst = os.path.join(self.dir, path.strip("/").replace("/", "__")); shutil.copyfile(path, dst); os.chmod(dst, 0o600)

def write_atomic(path, text, mode=None):
    d = os.path.dirname(path); os.makedirs(d, exist_ok=True)
    keep = os.stat(path).st_mode & 0o777 if os.path.exists(path) else (mode or 0o644)
    t = path + ".pb-new"; open(t, "w", encoding="utf-8").write(text); os.chmod(t, keep); os.replace(t, path)

def apply_instructions(ui, bk, path, pid, label):
    new = instructions(pid)
    cur = open(path, encoding="utf-8").read() if os.path.exists(path) else ""
    if BEGIN in cur and END in cur:
        a, b = cur.index(BEGIN), cur.index(END) + len(END)
        if cur[a:b] + "\n" == new or cur[a:b] == new.rstrip("\n"): ui.reuse("%s already has the instructions" % label); return
        bk.save(path); write_atomic(path, cur[:a] + new.rstrip("\n") + cur[b:]); ui.ok("%s instructions refreshed (old version backed up)" % label); return
    if BEGIN in cur or END in cur: raise Stop("%s has a damaged Project Brain block; fix or remove it and run again." % label)
    bk.save(path); write_atomic(path, cur + ("" if not cur or cur.endswith("\n\n") else ("\n" if cur.endswith("\n") else "\n\n")) + new, 0o644)
    ui.ok("%s instructions added" % label)

def exclude_local(ui, root, lines):
    g = os.path.join(root, ".git")
    if not os.path.isdir(g): return
    p = os.path.join(g, "info", "exclude"); os.makedirs(os.path.dirname(p), exist_ok=True)
    cur = open(p).read() if os.path.exists(p) else ""; add = [l for l in lines if l not in cur.split("\n")]
    if add:
        with open(p, "a") as f: f.write(("" if cur.endswith("\n") or not cur else "\n") + "\n".join(add) + "\n")
        ui.ok("Local-only files kept out of Git status (%s)" % ", ".join(add))

def main():
    ap = argparse.ArgumentParser(prog="brain init"); ap.add_argument("--yes", "-y", action="store_true"); ap.add_argument("--no-color", action="store_true")
    a = ap.parse_args()
    ui = UI(no_color=a.no_color, assume_yes=a.yes)
    pb_home = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
    conf = read_conf(pb_home)
    try:
        ok = run(ui, pb_home, conf)
    except (Stop, OSError) as e:
        ui.fail(str(e)); return 1
    return 0 if ok else 1

def run(ui, pb_home, conf):
    node, runtime, vault_root = conf.get("node"), conf.get("runtime"), conf.get("vault_root")
    if not (node and runtime and vault_root and os.path.isfile(os.path.join(runtime, "src/mcp.ts"))): raise Stop("Project Brain is not installed correctly; run the installer again.")
    cmd = usage_cmd(pb_home)
    sel = conf.get("clients")  # chosen at install time; absent in installs made before this setting existed (then: every installed client)
    want = {"claude": True, "codex": True} if sel is None else {c: c in sel.split(",") for c in ("claude", "codex")}
    root, is_git = project_root(ui)
    name = slug(os.path.basename(root)); pid = "%s-%s" % (name, hashlib.sha1(root.encode()).hexdigest()[:6])
    audit = os.path.join(pb_home, "audit", pid)
    ui.title("Project Brain · initialize your project")
    print("  Project : %s\n  Folder  : %s\n  Vault   : %s\n  Clients : %s" % (pid, root, os.path.join(vault_root, pid), ", ".join(n for n, k, p in (("Claude Code", "claude", shutil.which("claude")), ("Codex", "codex", shutil.which("codex"))) if p and want[k]) or "none (vault only)"))
    if not ui.confirm("Set up this project now?", True): print("  Nothing changed."); return True
    bk = Backup(pb_home, pid); failed = False
    # 1. vault
    ui.step(1, 4, "Vault")
    os.makedirs(vault_root, exist_ok=True)
    existed = os.path.exists(os.path.join(vault_root, pid, "00_HOME", "INDEX.md"))
    env = dict(os.environ, BRAIN_ROLE="manager", BRAIN_PROJECT=pid, BRAIN_ROOT=vault_root, BRAIN_HOME=os.path.join(audit, "manager"), BRAIN_REPO=root, NODE_NO_WARNINGS="1")
    os.makedirs(env["BRAIN_HOME"], exist_ok=True)
    r = subprocess.run([node, "--no-warnings", os.path.join(runtime, "src/cli.ts"), "init", name, "--repo", root], env=env, capture_output=True, text=True)
    if r.returncode != 0: raise Stop("the vault could not be prepared: %s" % (r.stderr.strip()[:300] or "no details"))
    (ui.reuse if existed else ui.ok)("Vault %s at %s" % ("reused" if existed else "created", os.path.join(vault_root, pid)))
    with open(os.path.join(pb_home, "projects", pid + ".conf"), "w") as f: f.write("root=%s\nid=%s\nvault_root=%s\naudit=%s\n" % (root, pid, vault_root, audit))
    # 2. Claude Code
    ui.step(2, 4, "Claude Code")
    claude = shutil.which("claude") if want["claude"] else None
    if not want["claude"]: ui.info("Claude Code was not selected at install time; skipped. Run the installer again with --clients to change this.")
    elif not claude: ui.info("Claude Code not found; skipped. Install it and run `%s init` again." % cmd)
    else:
        try: claude_mcp(ui, bk, claude, node, runtime, vault_root, pid, root, os.path.join(audit, "claude"))
        except (Stop, OSError) as e: ui.fail(str(e)); failed = True
        try: apply_instructions(ui, bk, os.path.join(root, "CLAUDE.local.md"), pid, "CLAUDE.local.md")
        except (Stop, OSError) as e: ui.fail(str(e)); failed = True
    # 3. Codex
    ui.step(3, 4, "Codex")
    if not want["codex"]: ui.info("Codex was not selected at install time; skipped. Run the installer again with --clients to change this.")
    elif not shutil.which("codex"): ui.info("Codex not found; skipped. Install it and run `%s init` again." % cmd)
    else:
        try: codex_cfg(ui, bk, node, runtime, vault_root, pid, root, os.path.join(audit, "codex"))
        except (Stop, OSError) as e: ui.fail(str(e)); failed = True
        try: apply_instructions(ui, bk, os.path.join(root, "AGENTS.md"), pid, "AGENTS.md")
        except (Stop, OSError) as e: ui.fail(str(e)); failed = True
    # 4. local-only files
    ui.step(4, 4, "Housekeeping")
    exclude_local(ui, root, [".codex/config.toml", "CLAUDE.local.md"])
    print()
    ui.title("Ready" if not failed else "Finished with problems")
    print("  Obsidian : open the folder  %s  as a vault (Open folder as vault)." % os.path.join(vault_root, pid))
    print("  Coding   : start Claude Code or Codex in %s and work as usual." % root)
    print("  Codex    : it asks once whether to trust this folder; answer yes to load the project-brain server.")
    print("  After editing notes by hand: run  %s reindex  inside the project." % cmd)
    if bk.made: print("  Backups  : " + bk.dir)
    if failed: print("\n  Fix the items marked above and run `%s init` again; finished parts are reused." % cmd)
    return not failed

def claude_mcp(ui, bk, claude, node, runtime, vault_root, pid, root, audit):
    want_env = {"BRAIN_ROLE": "builder", "BRAIN_PROJECT": pid, "BRAIN_ROOT": vault_root, "BRAIN_HOME": audit, "BRAIN_REPO": root}
    want_args = ["--no-warnings", os.path.join(runtime, "src/mcp.ts")]
    cj = os.path.expanduser("~/.claude.json")
    def current():
        try: d = json.load(open(cj))
        except (OSError, ValueError): return None
        return ((d.get("projects") or {}).get(root) or {}).get("mcpServers", {}).get(SERVER)
    cur = current()
    if cur is not None:
        if cur.get("command") == node and cur.get("args") == want_args and cur.get("env") == want_env: ui.reuse("Claude Code entry `%s` already set for this project" % SERVER); return
        raise Stop("Claude Code already has a different `%s` entry for this project. Left untouched. To replace it: claude mcp remove %s --scope local" % (SERVER, SERVER))
    os.makedirs(audit, exist_ok=True); bk.save(cj)
    cmd = [claude, "mcp", "add", "--scope", "local", "--transport", "stdio", SERVER]
    for k, v in want_env.items(): cmd += ["-e", "%s=%s" % (k, v)]
    r = subprocess.run(cmd + ["--", node] + want_args, cwd=root, capture_output=True, text=True)
    if r.returncode != 0 or current() is None: raise Stop("Claude Code did not accept the entry: %s" % (r.stderr.strip()[:300] or r.stdout.strip()[:300] or "no details"))
    ui.ok("Claude Code: local `%s` server added for this project only" % SERVER)

def codex_cfg(ui, bk, node, runtime, vault_root, pid, root, audit):
    path = os.path.join(root, ".codex", "config.toml")
    args = '["--no-warnings", %s]' % toml_str(os.path.join(runtime, "src/mcp.ts"))
    expect = ["command = %s" % toml_str(node), "args = %s" % args, "BRAIN_HOME = %s" % toml_str(audit), "BRAIN_PROJECT = %s" % toml_str(pid),
              "BRAIN_REPO = %s" % toml_str(root), 'BRAIN_ROLE = "builder"', "BRAIN_ROOT = %s" % toml_str(vault_root)]
    cur = open(path, encoding="utf-8").read() if os.path.exists(path) else ""
    m = re.search(r"(?m)^\[mcp_servers\.%s(\.[^\]]*)?\]" % re.escape(SERVER), cur)
    if m:
        lines = set(l.strip() for l in cur[m.start():].split("\n"))
        if all(e in lines for e in expect): ui.reuse("Codex entry `%s` already set in .codex/config.toml" % SERVER); return
        raise Stop(".codex/config.toml already has a different `%s` entry. Left untouched; edit or remove that table and run again." % SERVER)
    block = ("[mcp_servers.%s]\ncommand = %s\nargs = %s\n\n[mcp_servers.%s.env]\nBRAIN_HOME = %s\nBRAIN_PROJECT = %s\nBRAIN_REPO = %s\nBRAIN_ROLE = \"builder\"\nBRAIN_ROOT = %s\n"
             % (SERVER, toml_str(node), args, SERVER, toml_str(audit), toml_str(pid), toml_str(root), toml_str(vault_root)))
    os.makedirs(audit, exist_ok=True); bk.save(path)
    write_atomic(path, cur + ("" if not cur else ("\n" if cur.endswith("\n") else "\n\n")) + block, 0o600)
    ui.ok("Codex: project-local `%s` server added to .codex/config.toml (trust stays your decision)" % SERVER)

if __name__ == "__main__":
    sys.exit(main())
