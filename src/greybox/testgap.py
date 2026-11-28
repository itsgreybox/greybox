"""
greybox - test-gap finder (static, name-based).

Answers one narrow question: "for each file greybox scored, can we find a
test that appears to cover it?"

HONESTY NOTE, stated plainly because this is easy to overclaim:
this is NOT code coverage. It never runs your tests and never measures
which lines execute. It only looks at file names, and (for Python/JS/Go
etc.) whether a test file mentions the module's name. A test can exist and
test nothing useful; a file can be well covered by a test this tool fails
to link. Treat "No test found" as "worth checking", not as proof.

Statuses, strongest to weakest evidence:
  name_match  - a test file's name contains the module name (test_foo.py,
                foo_test.go, foo.spec.js, FooTest.java ...)
  referenced  - a test file's text mentions the module name as a whole word
  none        - neither of the above found
"""
import os
import re

TEST_DIR_NAMES = {"test", "tests", "__tests__", "spec", "specs", "testing"}
SKIP_DIRS = {"node_modules", ".git", "vendor", "__pycache__", "target", "build", "dist"}
SOURCE_EXTS = (".py", ".java", ".js", ".jsx", ".ts", ".tsx", ".cs", ".cbl", ".cob", ".go")

_TEST_FILE_PATTERNS = [
    re.compile(r"^test_.+\.py$", re.I),
    re.compile(r".+_test\.(py|go)$", re.I),
    re.compile(r".+\.(test|spec)\.(js|jsx|ts|tsx)$", re.I),
    re.compile(r".+(Test|Tests|IT)\.(java|cs)$"),
    re.compile(r"^Test.+\.(java|cs)$"),
]


def _normalize(text):
    """lower-case, letters and digits only - so FooBar, foo_bar and foo-bar match."""
    return re.sub(r"[^a-z0-9]", "", text.lower())


def is_test_path(rel_path):
    """True if this path looks like a test file, by name or by folder."""
    parts = rel_path.replace("\\", "/").split("/")
    fname = parts[-1]
    if any(p.lower() in TEST_DIR_NAMES for p in parts[:-1]):
        return fname.lower().endswith(SOURCE_EXTS)
    return any(p.match(fname) for p in _TEST_FILE_PATTERNS)


def find_test_files(directory):
    """Return [(relative_path, absolute_path)] for every test-looking file."""
    found = []
    for root, dirs, files in os.walk(directory):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for fname in files:
            full = os.path.join(root, fname)
            rel = os.path.relpath(full, directory).replace(os.sep, "/")
            if is_test_path(rel):
                found.append((rel, full))
    return sorted(found)


def _strip_test_words(stem):
    """test_billing_engine -> billing_engine ; BillingEngineTest -> BillingEngine"""
    stem = re.sub(r"^test[_\-.]?", "", stem, flags=re.I)
    stem = re.sub(r"[_\-.]?(tests?|spec|it)$", "", stem, flags=re.I)
    return stem


def build_test_index(directory):
    """Read every test file once. Returns a list of dicts with the
    normalized name-without-test-words and the lower-cased text."""
    index = []
    for rel, full in find_test_files(directory):
        stem = os.path.splitext(os.path.basename(rel))[0]
        # foo.test.js has a second extension left over in the stem
        stem = re.sub(r"\.(test|spec)$", "", stem, flags=re.I)
        try:
            with open(full, errors="ignore") as f:
                text = f.read()
        except OSError:
            text = ""
        index.append({"path": rel, "name": _normalize(_strip_test_words(stem)), "text": text})
    return index


def coverage_for(module_name, test_index):
    """Return {"status": name_match|referenced|none, "test_files": [paths]}."""
    key = _normalize(module_name)
    if not key:
        return {"status": "none", "test_files": []}
    by_name = [t["path"] for t in test_index if t["name"] == key]
    if by_name:
        return {"status": "name_match", "test_files": by_name}
    word = re.compile(r"(?<![A-Za-z0-9_])" + re.escape(module_name) + r"(?![A-Za-z0-9_])")
    by_ref = [t["path"] for t in test_index if word.search(t["text"])]
    if by_ref:
        return {"status": "referenced", "test_files": by_ref}
    return {"status": "none", "test_files": []}


def build_test_coverage(directory, module_paths):
    """module_paths: {module_name: path}. Test files themselves are not
    scored as needing tests. Returns {module_name: {...} or None}.
    None means the module is itself a test file (skipped)."""
    index = build_test_index(directory)
    result = {}
    for name, path in module_paths.items():
        rel = os.path.relpath(path, directory).replace(os.sep, "/")
        if is_test_path(rel):
            result[name] = None
        else:
            result[name] = coverage_for(name, index)
    return result


def risky_and_untested(modules, threshold=70):
    """modules: [{"module", "confidence", "tests": {...}|None}] -> the
    files that are below the confidence threshold AND have no test found,
    riskiest first. Same risk bands as the rest of greybox (<70 = not Low)."""
    rows = [
        m for m in modules
        if m.get("tests") is not None
        and m["tests"]["status"] == "none"
        and m["confidence"] < threshold
    ]
    return sorted(rows, key=lambda m: m["confidence"])
