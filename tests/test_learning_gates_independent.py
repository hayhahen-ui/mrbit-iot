"""Independent boundary, oracle, and counterexample tests for learning_gates.

Author: Anti (integration + independent audit)
River's 5 original bundle files are kept unmodified for SHA-256 provenance.
Failing tests here correspond to confirmed defects blocking merge until fixed.
"""
from __future__ import annotations

import copy
from enum import IntEnum

import pytest

from learning_gates.coverage import (
    generate_scenarios,
    validate_scenarios,
)
from learning_gates.json_guard import (
    has_cycle,
    loads_strict,
    placeholders_preserved,
    validate_id,
)
from learning_gates.manifest import generate_manifest, validate_manifest
from learning_gates.p2_math import (
    WORKED_EXAMPLE,
    _carry_count,
    expected_steps,
    validate_worked_example,
)


class _GradeEnum(IntEnum):
    THREE = 3


def _fresh_manifest() -> list[dict]:
    return copy.deepcopy(generate_manifest())


def _fresh_example() -> dict:
    return copy.deepcopy(WORKED_EXAMPLE)


def _fresh_scenarios() -> list[dict]:
    return copy.deepcopy(generate_scenarios())


def _has(errs: list[str], needle: str) -> bool:
    return any(needle in e for e in errs)


# =====================================================================
# Passing independent boundary & oracle checks
# =====================================================================

def test_manifest_all_134_isolated():
    records = _fresh_manifest()
    assert len(records) == 134
    for r in records:
        assert r["rights_status"] == "unverified"
        assert r["publishable"] is False
        assert r["pilot"] is False


def test_manifest_rejects_bool_and_int_subclass_grade():
    records = _fresh_manifest()
    records[0]["grade"] = True
    records[1]["grade"] = _GradeEnum.THREE
    errs = validate_manifest(records)
    assert _has(errs, "record[0] grade must be int 3..12")
    assert _has(errs, "record[1] grade must be int 3..12")


def test_manifest_rejects_duplicate_dep_and_self_dep():
    records = _fresh_manifest()
    records[1]["dependencies"] = ["g03-001", "g03-001", "g03-002"]
    errs = validate_manifest(records)
    assert _has(errs, "duplicate dependency")
    assert _has(errs, "self dependency")
    assert _has(errs, "cycle")


def test_manifest_3node_cycle_same_grade():
    records = _fresh_manifest()
    # Create g03-002 -> g03-004 -> g03-003 -> g03-002 (same grade, no higher-grade error)
    records[1]["dependencies"] = ["g03-004"]
    records[2]["dependencies"] = ["g03-002"]
    records[3]["dependencies"] = ["g03-003"]
    errs = validate_manifest(records)
    assert _has(errs, "dependency cycle detected")


def test_manifest_rejects_dict_and_list_subclasses():
    class MyList(list):
        pass

    class MyDict(dict):
        pass

    assert validate_manifest(MyList(_fresh_manifest()))
    records = _fresh_manifest()
    records[0] = MyDict(records[0])
    assert _has(validate_manifest(records), "record[0] must be dict")


def test_p2_oracle_boundary_sums():
    assert expected_steps(100, 100) == [
        "Hàng đơn vị: 0 + 0 = 0, viết 0.",
        "Hàng chục: 0 + 0 = 0, viết 0.",
        "Hàng trăm: 1 + 1 = 2, viết 2.",
        "Kết quả: 100 + 100 = 200.",
    ]
    assert expected_steps(500, 500) == [
        "Hàng đơn vị: 0 + 0 = 0, viết 0.",
        "Hàng chục: 0 + 0 = 0, viết 0.",
        "Hàng trăm: 5 + 5 = 10, viết 0. Nhớ 1 sang hàng nghìn.",
        "Hàng nghìn: viết 1.",
        "Kết quả: 500 + 500 = 1000.",
    ]
    assert expected_steps(999, 999) == [
        "Hàng đơn vị: 9 + 9 = 18, viết 8, nhớ 1.",
        "Hàng chục: 9 + 9 + 1 = 19, viết 9, nhớ 1.",
        "Hàng trăm: 9 + 9 + 1 = 19, viết 9. Nhớ 1 sang hàng nghìn.",
        "Hàng nghìn: viết 1.",
        "Kết quả: 999 + 999 = 1998.",
    ]


def test_p2_carry_count_grid_oracle():
    def oracle_carries(a: int, b: int) -> int:
        c = 0
        carry = 0
        for _ in range(3):
            s = (a % 10) + (b % 10) + carry
            carry = 1 if s >= 10 else 0
            c += carry
            a //= 10
            b //= 10
        return c

    pts = [100, 105, 109, 150, 199, 278, 455, 456, 500, 545, 721, 900, 990, 999]
    for a in pts:
        for b in pts:
            assert _carry_count(a, b) == oracle_carries(a, b), (a, b)


def test_p2_rejects_swapped_operands_and_bool_fields():
    data = _fresh_example()
    data["operands"] = [278, 456]
    data["steps"] = expected_steps(278, 456)
    errs = validate_worked_example(data)
    assert _has(errs, "unique worked example")

    data2 = _fresh_example()
    data2["grade"] = True
    data2["result"] = True
    data2["carry_count"] = True
    data2["steps"] = [123]
    errs2 = validate_worked_example(data2)
    assert _has(errs2, "grade must be int 3")
    assert _has(errs2, "result must be int")
    assert _has(errs2, "carry_count must be int")
    assert _has(errs2, "steps must be list[str]")


def test_p2_rejects_extra_isolation_flags_on_strict_schema():
    data = _fresh_example()
    data["pilot"] = True
    assert _has(validate_worked_example(data), "extra fields")


def test_coverage_all_50_isolated_and_empty_list_errors():
    items = _fresh_scenarios()
    assert len(items) == 50
    for item in items:
        assert item["rights_status"] == "unverified"
        assert item["publishable"] is False
        assert item["pilot"] is False

    errs = validate_scenarios([])
    assert _has(errs, "scenario count must be 50, got 0")
    assert sum(1 for e in errs if e.startswith("missing cell:")) == 50


def test_coverage_rejects_bool_grade_and_swapped_ids():
    items = _fresh_scenarios()
    items[0]["id"], items[1]["id"] = items[1]["id"], items[0]["id"]
    items[2]["grade"] = True
    errs = validate_scenarios(items)
    assert _has(errs, "item[0] id mismatch")
    assert _has(errs, "item[1] id mismatch")
    assert _has(errs, "item[2] grade must be int 3..12")


def test_json_guard_loads_strict_unicode_dup_and_int_bounds():
    with pytest.raises(ValueError, match="duplicate key"):
        loads_strict('{"a": 1, "\\u0061": 2}')
    assert loads_strict('{"hi": 999999999, "lo": -999999999}') == {
        "hi": 999999999,
        "lo": -999999999,
    }


@pytest.mark.parametrize("value,want", [
    ("a" + "b" * 63, True),
    ("a" + "b" * 64, False),
    ("\nabc", False),
    ("abc\r\n", False),
    ("abc-_", True),
    ("_abc", False),
    ("-abc", False),
])
def test_json_guard_validate_id_boundaries(value: str, want: bool):
    assert validate_id(value) is want


def test_json_guard_has_cycle_3node_and_tuple_wrapper():
    a, b, c = {}, {}, {}
    a["next"] = b
    b["next"] = c
    c["next"] = a
    assert has_cycle(a) is True

    lst: list = []
    lst.append((lst,))
    assert has_cycle(lst) is True


def test_json_guard_placeholders_multiplicity_and_brace_change():
    assert placeholders_preserved("{x} và {x}", "{x} and") is False
    assert placeholders_preserved("{x} và {x}", "{x} and {x}") is True
    assert placeholders_preserved("{a}", "{{a}}") is False
    assert placeholders_preserved("{{a}}", "{a}") is False
    assert placeholders_preserved("Tính $x+1$", "Compute $x+2$") is False
    assert placeholders_preserved("A <br/> B", "A B") is False


# =====================================================================
# Confirmed defects (counterexamples) — BLOCK merge until resolved
# =====================================================================

def test_bug_manifest_trailing_newline_bypass():
    """$ regex in manifest.py accepts a trailing newline in id/objective_id/dep."""
    records = _fresh_manifest()
    records[0]["id"] = "g03-001\n"
    records[0]["objective_id"] = "obj-g03-001\n"
    for r in records:
        r["dependencies"] = [
            "g03-001\n" if d == "g03-001" else d for d in r["dependencies"]
        ]
    errs = validate_manifest(records)
    assert errs, "validate_manifest silently accepted trailing newline in id/objective_id/dependencies"


def test_bug_manifest_recursion_error_on_long_chain():
    """Recursive _cycle crashes with RecursionError on >1000 chained records."""
    big = []
    for i in range(2500):
        g = 3 + (i // 1000)
        rid = f"g{g:02d}-{i % 1000:03d}"
        deps = [big[-1]["id"]] if big else []
        big.append({
            "id": rid,
            "grade": g,
            "subject": "math",
            "objective_id": f"obj-{rid}",
            "dependencies": deps,
            "rights_status": "unverified",
            "publishable": False,
            "pilot": False,
        })
    errs = validate_manifest(big)
    assert _has(errs, "record count must be 134")


@pytest.mark.parametrize("payload", [
    '{"a": 1e309}',
    '{"a": -1e309}',
    '{"a": 1e100}',
    '{"a": 1000000000.0}',
    '{"a": 1e9}',
])
def test_bug_loads_strict_float_overflow_and_large_float(payload: str):
    """loads_strict lacks parse_float, allowing inf/-inf and >=1e9 floats."""
    with pytest.raises(ValueError):
        loads_strict(payload)


def test_bug_has_cycle_deep_nesting_no_recursion_error():
    """Recursive has_cycle crashes with RecursionError on deep non-cyclic nesting."""
    deep: list = []
    cur = deep
    for _ in range(1500):
        nxt: list = []
        cur.append(nxt)
        cur = nxt
    assert has_cycle(deep) is False


def test_bug_placeholders_closing_html_tag_dropped():
    """_HTML_RE misses closing tags like </b>, </a>, </span>."""
    before = "Xin chào {name}, {{title}} <b>$x+1$</b>"
    after = "Hello {name}, {{title}} <b>$x+1$"
    assert placeholders_preserved(before, after) is False


def test_bug_placeholders_latex_braces_swapped():
    """_SINGLE_RE consumes {a}/{b} before _FORMULA_RE, allowing swapped fraction terms."""
    before = r"Tính $\frac{a}{b}$"
    after = r"Compute $\frac{b}{a}$"
    assert placeholders_preserved(before, after) is False


def test_bug_placeholders_html_attr_swapped():
    """_SINGLE_RE runs before _HTML_RE, allowing swapped placeholder inside attribute."""
    before = "<span class='{cls}'>{x}</span>"
    after = "<span class='{x}'>{cls}</span>"
    assert placeholders_preserved(before, after) is False


def test_bug_placeholders_nul_sentinel_collision():
    """Internal \\x00 replacement sentinel lets forged NUL text pass."""
    before = r"$\frac{a}{b}$"
    after = "{a} {b} $\\frac\x00\x00$"
    assert placeholders_preserved(before, after) is False
