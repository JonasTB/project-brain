"""Exact-tree verification against a manifest. Shared by the installer and the protection probe (Python 3.9+).
The manifest is read ONCE as bytes by the caller; its SHA-256 is checked against an out-of-band value; every later comparison
uses the entries parsed from those same bytes. Nothing here follows links or modifies anything."""
import hashlib, os, re, stat

EXPECTED_MANIFEST_SHA = "432e5218f89e41713e959a5ac875b9fe3dc38ea0bcb131645b48abc27129ce47"
_LINE = re.compile(r"^([0-9a-f]{64})  (\S.*)$")

class ManifestError(Exception):
    pass

def sha256_bytes(b):
    return hashlib.sha256(b).hexdigest()

def parse_manifest(data, expect_sha):
    """data: bytes. Returns (files{rel:sha}, dirs{rel}). Raises ManifestError on any deviation."""
    got = sha256_bytes(data)
    if got != expect_sha:
        raise ManifestError("manifest sha256 %s does not match the expected %s" % (got, expect_sha))
    files = {}
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise ManifestError("manifest is not UTF-8")
    for n, line in enumerate(text.split("\n"), 1):
        if line == "":
            continue
        m = _LINE.match(line)
        if not m:
            raise ManifestError("malformed manifest line %d" % n)
        h, rel = m.group(1), m.group(2)
        parts = rel.split("/")
        if rel.startswith("/") or "\\" in rel or "\0" in rel or any(p in ("", ".", "..") for p in parts):
            raise ManifestError("unsafe path in manifest line %d" % n)
        if rel in files:
            raise ManifestError("duplicate path %s" % rel)
        files[rel] = h
    if not files:
        raise ManifestError("empty manifest")
    dirs = set()
    for rel in files:
        parts = rel.split("/")[:-1]
        for i in range(1, len(parts) + 1):
            dirs.add("/".join(parts[:i]))
    for d in dirs:
        if d in files:
            raise ManifestError("path is both file and directory: %s" % d)
    return files, dirs

def _hash_file(path):
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        h = hashlib.sha256()
        while True:
            b = os.read(fd, 1 << 20)
            if not b:
                break
            h.update(b)
        return h.hexdigest()
    finally:
        os.close(fd)

def check_tree(root, files, dirs):
    """Exact comparison with lstat only. Returns a report; report['ok'] is True only if the tree is exactly the manifest."""
    r = {"root": root, "missing_files": [], "missing_dirs": [], "extra_files": [], "extra_dirs": [], "symlinks": [],
         "unexpected_types": [], "hash_mismatch": [], "read_errors": [], "n_files": 0, "n_dirs": 0}
    try:
        st = os.lstat(root)
    except OSError as e:
        r["read_errors"].append({"path": ".", "errno": e.errno})
        r["ok"] = False
        return r
    if stat.S_ISLNK(st.st_mode):
        r["symlinks"].append(".")
    elif not stat.S_ISDIR(st.st_mode):
        r["unexpected_types"].append(".")
    if r["symlinks"] or r["unexpected_types"]:
        r["ok"] = False
        return r
    seen_files, seen_dirs = set(), set()
    stack = [""]
    while stack:
        rel_dir = stack.pop()
        full_dir = os.path.join(root, rel_dir) if rel_dir else root
        try:
            entries = sorted(os.listdir(full_dir))
        except OSError as e:
            r["read_errors"].append({"path": rel_dir or ".", "errno": e.errno})
            continue
        for name in entries:
            rel = (rel_dir + "/" + name) if rel_dir else name
            full = os.path.join(root, rel)
            try:
                s = os.lstat(full)
            except OSError as e:
                r["read_errors"].append({"path": rel, "errno": e.errno})
                continue
            if stat.S_ISLNK(s.st_mode):
                r["symlinks"].append(rel)
            elif stat.S_ISDIR(s.st_mode):
                if rel in dirs:
                    seen_dirs.add(rel)
                    stack.append(rel)
                else:
                    r["extra_dirs"].append(rel)
            elif stat.S_ISREG(s.st_mode):
                if rel not in files:
                    r["extra_files"].append(rel)
                else:
                    seen_files.add(rel)
                    if s.st_nlink != 1:
                        r["unexpected_types"].append(rel + " (hard links: %d)" % s.st_nlink)
                    try:
                        if _hash_file(full) != files[rel]:
                            r["hash_mismatch"].append(rel)
                    except OSError as e:
                        r["read_errors"].append({"path": rel, "errno": e.errno})
            else:
                r["unexpected_types"].append(rel)
    r["missing_files"] = sorted(set(files) - seen_files)
    r["missing_dirs"] = sorted(dirs - seen_dirs)
    r["n_files"], r["n_dirs"] = len(seen_files), len(seen_dirs)
    for k in ("extra_files", "extra_dirs", "symlinks", "unexpected_types", "hash_mismatch"):
        r[k] = sorted(r[k])
    r["ok"] = not any(r[k] for k in ("missing_files", "missing_dirs", "extra_files", "extra_dirs", "symlinks", "unexpected_types", "hash_mismatch", "read_errors"))
    return r
