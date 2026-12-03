#!/usr/bin/python3
"""OPERATOR TERMINAL ONLY. Installs the reviewed operational candidate as a NEW directory (--dest is required: there is no default destination).
Run it explicitly through the interpreter: /usr/bin/python3 -B tools/install-candidate.py --source DIR --manifest FILE --dest NEW_DIR --expect-sha HEX.
Order: (1) read the manifest once and check its SHA-256 against the out-of-band value; (2) refuse if the destination exists in any form
(it is never touched); (3) verify the SOURCE is exactly the manifest (files, hashes, directories, no links or other types); (4) copy into a
staging directory created by this run next to the destination; (5) verify the staging copy exactly and PIN its identity (device+inode);
(6) re-verify and re-check that identity, then publish with ONE atomic exclusive rename (macOS renamex_np + RENAME_EXCL: it fails if the
destination exists in any form, an empty directory included; there is no placeholder directory and no fallback that could overwrite);
(7) check that the destination is the pinned tree, make it read-only (defence in depth only: same-UID processes can undo it) and verify the
published tree exactly; only then announce.
On failure before publication only this run's own staging is removed (and only if it is still the directory this run created). After
publication ANY failure (verification, chmod error, any other exception, interruption incl. SIGTERM/SIGHUP/Ctrl-C) moves the tree this run
published to a fresh .runtime-gate-rejected-* name by exclusive rename, never deleting it, and only if the destination is still the pinned
directory. The primary cause is always reported; a failing or interrupted quarantine is reported separately (quarantine.ok=false,
quarantine.error, remaining_path) and the tree is left where it is for the operator. A destination that is not the pinned tree is never touched.
Exit 0 and installed:true only after every step passed; every failure exits 1 with installed:false. macOS only; Python 3.9+."""
import argparse, ctypes, errno, json, os, secrets, shutil, signal, stat, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import treecheck as T

G = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def fail(msg, **extra):
    print(json.dumps(dict(installed=False, error=msg, **extra), indent=1), file=sys.stderr)
    sys.exit(1)

def rm_own(path):
    """Removes a directory this run created (never a link target, never outside its own tree)."""
    for dp, dn, fn in os.walk(path, topdown=False, followlinks=False):
        for n in fn + [d for d in dn if os.path.islink(os.path.join(dp, d))]:
            p = os.path.join(dp, n)
            try: os.chmod(os.path.dirname(p), 0o700)
            except OSError: pass
            os.unlink(p)
        for n in dn:
            p = os.path.join(dp, n)
            if not os.path.islink(p):
                os.chmod(p, 0o700); os.rmdir(p)
    os.chmod(path, 0o700); os.rmdir(path)

class PostPublicationFailure(Exception):
    """A deviation found after publication (verification failed, or the destination changed under us)."""
    def __init__(self, msg, report=None):
        super().__init__(msg); self.report = report

def describe(e):
    return "%s: %s" % (type(e).__name__, e)

def ident(path):
    """Identity of a directory entry without following links: (device, inode, is-a-real-directory)."""
    st = os.lstat(path)
    return (st.st_dev, st.st_ino, stat.S_ISDIR(st.st_mode))

def make_read_only(dest):
    for dp, dn, fn in os.walk(dest, topdown=False, followlinks=False):
        for n in fn: p = os.path.join(dp, n); os.chmod(p, stat.S_IMODE(os.lstat(p).st_mode) & ~0o222)
        os.chmod(dp, stat.S_IMODE(os.lstat(dp).st_mode) & ~0o222)

RENAME_EXCL = 0x4  # <sys/stdio.h>

def rename_excl(src, dst):
    """Atomic rename that fails with EEXIST if dst exists in ANY form (empty directory, file, link). macOS renamex_np; no fallback:
    where it is unavailable the install is refused instead of using a rename that could replace something."""
    if sys.platform != "darwin":
        raise OSError(errno.ENOTSUP, "exclusive rename is implemented for macOS only; refusing to publish without it", dst)
    try:
        fn = ctypes.CDLL(None, use_errno=True).renamex_np
    except AttributeError:
        raise OSError(errno.ENOSYS, "renamex_np is not available; refusing to publish without an exclusive rename", dst)
    fn.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]; fn.restype = ctypes.c_int
    if fn(os.fsencode(src), os.fsencode(dst), RENAME_EXCL) != 0:
        e = ctypes.get_errno(); raise OSError(e, os.strerror(e), dst)

def quarantine(dest, parent, pinned):
    """Moves the tree THIS run published aside by exclusive rename (never deletes). It refuses to touch a destination that is not the
    pinned directory (device+inode fixed before publication), so a replaced or foreign destination is left alone. Anything that goes
    wrong here, an interruption included, is returned as data so the caller can still print the structured report.
    Returns dict(ok, moved_to, error, destination_is_ours)."""
    aside = None
    try:
        if pinned is None:
            return dict(ok=False, moved_to=None, destination_is_ours=None, error="identity of the published tree was not recorded; destination left untouched")
        try: now = ident(dest)
        except OSError as e: return dict(ok=False, moved_to=None, destination_is_ours=None, error="destination cannot be inspected: %s" % describe(e))
        if now != pinned:
            return dict(ok=False, moved_to=None, destination_is_ours=False, error="destination is no longer the directory this run published; left untouched")
        for _ in range(5):
            aside = os.path.join(parent, ".runtime-gate-rejected-" + secrets.token_hex(6))
            try: rename_excl(dest, aside); break
            except OSError as e:
                if e.errno != errno.EEXIST: raise
                aside = None  # the name was taken by somebody else: never replaced, try another
        else:
            return dict(ok=False, moved_to=None, destination_is_ours=True, error="no free quarantine name after 5 attempts")
        return dict(ok=True, moved_to=aside, destination_is_ours=True, error=None)
    except BaseException as e:
        # the rename may have happened right before the interruption: report what the file system says
        try: moved = aside is not None and not os.path.lexists(dest) and os.path.isdir(aside)
        except OSError: moved = False
        if moved: return dict(ok=True, moved_to=aside, destination_is_ours=True, error=None, interrupted_after_move=describe(e))
        return dict(ok=False, moved_to=None, destination_is_ours=True, error=describe(e))

class Interrupted(KeyboardInterrupt):
    pass

def _on_signal(signum, frame):
    raise Interrupted("terminated by signal %d" % signum)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", default=os.path.join(G, "operational"))
    ap.add_argument("--manifest", default=os.path.join(G, "operational.sha256"))
    ap.add_argument("--dest", required=True)
    ap.add_argument("--expect-sha", default=T.EXPECTED_MANIFEST_SHA)
    a = ap.parse_args()
    dest = os.path.abspath(a.dest); parent = os.path.dirname(dest)
    # 1. manifest: read once; every later comparison uses these bytes
    try:
        with open(a.manifest, "rb") as f: data = f.read()
        files, dirs = T.parse_manifest(data, a.expect_sha)
    except (OSError, T.ManifestError) as e:
        fail("manifest rejected: %s" % e)
    # 2. destination: never touched if it exists in any form (including a dangling link)
    if os.path.lexists(dest): fail("destination already exists; left untouched", dest=dest)
    try:
        if not stat.S_ISDIR(os.lstat(parent).st_mode): fail("destination parent is not a directory", parent=parent)
    except OSError as e: fail("destination parent unreadable: %s" % e)
    # 3. source must be exactly the manifest
    rep = T.check_tree(a.source, files, dirs)
    if not rep["ok"]: fail("source tree is not exactly the manifest", report=rep)
    # 4. staging created by this run
    staging = tempfile.mkdtemp(prefix=".runtime-gate-staging-", dir=parent); tree = os.path.join(staging, "tree"); staging_ident = ident(staging)
    try:
        os.mkdir(tree)
        for d in sorted(dirs): os.mkdir(os.path.join(tree, d))
        for rel in sorted(files):
            src, dst = os.path.join(a.source, rel), os.path.join(tree, rel)
            fd = os.open(src, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
            with os.fdopen(fd, "rb") as fi, open(dst, "xb") as fo:
                shutil.copyfileobj(fi, fo)
            os.chmod(dst, stat.S_IMODE(os.lstat(src).st_mode) & 0o755)
        # 5. verify the staged copy exactly (not just the source) and pin its identity
        rep = T.check_tree(tree, files, dirs)
        if not rep["ok"]: fail("staged copy is not exactly the manifest", report=rep)
        pinned = ident(tree)
        # 6. just before publication: the pinned tree must still be the verified one; then ONE exclusive rename, no placeholder
        rep = T.check_tree(tree, files, dirs)
        if not rep["ok"]: fail("staged copy changed before publication; nothing published", report=rep)
        if ident(tree) != pinned: fail("staged tree was replaced before publication; nothing published")
        cause = None
        try: rename_excl(tree, dest)
        except BaseException as e:
            try: ours = ident(dest) == pinned and not os.path.lexists(tree)  # did the rename happen right before the interruption?
            except OSError: ours = False
            if not ours:
                if isinstance(e, OSError) and e.errno == errno.EEXIST: fail("destination appeared before publication; left untouched", dest=dest)
                if isinstance(e, OSError): fail("publication failed; nothing was created at the destination: %s" % e)
                raise
            cause = e
        # 7. from here on this run owns a published tree: any failure below goes to quarantine, with the primary cause kept
        if cause is None:
            try:
                if ident(dest) != pinned: raise PostPublicationFailure("the published destination is not the tree verified before publication; nothing was changed in it")
                make_read_only(dest)  # defence in depth
                if ident(dest) != pinned: raise PostPublicationFailure("destination changed while being finalized")
                rep = T.check_tree(dest, files, dirs)
                if not rep["ok"]: raise PostPublicationFailure("published tree failed verification", rep)
                if ident(dest) != pinned: raise PostPublicationFailure("destination changed after verification")
            except BaseException as e:  # includes KeyboardInterrupt: a published tree must never stay unverified
                cause = e
        if cause is not None:
            q = quarantine(dest, parent, pinned)
            extra = dict(primary_cause=describe(cause), published_path=dest, quarantine=q)
            if isinstance(cause, PostPublicationFailure) and cause.report is not None: extra["report"] = cause.report
            if q["ok"]: fail("post-publication failure; the published tree was moved aside, not deleted", moved_to=q["moved_to"], **extra)
            fail("post-publication failure AND the quarantine failed; the path in remaining_path is not verified: keep every entry that "
                 "points to it disabled and handle it with the operator", remaining_path=dest, **extra)
    finally:
        try:
            if os.path.lexists(staging):
                if ident(staging) == staging_ident: rm_own(staging)
                else: print("warning: staging path was replaced by somebody else; left untouched: %s" % staging, file=sys.stderr)
        except OSError as e: print("warning: staging not fully removed: %s (%s)" % (staging, e), file=sys.stderr)
    print(json.dumps(dict(installed=True, dest=dest, manifest_sha256=T.sha256_bytes(data), files=len(files), dirs=len(dirs) + 1,
                          next="verify protection from each agent route: see tools/verify-launcher-protection.py"), indent=1))

def entry():
    old = {sig: signal.signal(sig, _on_signal) for sig in (signal.SIGTERM, signal.SIGHUP)}
    try: main()
    except SystemExit: raise
    except KeyboardInterrupt as e: fail("interrupted before publication; nothing was published (%s)" % describe(e))
    except Exception as e: fail("unexpected error: %r" % (e,))
    finally:
        for sig, h in old.items(): signal.signal(sig, h)

if __name__ == "__main__":
    entry()
