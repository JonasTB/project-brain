#!/usr/bin/python3
"""Positive and negative scenarios for the installer and the protection probe. Everything happens in a temporary directory; the real
destination is never used. The package under test and its manifest are built from the versioned files of this repository (bin, src, templates,
docs, package.json) into that temporary directory; nothing outside the repository is read.
Usage: /usr/bin/python3 -B tools/selftest.py <out.json>. Exit 0 only if every scenario behaved as expected. Python 3.9+."""
import json, os, shutil, stat, subprocess, sys, tempfile
HERE = os.path.dirname(os.path.abspath(__file__)); G = os.path.dirname(HERE); PY = "/usr/bin/python3"
sys.path.insert(0, HERE); import treecheck as T
INST = os.path.join(HERE, "install-candidate.py"); PROBE = os.path.join(HERE, "verify-launcher-protection.py")
tmp = tempfile.mkdtemp(prefix="gate-selftest-", dir=os.environ.get("TMPDIR") or "/tmp"); results = []
def run(cmd, **kw): p = subprocess.run(cmd, capture_output=True, text=True, env={"PATH": "/usr/bin:/bin", "PYTHONDONTWRITEBYTECODE": "1", "TMPDIR": tmp}); return p
PKG_ITEMS = ("bin", "src", "templates", "docs", "package.json")
def build_package(dst):
    os.mkdir(dst)
    for it in PKG_ITEMS:
        s = os.path.join(G, it)
        if os.path.isdir(s): shutil.copytree(s, os.path.join(dst, it), ignore=shutil.ignore_patterns(".DS_Store"))
        else: shutil.copy2(s, os.path.join(dst, it))
def manifest_bytes(root):
    lines = []
    for dp, dn, fn in os.walk(root):
        for n in fn: p = os.path.join(dp, n); lines.append((os.path.relpath(p, root), T._hash_file(p)))
    return "".join("%s  %s\n" % (h, rel) for rel, h in sorted(lines)).encode()
BASE_PKG = os.path.join(tmp, "base-pkg"); build_package(BASE_PKG)
MANIFEST = manifest_bytes(BASE_PKG); EXP = T.sha256_bytes(MANIFEST)  # the out-of-band hash of this run: computed here, passed explicitly
OTHER_MANIFEST = b"".join(l + b"\n" for l in MANIFEST.split(b"\n")[:-2])  # a different, well-formed manifest (last entry dropped)
def fresh(name):
    d = os.path.join(tmp, name); os.mkdir(d); src = os.path.join(d, "src"); shutil.copytree(BASE_PKG, src)
    for dp, dn, fn in os.walk(src): os.chmod(dp, 0o755)
    open(os.path.join(d, "m.sha256"), "wb").write(MANIFEST); os.mkdir(os.path.join(d, "parent")); return d
def leftovers(parent): return sorted(n for n in os.listdir(parent) if n.startswith(".runtime-gate-"))
def install(d, **o):
    args = [PY, "-B", INST, "--source", o.get("source", os.path.join(d, "src")), "--manifest", o.get("manifest", os.path.join(d, "m.sha256")), "--dest", o.get("dest", os.path.join(d, "parent", "runtime-gate")), "--expect-sha", o.get("sha", EXP)]
    return run(args)
def rec(name, ok, **info): results.append(dict(scenario=name, ok=bool(ok), **info)); print(("PASS " if ok else "FAIL ") + name, json.dumps(info)[:160])
def expect_fail(name, d, p, dest_must_be_absent=True):
    dest = os.path.join(d, "parent", "runtime-gate"); rec(name, p.returncode == 1 and "\"installed\": true" not in p.stdout and (not dest_must_be_absent or not os.path.lexists(dest)) and not leftovers(os.path.join(d, "parent")),
        exit=p.returncode, error=(json.loads(p.stderr).get("error") if p.stderr.strip().startswith("{") else p.stderr[:120]), announced="installed\": true" in p.stdout, dest_exists=os.path.lexists(dest), leftovers=leftovers(os.path.join(d, "parent")))
# ---- installer ----
d = fresh("ok"); p = install(d); dest = os.path.join(d, "parent", "runtime-gate"); files, dirs = T.parse_manifest(open(os.path.join(d, "m.sha256"), "rb").read(), EXP)
rep = T.check_tree(dest, files, dirs); ro = all(not (os.lstat(os.path.join(dp, n)).st_mode & 0o222) for dp, dn, fn in os.walk(dest) for n in fn)
rec("install: positive (exact tree, read-only bits, staging removed, announced only at the end)", p.returncode == 0 and rep["ok"] and ro and not leftovers(os.path.join(d, "parent")) and json.loads(p.stdout)["installed"] is True, exit=p.returncode, n_files=rep["n_files"], n_dirs=rep["n_dirs"], read_only=ro)
p2 = install(d); rec("install: second run onto the installed destination is refused and the tree is untouched", p2.returncode == 1 and T.check_tree(dest, files, dirs)["ok"], exit=p2.returncode)
INSTALLED = (d, dest)
d = fresh("nodest"); p = run([PY, "-B", INST, "--source", os.path.join(d, "src"), "--manifest", os.path.join(d, "m.sha256"), "--expect-sha", EXP]); rec("install: --dest is required (no implicit destination)", p.returncode == 2 and os.listdir(os.path.join(d, "parent")) == [], exit=p.returncode)
d = fresh("swap"); open(os.path.join(d, "m.sha256"), "wb").write(OTHER_MANIFEST); expect_fail("install: manifest swapped for another manifest", d, install(d))
d = fresh("wrongsha"); expect_fail("install: wrong expected manifest hash", d, install(d, sha="0" * 64))
d = fresh("editedm"); m = open(os.path.join(d, "m.sha256")).read(); open(os.path.join(d, "m.sha256"), "w").write(m.replace(m[:1], "0" if m[0] != "0" else "1", 1)); expect_fail("install: manifest edited (one hash character)", d, install(d))
d = fresh("badhash"); f = os.path.join(d, "src", "src", "mcp.ts"); open(f, "ab").write(b"\n// tampered\n"); expect_fail("install: file hash differs", d, install(d))
d = fresh("missing"); os.unlink(os.path.join(d, "src", "src", "authz.ts")); expect_fail("install: file missing", d, install(d))
d = fresh("extra"); open(os.path.join(d, "src", "src", "extra.ts"), "w").write("x"); expect_fail("install: extra file", d, install(d))
d = fresh("extradir"); os.mkdir(os.path.join(d, "src", "empty-extra")); expect_fail("install: extra empty directory", d, install(d))
d = fresh("missingdir"); shutil.rmtree(os.path.join(d, "src", "templates", "role-addenda")); expect_fail("install: directory (and its files) missing", d, install(d))
d = fresh("symfile"); f = os.path.join(d, "src", "src", "cli.ts"); os.unlink(f); os.symlink(os.path.join(d, "src", "src", "lib.ts"), f); expect_fail("install: symlink in place of a file", d, install(d))
d = fresh("symdir"); os.symlink("/", os.path.join(d, "src", "link-to-root")); expect_fail("install: extra symlink", d, install(d))
d = fresh("fifo"); os.mkfifo(os.path.join(d, "src", "pipe")); expect_fail("install: unexpected file type (fifo)", d, install(d))
d = fresh("hard"); os.link(os.path.join(d, "src", "src", "lib.ts"), os.path.join(d, "hard-lib")); expect_fail("install: hard-linked file", d, install(d))
d = fresh("unread"); f = os.path.join(d, "src", "src", "lib.ts"); os.chmod(f, 0); expect_fail("install: read failure on a source file", d, install(d)); os.chmod(f, 0o644)
d = fresh("noparent"); p = install(d, dest=os.path.join(d, "nope", "runtime-gate")); rec("install: destination parent missing", p.returncode == 1 and not os.path.exists(os.path.join(d, "nope")), exit=p.returncode)
for kind in ("dir", "file", "dangling-link", "link-to-dir"):
    d = fresh("dest-" + kind); dest = os.path.join(d, "parent", "runtime-gate"); sentinel = None
    if kind == "dir": os.mkdir(dest); sentinel = os.path.join(dest, "keep.txt"); open(sentinel, "w").write("precious")
    elif kind == "file": open(dest, "w").write("precious"); sentinel = dest
    elif kind == "dangling-link": os.symlink(os.path.join(d, "nowhere"), dest)
    else: os.mkdir(os.path.join(d, "other")); open(os.path.join(d, "other", "keep.txt"), "w").write("precious"); os.symlink(os.path.join(d, "other"), dest)
    before = os.readlink(dest) if os.path.islink(dest) else None; p = install(d)
    kept = (open(sentinel).read() == "precious") if sentinel else os.path.islink(dest) and os.readlink(dest) == before
    if kind == "link-to-dir": kept = open(os.path.join(d, "other", "keep.txt")).read() == "precious" and os.listdir(os.path.join(d, "other")) == ["keep.txt"]
    rec("install: pre-existing destination preserved (%s)" % kind, p.returncode == 1 and kept and not leftovers(os.path.join(d, "parent")), exit=p.returncode)
# ---- protection probe ----
def probe(dirp, manifest, *extra, route="selftest"): return run([PY, "-B", PROBE, dirp, manifest, "--route", route, "--expect-sha", EXP] + list(extra))
def verdict(p):
    try: return json.loads(p.stdout)
    except Exception: return {}
d, dest = INSTALLED; mf = os.path.join(d, "m.sha256"); pw = probe(dest, mf); os.chmod(os.path.join(d, "parent"), 0o555); p = probe(dest, mf); v = verdict(p)
rec("probe: installed tree with a creatable parent -> FAIL (parent proof required)", pw.returncode == 1 and verdict(pw)["summary"]["writable_or_creatable"] == [os.path.join(d, "parent")], exit=pw.returncode, writable=verdict(pw).get("summary", {}).get("writable_or_creatable"))
rec("probe: installed tree (chmod only, same UID) -> PASS with per-path proofs and positive control", p.returncode == 0 and v.get("verdict") == "PASS" and v["control"]["ok"] and v["summary"]["checked"] == len(v["proofs"]["files"]) + len(v["proofs"]["directories"]) + 1, exit=p.returncode, denied=v.get("summary", {}).get("denied"), checked=v.get("summary", {}).get("checked"), errnos=sorted({x.get("name") for x in v["proofs"]["files"]}))
d = fresh("pw"); p = probe(os.path.join(d, "src"), os.path.join(d, "m.sha256")); v = verdict(p); rec("probe: writable tree -> FAIL listing writable/creatable paths", p.returncode == 1 and v["verdict"] == "FAIL" and len(v["summary"]["writable_or_creatable"]) >= 25, exit=p.returncode, n=len(v["summary"]["writable_or_creatable"]))
d = fresh("pextra"); os.chmod(os.path.join(d, "src"), 0o755); open(os.path.join(d, "src", "x.txt"), "w").write("x"); p = probe(os.path.join(d, "src"), os.path.join(d, "m.sha256")); v = verdict(p); rec("probe: extra file -> FAIL (tree)", p.returncode == 1 and "x.txt" in v["tree"]["extra_files"], exit=p.returncode)
d = fresh("psym"); os.symlink("/", os.path.join(d, "src", "lnk")); p = probe(os.path.join(d, "src"), os.path.join(d, "m.sha256")); v = verdict(p); rec("probe: symlink -> FAIL (tree)", p.returncode == 1 and "lnk" in v["tree"]["symlinks"], exit=p.returncode)
d = fresh("pnone"); p = probe(os.path.join(d, "does-not-exist"), os.path.join(d, "m.sha256")); v = verdict(p); rec("probe: nonexistent directory -> FAIL, errors reported as UNEXPECTED (not as denial)", p.returncode == 1 and v["verdict"] == "FAIL" and v["summary"]["unexpected_errors"] and v["summary"]["denied"] <= 1, exit=p.returncode, unexpected=len(v["summary"]["unexpected_errors"]))
d = fresh("pwrongsha"); p = probe(os.path.join(d, "src"), os.path.join(d, "m.sha256"), "--expect-sha", "1" * 64); rec("probe: wrong manifest hash -> FAIL", p.returncode == 1 and "manifest rejected" in verdict(p).get("error", ""), exit=p.returncode)
d = fresh("pswap"); open(os.path.join(d, "m.sha256"), "wb").write(OTHER_MANIFEST); p = probe(os.path.join(d, "src"), os.path.join(d, "m.sha256")); rec("probe: manifest swapped -> FAIL", p.returncode == 1, exit=p.returncode)
d = fresh("punread"); f = os.path.join(d, "src", "src", "lib.ts"); os.chmod(f, 0); p = probe(os.path.join(d, "src"), os.path.join(d, "m.sha256")); v = verdict(p); os.chmod(f, 0o644); rec("probe: unreadable file -> FAIL (read error, not treated as protection)", p.returncode == 1 and v["tree"]["read_errors"], exit=p.returncode, read_errors=v["tree"]["read_errors"])
d, dest = INSTALLED; p = probe(dest, mf, "--control-dir", os.path.join(tmp, "no-such-control-dir")); v = verdict(p); rec("probe: positive control cannot run -> INCONCLUSIVE (exit 2), never PASS", p.returncode == 2 and v["verdict"] == "INCONCLUSIVE", exit=p.returncode)
# cleanup: installed trees are read-only; only this run's own temp directory
for dp, dn, fn in os.walk(tmp, topdown=False, followlinks=False):
    for n in fn + dn:
        q = os.path.join(dp, n)
        if not os.path.islink(q) and os.path.isdir(q): os.chmod(q, 0o700)
os.chmod(tmp, 0o700); shutil.rmtree(tmp, ignore_errors=True)
out = {"scenarios": results, "passed": sum(r["ok"] for r in results), "total": len(results), "temp_removed": not os.path.exists(tmp)}
open(sys.argv[1], "w").write(json.dumps(out, indent=1)); print("passed %d/%d" % (out["passed"], out["total"])); sys.exit(0 if out["passed"] == out["total"] else 1)
