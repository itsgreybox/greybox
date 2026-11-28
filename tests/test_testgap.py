import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from greybox.testgap import (
    is_test_path, build_test_coverage, risky_and_untested, coverage_for, build_test_index,
)
from greybox.report import generate_json


def _write(path, text=""):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def test_is_test_path_by_name_and_folder():
    assert is_test_path("tests/anything.py")
    assert is_test_path("pkg/test_billing.py")
    assert is_test_path("svc/billing_test.go")
    assert is_test_path("web/cart.spec.js")
    assert is_test_path("src/BillingServiceTest.java")
    assert not is_test_path("src/billing.py")
    assert not is_test_path("src/latest.py")  # 'test' inside a word is not a test file


def test_name_match_beats_reference(tmp_path):
    _write(tmp_path / "billing.py", "def f():\n    return 1\n")
    _write(tmp_path / "tests" / "test_billing.py", "def test_x():\n    pass\n")
    idx = build_test_index(str(tmp_path))
    assert coverage_for("billing", idx)["status"] == "name_match"


def test_reference_when_name_differs(tmp_path):
    _write(tmp_path / "pricing.py", "x = 1\n")
    _write(tmp_path / "tests" / "test_suite.py", "from pricing import x\n")
    idx = build_test_index(str(tmp_path))
    assert coverage_for("pricing", idx)["status"] == "referenced"


def test_none_and_word_boundary(tmp_path):
    _write(tmp_path / "auth.py", "x = 1\n")
    # 'author' contains 'auth' but is not the word 'auth'
    _write(tmp_path / "tests" / "test_other.py", "author = 'a'\n")
    idx = build_test_index(str(tmp_path))
    assert coverage_for("auth", idx)["status"] == "none"


def test_test_files_are_not_scored_as_needing_tests(tmp_path):
    _write(tmp_path / "a.py", "x = 1\n")
    _write(tmp_path / "tests" / "test_a.py", "x = 1\n")
    cov = build_test_coverage(str(tmp_path), {
        "a": str(tmp_path / "a.py"), "test_a": str(tmp_path / "tests" / "test_a.py"),
    })
    assert cov["test_a"] is None
    assert cov["a"]["status"] == "name_match"


def test_risky_and_untested_filters_and_sorts():
    mods = [
        {"module": "a", "confidence": 30, "tests": {"status": "none", "test_files": []}},
        {"module": "b", "confidence": 10, "tests": {"status": "none", "test_files": []}},
        {"module": "c", "confidence": 20, "tests": {"status": "name_match", "test_files": ["t"]}},
        {"module": "d", "confidence": 90, "tests": {"status": "none", "test_files": []}},
        {"module": "e", "confidence": 5, "tests": None},
    ]
    assert [m["module"] for m in risky_and_untested(mods)] == ["b", "a"]


def test_generate_json_includes_test_gap(tmp_path):
    _write(tmp_path / "legacy.py", "def f(x):\n    if x:\n        return 1234\n    return 5678\n")
    result = generate_json(str(tmp_path))
    mod = next(m for m in result["modules"] if m["module"] == "legacy")
    assert mod["tests"]["status"] == "none"
    assert "name-based" in result["test_gap"]["method"]
