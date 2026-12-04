#!/usr/bin/python3
"""Project Brain onboarding installer (called by install.sh). Installs Stable v0.1.1 for the current user with the existing R3 installer and
the existing verifiers; nothing in the Stable core is changed. Python 3.9+, standard library only.
Safe by design: every question has a recommended default, existing installs/configs are never overwritten without consent, files that are
modified are first copied to a private backup, and a rerun resumes cleanly."""
import argparse, hashlib, json, os, re, shutil, stat, subprocess, sys, tempfile, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pbui import UI

VERSION = "0.1.1"
BUILD_ID = "0.1.1+2788fe4c8a53"
MANIFEST_SHA = "42bbde269d7736e14274c310c5b05cd55d1f7b6e5420987840e965ee10999a28"
NODE_VERSION = "v24.4.1"
MARK = "# project-brain onboarding wrapper"
RC_BEGIN, RC_END = "# >>> project-brain >>>", "# <<< project-brain <<<"

def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""): h.update(c)
    return h.hexdigest()

def rm_tree(path):
    """Removes a temporary directory this run created, including read-only parts."""
    for dp, dn, fn in os.walk(path):
        os.chmod(dp, 0o700)
        for n in fn:
            try: os.chmod(os.path.join(dp, n), 0o600)
            except OSError: pass
    shutil.rmtree(path, ignore_errors=True)

class Stop(Exception):
    pass

class Backup:
    """Private backup directory (0700) created lazily, with copies at 0600."""
    def __init__(self, pb_home):
        self.dir = os.path.join(pb_home, "backups", time.strftime("%Y%m%dT%H%M%S", time.gmtime()) + "-install")
        self.made = False
    def save(self, path):
        if not os.path.isfile(path): return None
        if not self.made:
            os.makedirs(self.dir, mode=0o700, exist_ok=True); os.chmod(self.dir, 0o700); self.made = True
        dst = os.path.join(self.dir, path.strip("/").replace("/", "__"))
        shutil.copyfile(path, dst); os.chmod(dst, 0o600)
        return dst

def manifest_entries(data):
    out = {}
    for line in data.decode("utf-8").split("\n"):
        if not line: continue
        m = re.match(r"^([0-9a-f]{64})  (\S.*)$", line)
        if not m or m.group(2).startswith("/") or ".." in m.group(2).split("/") or m.group(2) in out:
            raise Stop("the bundled manifest is malformed")
        out[m.group(2)] = m.group(1)
    return out

def which_all(name, path_env):
    seen, res = set(), []
    for d in path_env.split(os.pathsep):
        p = os.path.join(d, name) if d else name
        if os.path.isfile(p) and os.access(p, os.X_OK):
            rp = os.path.realpath(p)
            if rp not in seen: seen.add(rp); res.append(p)
    return res

def is_ours(path):
    try:
        with open(path, "rb") as f: return MARK.encode() in f.read(400)
    except OSError: return False

def shell_conflicts(home):
    """Aliases/functions named brain in common shell startup files (detectable only by text scan)."""
    hits = []
    for rc in (".zshrc", ".zprofile", ".zshenv", ".bashrc", ".bash_profile", ".profile"):
        p = os.path.join(home, rc)
        try: text = open(p, encoding="utf-8", errors="replace").read()
        except OSError: continue
        if re.search(r"(?m)^\s*alias\s+brain=|^\s*function\s+brain\b|^\s*brain\s*\(\)", text): hits.append(rc)
    return hits

def main():
    ap = argparse.ArgumentParser(add_help=True)
    ap.add_argument("--source", required=True); ap.add_argument("--yes", "-y", action="store_true"); ap.add_argument("--no-color", action="store_true")
    ap.add_argument("--vault-root"); ap.add_argument("--clients", choices=["auto", "both", "claude", "codex", "none"], default="auto")
    ap.add_argument("--path", choices=["ask", "append", "prepend", "none"], default="ask")
    a = ap.parse_args()
    ui = UI(no_color=a.no_color, assume_yes=a.yes)
    home = os.path.realpath(os.path.expanduser("~"))
    pb_home = os.path.join(home, ".local", "share", "project-brain")
    src = os.path.realpath(a.source)
    try:
        run(a, ui, home, pb_home, src)
    except Stop as e:
        ui.fail(str(e)); print("\nNothing was overwritten or deleted. Fix the point above and run the installer again; it resumes safely.", file=sys.stderr); return 1
    return 0

def run(a, ui, home, pb_home, src):
    total = 5
    ui.title("Project Brain · installer · Stable %s (Trusted Local)" % VERSION)
    # ---- 1. checks
    ui.step(1, total, "Checking this computer")
    if sys.platform != "darwin": raise Stop("macOS is the only validated platform (found %s)." % sys.platform)
    ui.ok("macOS")
    node = None
    for cand in [shutil.which("node"), os.path.join(home, ".nvm/versions/node", NODE_VERSION, "bin/node")]:
        if cand and os.path.isfile(cand):
            v = subprocess.run([cand, "--version"], capture_output=True, text=True).stdout.strip()
            if v == NODE_VERSION: node = os.path.realpath(cand); break
    if not node: raise Stop("Node.js %s is required (the only validated version). Install it (for example: nvm install %s) and run again." % (NODE_VERSION, NODE_VERSION))
    ui.ok("Node.js %s at %s" % (NODE_VERSION, node))
    claude, codex = shutil.which("claude"), shutil.which("codex")
    obsidian = any(os.path.isdir(p) for p in ("/Applications/Obsidian.app", os.path.join(home, "Applications/Obsidian.app")))
    ui.ok("Claude Code: " + (claude or "not found")); ui.ok("Codex: " + (codex or "not found")); ui.ok("Obsidian: " + ("found" if obsidian else "not found (optional)"))
    for need in ("tools/install-candidate.py", "tools/treecheck.py", "tools/verify-operational.mjs", "tools/onboarding/brain", "tools/onboarding/pb_init.py", "tools/onboarding/pbui.py", "tools/onboarding/operational-0.1.1.sha256"):
        if not os.path.isfile(os.path.join(src, need)): raise Stop("this source tree does not contain %s; use a reference that includes the installer." % need)
    # ---- 2. few questions
    ui.step(2, total, "Choices (press Enter for the recommended answer)")
    vault_root = os.path.realpath(os.path.expanduser(a.vault_root)) if a.vault_root else None
    if not vault_root:
        d = os.path.join(home, "Obsidian", "ProjectBrain")
        ans = ui.ask("Where should your vaults live?", d)
        vault_root = os.path.abspath(os.path.expanduser(ans))
    if not os.path.isabs(vault_root) or vault_root in ("/", home): raise Stop("choose a dedicated folder for the vaults, not / or your home folder.")
    ui.ok("Vault root: " + vault_root)
    avail = [n for n, p in (("claude", claude), ("codex", codex)) if p]
    clients = {"auto": avail, "both": ["claude", "codex"], "claude": ["claude"], "codex": ["codex"], "none": []}[a.clients]
    if a.clients == "auto" and len(avail) > 0 and not a.yes:
        if not ui.confirm("Configure %s?" % " and ".join({"claude": "Claude Code", "codex": "Codex"}[c] for c in avail), True): clients = []
    ui.ok("Clients: " + (", ".join(clients) or "none (you can configure them later)"))
    # ---- 3. verified package
    ui.step(3, total, "Preparing the verified package")
    mpath = os.path.join(src, "tools/onboarding/operational-0.1.1.sha256")
    mdata = open(mpath, "rb").read()
    if hashlib.sha256(mdata).hexdigest() != MANIFEST_SHA: raise Stop("the bundled manifest does not match the expected SHA-256 %s." % MANIFEST_SHA)
    entries = manifest_entries(mdata)
    if len(entries) != 26: raise Stop("the manifest does not list 26 files.")
    ui.ok("Manifest SHA-256 %s… (26 files)" % MANIFEST_SHA[:12])
    tmp = tempfile.mkdtemp(prefix="pb-install-")
    try:
        pkg, mf = os.path.join(tmp, "package"), os.path.join(tmp, "operational-0.1.1.sha256")
        os.mkdir(pkg)
        for rel, want in entries.items():
            s = os.path.join(src, rel); cur = src
            for part in rel.split("/"):
                cur = os.path.join(cur, part)
                if os.path.islink(cur): raise Stop("%s is a symbolic link; refusing." % rel)
            if not os.path.isfile(s) or sha256_file(s) != want: raise Stop("%s does not match the manifest; the source tree is not Stable %s." % (rel, VERSION))
            d = os.path.join(pkg, rel); os.makedirs(os.path.dirname(d), exist_ok=True); shutil.copy2(s, d)
        open(mf, "wb").write(mdata)
        ui.ok("Every file matches its recorded SHA-256")
        g = subprocess.run([node, os.path.join(src, "tools/verify-operational.mjs"), pkg, "--expect", BUILD_ID], capture_output=True, text=True)
        try: viol = json.loads(g.stdout)["violations"]
        except Exception: viol = ["unreadable gate output"]
        if g.returncode != 0 or viol: raise Stop("the static gate reported problems: %s" % (viol or g.stderr.strip()[:200]))
        ui.ok("Static gate passed (%s)" % BUILD_ID)
        for dp, dn, fn in os.walk(pkg, topdown=False):
            for n in fn: os.chmod(os.path.join(dp, n), stat.S_IMODE(os.lstat(os.path.join(dp, n)).st_mode) & ~0o222)
            os.chmod(dp, stat.S_IMODE(os.lstat(dp).st_mode) & ~0o222)
        # ---- 4. install
        ui.step(4, total, "Installing")
        os.makedirs(pb_home, mode=0o755, exist_ok=True)
        dest = os.path.join(pb_home, "runtime-" + VERSION)
        if os.path.lexists(dest):
            bad = reuse_problems(dest, entries)
            if bad: raise Stop("%s already exists but is not a clean Stable %s (%s). It was left untouched; move it aside and run again." % (dest, VERSION, bad))
            ui.reuse("Stable %s is already installed and verified at %s" % (VERSION, dest))
        else:
            r = subprocess.run(["/usr/bin/python3", "-B", os.path.join(src, "tools/install-candidate.py"), "--source", pkg, "--manifest", mf, "--dest", dest, "--expect-sha", MANIFEST_SHA], capture_output=True, text=True)
            try: rep = json.loads(r.stdout)
            except Exception: rep = {}
            if r.returncode != 0 or rep.get("installed") is not True: raise Stop("the installer reported a failure: %s" % (r.stderr.strip()[:300] or "no details"))
            ui.ok("Installed Stable %s at %s (read-only)" % (VERSION, dest))
    finally:
        rm_tree(tmp)
    # ---- 5. commands and PATH
    ui.step(5, total, "Setting up the brain command")
    bk = Backup(pb_home)
    bindir = os.path.join(pb_home, "bin"); odir = os.path.join(pb_home, "onboarding")
    for d in (bindir, odir, os.path.join(pb_home, "projects")): os.makedirs(d, exist_ok=True)
    for name in ("pbui.py", "pb_init.py"):
        put_file(os.path.join(src, "tools/onboarding", name), os.path.join(odir, name), bk, 0o644)
    foreign_paths = []
    for name in ("brain", "project-brain"):
        t = os.path.join(bindir, name)
        if os.path.lexists(t) and not is_ours(t): ui.warn("%s exists and is not ours; left untouched." % t); continue
        put_file(os.path.join(src, "tools/onboarding/brain"), t, bk, 0o755)
    ui.ok("Commands: %s/brain and %s/project-brain" % (bindir, bindir))
    conf = "version=%s\nbuild=%s\nnode=%s\nruntime=%s\nvault_root=%s\nclients=%s\n" % (VERSION, BUILD_ID, node, dest, vault_root, ",".join(clients) or "none")
    cpath = os.path.join(pb_home, "onboarding.conf")
    try: old_conf = open(cpath, encoding="utf-8").read() if os.path.exists(cpath) else None
    except (OSError, UnicodeDecodeError) as e:
        raise Stop("cannot read the settings file %s (%s). It was left untouched; fix its permissions or move it aside, then run the installer again." % (cpath, getattr(e, "strerror", None) or "not valid UTF-8 text"))
    if old_conf is not None and old_conf != conf: bk.save(cpath)
    tmpc = cpath + ".new"; open(tmpc, "w").write(conf); os.replace(tmpc, cpath)
    os.makedirs(vault_root, exist_ok=True)
    ui.ok("Settings saved (%s)" % cpath)
    cmd = configure_path(a, ui, home, bindir, bk)
    print()
    ui.title("Done")
    print("  Next: %sin your project folder, run\n\n      %s init\n" % ("open a new terminal, then " if cmd != os.path.join(bindir, "project-brain") else "", cmd))
    print("  It creates the vault and connects %s for that project." % (" and ".join({"claude": "Claude Code", "codex": "Codex"}[c] for c in clients) or "your assistants (install Claude Code or Codex first)"))
    if bk.made: print("  Backups of changed files: " + bk.dir)

def put_file(src, dst, bk, mode):
    data = open(src, "rb").read()
    if os.path.exists(dst):
        if open(dst, "rb").read() == data: return
        bk.save(dst)
    t = dst + ".new"; open(t, "wb").write(data); os.chmod(t, mode); os.replace(t, dst)

def reuse_problems(dest, entries):
    if os.path.islink(dest) or not os.path.isdir(dest): return "not a directory"
    have = {}
    for dp, dn, fn in os.walk(dest, followlinks=False):
        for n in dn + fn:
            p = os.path.join(dp, n)
            if os.path.islink(p): return "contains a symbolic link"
        for n in fn: have[os.path.relpath(os.path.join(dp, n), dest)] = sha256_file(os.path.join(dp, n))
    if have != entries: return "files differ from the manifest"
    return None

def configure_path(a, ui, home, bindir, bk):
    path_env = os.environ.get("PATH", "")
    ours_on_path = any(os.path.realpath(d) == os.path.realpath(bindir) for d in path_env.split(os.pathsep) if d)
    foreign = [p for p in which_all("brain", path_env) if os.path.realpath(os.path.dirname(p)) != os.path.realpath(bindir)]
    aliases = shell_conflicts(home)
    if foreign: ui.warn("Another `brain` command exists on your PATH: " + ", ".join(foreign))
    if aliases: ui.warn("A shell alias or function named `brain` is defined in: " + ", ".join(aliases))
    if ours_on_path and not foreign and not aliases: ui.reuse("%s is already on your PATH" % bindir); return "brain"
    shell = os.path.basename(os.environ.get("SHELL", ""))
    rc = {"zsh": ".zshrc", "bash": ".bash_profile"}.get(shell)
    mode = a.path
    if mode == "ask":
        if not rc or not ui.tty or ui.yes: mode = "none"
        else:
            rec = "append" if (foreign or aliases) else "prepend"
            what = {"prepend": "put it first (so `brain` is this one)", "append": "put it last (your other `brain` keeps priority; use `project-brain`)", "none": "leave PATH alone (use the full path)"}
            print("  Add %s to your PATH in ~/%s?" % (bindir, rc))
            for k in ("prepend", "append", "none"): print("     %-8s %s%s" % (k, what[k], "  <- recommended" if k == rec else ""))
            mode = ui.ask("Your choice", rec, ["prepend", "append", "none"])
            if mode == "prepend" and (foreign or aliases):
                if not ui.confirm("This makes the Project Brain `brain` take precedence over the existing one. Continue?", False): mode = "none"; ui.info("Declined: your startup file will not be changed.")
    if mode == "none" or not rc:
        ui.info("PATH not changed. Use %s/project-brain, or add  export PATH=\"%s:$PATH\"  to your shell startup file." % (bindir, bindir)); return os.path.join(bindir, "project-brain")
    rcp = os.path.join(home, rc)
    try: text = open(rcp, encoding="utf-8").read() if os.path.exists(rcp) else ""
    except (OSError, UnicodeDecodeError) as e:
        ui.warn("Could not read ~/%s (%s); it was left untouched and PATH was not changed." % (rc, getattr(e, "strerror", None) or "not valid UTF-8 text"))
        ui.info("Use %s/project-brain, or add  export PATH=\"%s:$PATH\"  to your shell startup file yourself." % (bindir, bindir)); return os.path.join(bindir, "project-brain")
    if RC_BEGIN in text: ui.reuse("~/%s already has the Project Brain block" % rc); return "brain" if (mode == "prepend" or not (foreign or aliases)) else "project-brain"
    bk.save(rcp)
    line = 'export PATH="%s:$PATH"' % bindir if mode == "prepend" else 'export PATH="$PATH:%s"' % bindir
    with open(rcp, "a", encoding="utf-8") as f: f.write(("" if text.endswith("\n") or not text else "\n") + "\n%s\n%s\n%s\n" % (RC_BEGIN, line, RC_END))
    ui.ok("Added %s to ~/%s (%s). Open a new terminal to use it." % (bindir, rc, mode))
    return "brain" if (mode == "prepend" or not (foreign or aliases)) else "project-brain"

if __name__ == "__main__":
    sys.exit(main())
