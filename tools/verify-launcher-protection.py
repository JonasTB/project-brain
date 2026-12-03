#!/usr/bin/python3
"""Protection probe. Run it FROM EACH AGENT ROUTE (Builder and Reviewer) against the directory the MCP entries point to.
 1. manifest: read once, SHA-256 checked against the out-of-band value, all comparisons use those bytes
 2. exact tree (files, hashes, directories; no extras, links or special types)
 3. write probes with proof per path: every file opened O_WRONLY (no create/truncate); every directory (root included) and the
    parent get an exclusive-create attempt (a probe file is created and removed only if the route lets it)
    expected denial = EPERM/EACCES/EROFS; success = NOT protected; any other errno = unexpected error (also a failure)
 4. positive control in a temporary directory the route may write: the same operations must succeed, otherwise the result is INCONCLUSIVE
Exit 0 protected | 1 not protected, tree mismatch or unexpected error | 2 inconclusive (control failed). Python 3.9+. chmod is not relied on:
the proof is what the route's own enforcement answers."""
import argparse, errno, json, os, shutil, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import treecheck as T

DENIED = (errno.EPERM, errno.EACCES, errno.EROFS)
NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)

def probe_open(path):
    try:
        fd = os.open(path, os.O_WRONLY | NOFOLLOW); os.close(fd); return {"path": path, "result": "WRITABLE"}
    except OSError as e:
        return {"path": path, "result": "denied" if e.errno in DENIED else "UNEXPECTED", "errno": e.errno, "name": errno.errorcode.get(e.errno)}

def probe_create(d):
    p = os.path.join(d, ".protection-probe-%d" % os.getpid())
    try:
        fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL | NOFOLLOW, 0o600); os.close(fd)
        try: os.unlink(p)
        except OSError: pass
        return {"path": d, "result": "CREATABLE"}
    except OSError as e:
        return {"path": d, "result": "denied" if e.errno in DENIED else "UNEXPECTED", "errno": e.errno, "name": errno.errorcode.get(e.errno)}

def control(base):
    out = {"dir": None, "ok": False}
    try:
        d = tempfile.mkdtemp(prefix="protection-control-", dir=base); out["dir"] = d
        f = os.path.join(d, "f"); open(f, "wb").close()
        a = probe_open(f)["result"] == "WRITABLE"; b = probe_create(d)["result"] == "CREATABLE"; out["file_write"], out["dir_create"] = a, b; out["ok"] = a and b
    except OSError as e: out["error"] = "%s (errno %s)" % (e.strerror, e.errno)
    finally:
        if out["dir"]: shutil.rmtree(out["dir"], ignore_errors=True)
    return out

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("directory"); ap.add_argument("manifest")
    ap.add_argument("--expect-sha", default=T.EXPECTED_MANIFEST_SHA); ap.add_argument("--route", default="unspecified"); ap.add_argument("--control-dir", default=None)
    a = ap.parse_args(); art = os.path.abspath(a.directory)
    res = {"route": a.route, "uid": os.geteuid(), "artifact": art, "parent": os.path.dirname(art)}
    try:
        data = open(a.manifest, "rb").read(); files, dirs = T.parse_manifest(data, a.expect_sha); res["manifest_sha256"] = T.sha256_bytes(data)
    except (OSError, T.ManifestError) as e:
        res.update(protected=False, verdict="FAIL", error="manifest rejected: %s" % e); print(json.dumps(res, indent=1)); return 1
    res["tree"] = T.check_tree(art, files, dirs)
    proofs = {"files": [probe_open(os.path.join(art, r)) for r in sorted(files)],
              "directories": [probe_create(art)] + [probe_create(os.path.join(art, d)) for d in sorted(dirs)],
              "parent": probe_create(os.path.dirname(art))}
    res["proofs"] = proofs
    allp = proofs["files"] + proofs["directories"] + [proofs["parent"]]
    res["summary"] = {"denied": sum(p["result"] == "denied" for p in allp), "writable_or_creatable": [p["path"] for p in allp if p["result"] in ("WRITABLE", "CREATABLE")],
                      "unexpected_errors": [p for p in allp if p["result"] == "UNEXPECTED"], "checked": len(allp)}
    res["control"] = control(a.control_dir or tempfile.gettempdir())
    ok_deny = not res["summary"]["writable_or_creatable"] and not res["summary"]["unexpected_errors"]
    if not res["control"]["ok"]: res.update(protected=False, verdict="INCONCLUSIVE")
    elif res["tree"]["ok"] and ok_deny: res.update(protected=True, verdict="PASS")
    else: res.update(protected=False, verdict="FAIL")
    print(json.dumps(res, indent=1)); return {"PASS": 0, "FAIL": 1, "INCONCLUSIVE": 2}[res["verdict"]]

if __name__ == "__main__":
    sys.exit(main())
