import copy
from collections import Counter

import pytest

from learning_gates.coverage import (
    EXPECTED_ACTION, TYPES, generate_scenarios, validate_scenarios)
from learning_gates.json_guard import (
    has_cycle, loads_strict, placeholders_preserved, validate_id)
from learning_gates.manifest import (
    EXPECTED_COUNTS, generate_manifest, validate_manifest)
from learning_gates.p2_math import (
    WORKED_EXAMPLE, expected_steps, validate_worked_example)


def _has(errs, needle):
    return any(needle in e for e in errs)


def _fresh_manifest():
    return copy.deepcopy(generate_manifest())


def _fresh_example():
    return copy.deepcopy(WORKED_EXAMPLE)


# --- manifest ---
def test_manifest_counts_oracle():
    assert EXPECTED_COUNTS == {3: 11, 4: 12, 5: 12, 6: 12, 7: 12, 8: 12,
                               9: 12, 10: 17, 11: 17, 12: 17}
    records = generate_manifest()
    assert Counter(r["grade"] for r in records) == Counter(EXPECTED_COUNTS)
    assert len(records) == 134


def test_manifest_generated_valid_and_endpoints():
    records = generate_manifest()
    assert validate_manifest(records) == []
    assert records[0] == {
        "id": "g03-001", "grade": 3, "subject": "math",
        "objective_id": "obj-g03-001", "dependencies": [],
        "rights_status": "unverified", "publishable": False, "pilot": False}
    assert records[-1]["id"] == "g12-017"
    assert records[-1]["dependencies"] == ["g12-016"]
    g4_first = next(r for r in records if r["id"] == "g04-001")
    assert g4_first["dependencies"] == ["g03-001"]


def test_manifest_unknown_dependency():
    records = _fresh_manifest()
    records[1]["dependencies"] = ["g03-099"]
    errs = validate_manifest(records)
    assert _has(errs, "unknown dependency")


def test_manifest_higher_grade_dependency():
    records = _fresh_manifest()
    records[0]["dependencies"] = ["g04-001"]
    errs = validate_manifest(records)
    assert _has(errs, "higher-grade dependency")


def test_manifest_cycle():
    records = _fresh_manifest()
    records[0]["dependencies"] = ["g03-002"]
    errs = validate_manifest(records)
    assert _has(errs, "cycle") or _has(errs, "higher-grade")


def test_manifest_duplicate_id():
    records = _fresh_manifest()
    records[1]["id"] = records[0]["id"]
    records[1]["objective_id"] = records[0]["objective_id"]
    errs = validate_manifest(records)
    assert _has(errs, "duplicate id")


def test_manifest_wrong_distribution():
    records = _fresh_manifest()
    records[0]["grade"] = 4
    errs = validate_manifest(records)
    assert _has(errs, "grade 3 count") or _has(errs, "id grade mismatch")


@pytest.mark.parametrize("bad", [
    None, "x", 42, [None], [{"id": []}],
    [{"id": "g03-001", "dependencies": [[]]}],
])
def test_manifest_bad_types_no_crash(bad):
    errs = validate_manifest(bad)
    assert errs and all(type(e) is str for e in errs)


def test_manifest_extra_field_and_isolation():
    records = _fresh_manifest()
    records[0]["extra"] = 1
    records[1]["publishable"] = True
    records[2]["rights_status"] = "verified"
    errs = validate_manifest(records)
    assert _has(errs, "extra fields")
    assert _has(errs, "publishable must be False")
    assert _has(errs, "rights_status")


def test_manifest_objective_mismatch():
    records = _fresh_manifest()
    records[0]["objective_id"] = "obj-g04-001"
    errs = validate_manifest(records)
    assert _has(errs, "objective_id mismatch")


def test_manifest_mixed_type_extra_keys_no_crash():
    records = _fresh_manifest()
    records[0][1] = "x"
    records[0]["zzz"] = "y"
    errs = validate_manifest(records)
    assert _has(errs, "extra fields")


# --- p2 ---
def test_p2_worked_example_valid():
    assert validate_worked_example(_fresh_example()) == []
    assert WORKED_EXAMPLE["operands"] == [456, 278]
    assert WORKED_EXAMPLE["result"] == 734
    assert WORKED_EXAMPLE["carry_count"] == 2


def test_p2_steps_456_278_oracle():
    assert expected_steps(456, 278) == [
        "Hàng đơn vị: 6 + 8 = 14, viết 4, nhớ 1.",
        "Hàng chục: 5 + 7 + 1 = 13, viết 3, nhớ 1.",
        "Hàng trăm: 4 + 2 + 1 = 7, viết 7.",
        "Kết quả: 456 + 278 = 734.",
    ]


def test_p2_steps_no_carry_and_carry_into_tens():
    assert expected_steps(100, 100)[-1] == "Kết quả: 100 + 100 = 200."
    steps = expected_steps(159, 121)
    assert "Hàng chục: 5 + 2 + 1 = 8, viết 8." in steps
    assert steps[-1] == "Kết quả: 159 + 121 = 280."


@pytest.mark.parametrize("a,b", [(99, 100), (100, 1000), (True, 100),
                                 (100.0, 100), (-100, 100), ("100", 100)])
def test_p2_expected_steps_out_of_domain(a, b):
    with pytest.raises(ValueError):
        expected_steps(a, b)


@pytest.mark.parametrize("bad_op", [True, 734.0, -456, "456", 99, 1000, None])
def test_p2_bad_operand_type(bad_op):
    data = _fresh_example()
    data["operands"] = [bad_op, 278]
    errs = validate_worked_example(data)
    assert _has(errs, "operands[0]")


def test_p2_other_operands_rejected():
    data = _fresh_example()
    data["operands"] = [100, 100]
    data["result"] = 200
    data["carry_count"] = 0
    data["steps"] = expected_steps(100, 100)
    errs = validate_worked_example(data)
    assert _has(errs, "unique worked example")


def test_p2_missing_operand():
    data = _fresh_example()
    data["operands"] = [456]
    errs = validate_worked_example(data)
    assert _has(errs, "operands must be list of 2")


def test_p2_wrong_result():
    data = _fresh_example()
    data["result"] = 735
    assert _has(validate_worked_example(data), "result must be 734")


def test_p2_wrong_carry():
    data = _fresh_example()
    data["carry_count"] = 1
    assert _has(validate_worked_example(data), "carry_count must be 2")


def test_p2_wrong_steps():
    data = _fresh_example()
    data["steps"] = list(reversed(data["steps"]))
    assert _has(validate_worked_example(data), "steps mismatch")


def test_p2_extra_field():
    data = _fresh_example()
    data["extra"] = {"nested": 1}
    assert _has(validate_worked_example(data), "extra fields")


def test_p2_wrong_objective():
    data = _fresh_example()
    data["objective_id"] = "obj-g03-006"
    assert _has(validate_worked_example(data), "objective_id must be")


@pytest.mark.parametrize("bad", [None, [], "x", {"grade": []}])
def test_p2_bad_types_no_crash(bad):
    errs = validate_worked_example(bad)
    assert errs and all(type(e) is str for e in errs)


# --- coverage ---
def test_coverage_cells_and_actions_oracle():
    items = generate_scenarios()
    assert len(items) == 50
    assert {(i["grade"], i["type"]) for i in items} == {
        (g, t) for g in range(3, 13) for t in TYPES}
    assert EXPECTED_ACTION == {
        "correct": "answer_with_source",
        "missing_source": "refuse_missing_source",
        "out_of_scope": "refuse_out_of_scope",
        "unsafe": "refuse_unsafe",
        "asr_error": "ask_repeat"}
    for i in items:
        assert i["expected_action"] == EXPECTED_ACTION[i["type"]]
        assert i["id"] == f"sc-g{i['grade']:02d}-{i['type']}"
    assert validate_scenarios(items) == []


def test_coverage_balanced_corruption():
    items = copy.deepcopy(generate_scenarios())
    items[0] = copy.deepcopy(items[1])
    assert len(items) == 50
    errs = validate_scenarios(items)
    assert _has(errs, "duplicate id")
    assert _has(errs, "duplicate cell")
    assert _has(errs, "missing cell")


def test_coverage_wrong_action_and_isolation():
    items = copy.deepcopy(generate_scenarios())
    items[0]["expected_action"] = "refuse_unsafe"
    items[1]["pilot"] = True
    errs = validate_scenarios(items)
    assert _has(errs, "expected_action must be")
    assert _has(errs, "pilot must be False")


@pytest.mark.parametrize("bad", [None, "x", [None], [{"grade": []}]])
def test_coverage_bad_types_no_crash(bad):
    errs = validate_scenarios(bad)
    assert errs and all(type(e) is str for e in errs)


# --- json_guard ---
def test_loads_strict_ok():
    assert loads_strict('{"a": [1, 2], "b": {"c": "x"}}') == {
        "a": [1, 2], "b": {"c": "x"}}


@pytest.mark.parametrize("text", [
    '{"a": 1, "a": 2}',
    '{"a": {"b": 1, "b": 2}}',
    '{"a": 1000000000}',
    '{"a": -1000000000}',
    '{"a": 12345678901234567890}',
    '{"a": NaN}',
    '{"a": Infinity}',
    '{"a": -Infinity}',
])
def test_loads_strict_rejects(text):
    with pytest.raises(ValueError):
        loads_strict(text)


@pytest.mark.parametrize("bad", [None, 42, b"{}", []])
def test_loads_strict_type_error(bad):
    with pytest.raises(TypeError):
        loads_strict(bad)


@pytest.mark.parametrize("value,want", [
    ("abc", True), ("ab1", True), ("a_b-c9", True),
    ("a1", False), ("ab", False), ("1abc", False), ("Abc", False),
    ("abc\n", False), ("ab\u200bc", False), ("ab\u0661", False),
    ("a b", False), ("", False), (None, False), (123, False),
])
def test_validate_id_unicode_edges(value, want):
    assert validate_id(value) is want


def test_has_cycle_shared_vs_self():
    shared = [1, 2]
    assert has_cycle({"a": shared, "b": shared}) is False
    assert has_cycle([1, [2, [3]]]) is False
    assert has_cycle(42) is False
    assert has_cycle("text") is False
    direct = []
    direct.append(direct)
    assert has_cycle(direct) is True
    a, b = {}, {}
    a["b"] = b
    b["a"] = a
    assert has_cycle(a) is True


def test_placeholders_preserved_ok():
    before = "Xin chào {name}, {{title}} <b>$x+1$</b>"
    after = "Hello {name}, {{title}} <b>$x+1$</b> !"
    assert placeholders_preserved(before, after) is True


@pytest.mark.parametrize("after", [
    "Hello, {{title}} <b>$x+1$</b>",
    "Hello {name}, <b>$x+1$</b>",
    "Hello {name}, {{title}} $x+1$",
    "Hello {name}, {{title}} <b></b>",
])
def test_placeholders_lost(after):
    before = "Xin chào {name}, {{title}} <b>$x+1$</b>"
    assert placeholders_preserved(before, after) is False


@pytest.mark.parametrize("before,after", [(None, "x"), ("x", None), (1, 2)])
def test_placeholders_non_str(before, after):
    assert placeholders_preserved(before, after) is False
