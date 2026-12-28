"""Independent boundary, oracle, and regression tests merged from Anti round 1.

Updated on top of Devin PR #12 (7d9e87a):
- Former bug tests from round 1 (0cc539e) are now passing regression guards.
- Adds River round 2 href="{url}" -> {url} guard tests and expected_steps ValueError checks.
"""
from __future__ import annotations

import copy
from enum import IntEnum

import pytest

from learning_gates.coverage import generate_scenarios, validate_scenarios
from learning_gates.json_guard import (
    has_cycle,
    loads_strict,
    placeholders_preserved,
    validate_id,
)
from learning_gates.manifest import generate_manifest, validate_manifest
from learning_gates.p2_math import (
    WORKED_EXAMPLE,
    expected_steps,
    validate_worked_example,
)


class _GradeEnum(IntEnum):
    THREE = 3


class _EvilStr(str):
    def __eq__(self, other: object) -> bool:
        return True

    def __ne__(self, other: object) -> bool:
        return False

    def __hash__(self) -> int:
        return hash("unverified")


def _fresh_manifest() -> list[dict]:
    return copy.deepcopy(generate_manifest())


def _fresh_example() -> dict:
    return copy.deepcopy(WORKED_EXAMPLE)


def _fresh_scenarios() -> list[dict]:
    return copy.deepcopy(generate_scenarios())


def _has(errs: list[str], needle: str) -> bool:
    return any(needle in e for e in errs)


# =====================================================================
# Independent boundary & oracle checks (carried forward from 0cc539e)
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
    assert _has(validate_manifest(records), "record[0] must be a dict")


def test_manifest_evil_str_subclass_rejected():
    records = _fresh_manifest()
    records[0]["rights_status"] = _EvilStr("verified")
    errs = validate_manifest(records)
    assert _has(errs, "rights_status")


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


def test_p2_carry_and_sum_grid_oracle():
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
            steps = expected_steps(a, b)
            assert steps[-1] == f"Kết quả: {a} + {b} = {a + b}.", (a, b)
            carries = sum("nhớ 1" in line.lower() for line in steps)
            assert carries == oracle_carries(a, b), (a, b, steps)


@pytest.mark.parametrize("bad", [
    99, 1000, True, False, 456.0, "456", -456, [], {}, None,
    pytest.param(10**5000, id="huge-int"),
])
def test_p2_expected_steps_out_of_domain_raises_value_error(bad):
    with pytest.raises(ValueError, match="operands must be int 100..999"):
        expected_steps(bad, 278)
    with pytest.raises(ValueError, match="operands must be int 100..999"):
        expected_steps(456, bad)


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
    assert _has(errs2, "grade must be 3")
    assert _has(errs2, "result must be 734")
    assert _has(errs2, "carry_count must be 2")
    assert _has(errs2, "steps must be list[str]")


def test_p2_rejects_extra_isolation_flags_on_strict_schema():
    data = _fresh_example()
    data["pilot"] = True
    assert _has(validate_worked_example(data), "extra fields")


def test_p2_evil_str_subclass_rejected():
    data = _fresh_example()
    data["subject"] = _EvilStr("physics")
    data["objective_id"] = _EvilStr("obj-evil")
    errs = validate_worked_example(data)
    assert _has(errs, "subject")
    assert _has(errs, "objective_id")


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


def test_coverage_evil_str_subclass_rejected():
    items = _fresh_scenarios()
    items[0]["rights_status"] = _EvilStr("verified")
    items[0]["expected_action"] = _EvilStr("hacked")
    errs = validate_scenarios(items)
    assert _has(errs, "rights_status")
    assert _has(errs, "expected_action")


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
# Regression guards for round-1 defects (fixed in Devin PR #12 7d9e87a)
# =====================================================================

def test_reg_manifest_trailing_newline_rejected():
    """Previously bypassed in River v1; Devin PR #12 rejects via fullmatch."""
    records = _fresh_manifest()
    records[0]["id"] = "g03-001\n"
    records[0]["objective_id"] = "obj-g03-001\n"
    for r in records:
        r["dependencies"] = [
            "g03-001\n" if d == "g03-001" else d for d in r["dependencies"]
        ]
    errs = validate_manifest(records)
    assert errs


def test_reg_manifest_long_chain_no_recursion_error():
    """Previously RecursionError in River v1; Devin PR #12 uses TopologicalSorter."""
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
def test_reg_loads_strict_float_overflow_and_large_float(payload: str):
    """Previously bypassed in River v1; Devin PR #12 rejects via parse_float."""
    with pytest.raises(ValueError):
        loads_strict(payload)


def test_reg_has_cycle_deep_nesting_no_recursion_error():
    """Previously RecursionError in River v1; Devin PR #12 uses iterative DFS."""
    deep: list = []
    cur = deep
    for _ in range(1500):
        nxt: list = []
        cur.append(nxt)
        cur = nxt
    assert has_cycle(deep) is False


def test_reg_placeholders_closing_html_tag_dropped():
    before = "Xin chào {name}, {{title}} <b>$x+1$</b>"
    after = "Hello {name}, {{title}} <b>$x+1$"
    assert placeholders_preserved(before, after) is False


def test_reg_placeholders_latex_braces_swapped():
    before = r"Tính $\frac{a}{b}$"
    after = r"Compute $\frac{b}{a}$"
    assert placeholders_preserved(before, after) is False


def test_reg_placeholders_html_attr_swapped():
    before = "<span class='{cls}'>{x}</span>"
    after = "<span class='{x}'>{cls}</span>"
    assert placeholders_preserved(before, after) is False


def test_reg_placeholders_nul_sentinel_collision():
    before = r"$\frac{a}{b}$"
    after = "{a} {b} $\\frac\x00\x00$"
    assert placeholders_preserved(before, after) is False


# =====================================================================
# Round-2 River href placeholder case (fixed on merged branch)
# =====================================================================

def test_river_r2_href_placeholder_quotes_removed():
    """Standalone href=\"{url}\" -> {url} must return False."""
    assert placeholders_preserved('href="{url}"', "{url}") is False
    assert placeholders_preserved('href="{url}"', "href={url}") is False
    assert placeholders_preserved("href='{url}'", "{url}") is False
    assert placeholders_preserved('href="{url}"', "href='{url}'") is False
    assert placeholders_preserved('href="{{url}}"', "{{url}}") is False
    assert placeholders_preserved('href="https://example.com/{id}"', "href=https://example.com/{id}") is False
    assert placeholders_preserved('href="{url}"', 'Xem href="{url}" nhé') is True


def test_placeholders_exact_count_and_order():
    """Token sequence must match exactly in both multiplicity and order."""
    assert placeholders_preserved("{name}", "{name} {name}") is False
    assert placeholders_preserved("{name} {name}", "{name}") is False
    assert placeholders_preserved("{a}", "{a} {b}") is False
    assert placeholders_preserved("{a} {b}", "{b} {a}") is False
    assert placeholders_preserved("Chào {name}", "Hello {name}") is True
    assert placeholders_preserved(
        "<b>{a}</b> và <i>{b}</i>",
        "<b>{a}</b> and <i>{b}</i>",
    ) is True
    assert placeholders_preserved(
        "<b>{a}</b> và <i>{b}</i>",
        "<i>{b}</i> and <b>{a}</b>",
    ) is False


# =====================================================================
# Round-3 Devin/Muse BLOCK fixes: href >, unbalanced {}/$, BadKey
# =====================================================================

def test_json_guard_devin_r3_cases():
    assert placeholders_preserved('href="a>b/{url}"', "{url}") is False
    assert placeholders_preserved("href='a>b/{url}'", "{url}") is False
    assert placeholders_preserved('href="a>b/{url}"', 'See href="a>b/{url}"') is True
    assert placeholders_preserved("{name}", "{name} {{name}") is False
    assert placeholders_preserved("{{name}", "{{name}") is False
    assert placeholders_preserved("{name}}", "{name}}") is False
    assert placeholders_preserved("} {name}", "} {name}") is False
    assert placeholders_preserved("$x+1$", "$$x+1$") is False
    assert placeholders_preserved("$x$", "$x$$") is False
    assert placeholders_preserved("$$x+1$$", "Compute $$x+1$$") is True
    assert placeholders_preserved("$$x+1$$", "$x+1$") is False


def test_validators_bad_key_no_crash():
    """Hostile str-subclass keys whose __eq__/__ne__ raise RuntimeError must not crash."""
    class BadKey(str):
        def __hash__(self) -> int:
            return hash(self._collide)

        def __eq__(self, other: object) -> bool:
            raise RuntimeError("boom eq")

        def __ne__(self, other: object) -> bool:
            raise RuntimeError("boom ne")

    def make_bad_key(label: str, collide: str) -> BadKey:
        k = BadKey(label)
        k._collide = collide
        return k

    m_row = {make_bad_key("id", "id"): "g03-001", make_bad_key("grade", "grade"): 3}
    m_errs = validate_manifest([m_row])
    assert _has(m_errs, "extra fields")
    assert _has(m_errs, "missing fields")

    c_row = {make_bad_key("id", "id"): "sc-g03-correct", make_bad_key("type", "type"): "correct"}
    c_errs = validate_scenarios([c_row])
    assert _has(c_errs, "extra fields")
    assert _has(c_errs, "missing fields")

    p_row = {make_bad_key("grade", "grade"): 3, make_bad_key("operands", "operands"): [456, 278]}
    p_errs = validate_worked_example(p_row)
    assert _has(p_errs, "extra fields")
    assert _has(p_errs, "missing fields")

    # Also test BadKey colliding on a field of an otherwise complete row
    m_full = generate_manifest()[0]
    del m_full["subject"]
    m_full[make_bad_key("subject", "subject")] = "math"
    assert _has(validate_manifest([m_full]), "extra fields")
    assert _has(validate_manifest([m_full]), "missing fields")

    c_full = generate_scenarios()[0]
    del c_full["pilot"]
    c_full[make_bad_key("pilot", "pilot")] = False
    assert _has(validate_scenarios([c_full]), "extra fields")
    assert _has(validate_scenarios([c_full]), "missing fields")

    p_full = _fresh_example()
    del p_full["result"]
    p_full[make_bad_key("result", "result")] = 734
    assert _has(validate_worked_example(p_full), "extra fields")
    assert _has(validate_worked_example(p_full), "missing fields")


# =====================================================================
# Round-4 Devin BLOCK v2: href </\n, inner {}/$, metaclass __eq__
# =====================================================================

def test_json_guard_devin_block_r2_tokens():
    assert placeholders_preserved('href="a<b/{url}"', "{url}") is False
    assert placeholders_preserved('href="a\nb/{url}"', "{url}") is False
    assert placeholders_preserved("href='a<b/{url}'", "{url}") is False
    assert placeholders_preserved("href='a\nb/{url}'", "{url}") is False
    assert placeholders_preserved('href="a<b/{url}"', 'See href="a<b/{url}"') is True
    assert placeholders_preserved('href="a\nb/{url}"', 'See href="a\nb/{url}"') is True
    assert placeholders_preserved('<a href="a<b/{url}">x</a>', "{url}") is False
    assert placeholders_preserved('<a href="a\nb/{url}">x</a>', "{url}") is False
    assert placeholders_preserved("$x{y$", "$x{y$") is False
    assert placeholders_preserved("${x$", "${x$") is False
    assert placeholders_preserved("$x}$", "$x}$") is False
    assert placeholders_preserved("$$x{y$$", "$$x{y$$") is False
    assert placeholders_preserved('<a href="{url">', '<a href="{url">') is False
    assert placeholders_preserved('<a href="{url">x">', '<a href="{url">x">') is False
    assert placeholders_preserved("{na{me}}", "{na{me}}") is False
    assert placeholders_preserved('<b title="{na{me}}"></b>', '<b title="{na{me}}"></b>') is False


def test_has_cycle_hostile_metaclass_and_stdlib_dicts():
    from collections import OrderedDict, defaultdict

    class EvilMeta(type):
        def __eq__(cls, other: object) -> bool:
            raise RuntimeError("metaclass eq boom")

        def __ne__(cls, other: object) -> bool:
            raise RuntimeError("metaclass ne boom")

    class Evil(metaclass=EvilMeta):
        pass

    assert has_cycle(Evil()) is False
    assert has_cycle([Evil(), {"a": Evil()}]) is False

    loop: list = []
    loop.append(Evil())
    loop.append(loop)
    assert has_cycle(loop) is True

    dd: defaultdict = defaultdict(list)
    dd["self"] = dd
    assert has_cycle(dd) is True

    od: OrderedDict = OrderedDict()
    od["self"] = od
    assert has_cycle(od) is True
