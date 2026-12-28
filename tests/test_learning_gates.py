from collections import Counter
from copy import deepcopy

import pytest

from learning_gates.coverage import (
    EXPECTED_ACTION, TYPES, generate_scenarios, validate_scenarios,
)
from learning_gates.manifest import EXPECTED_COUNTS, generate_manifest, validate_manifest
from learning_gates.p2_math import WORKED_EXAMPLE, expected_steps, validate_worked_example


def assert_errors(errors, *messages):
    assert type(errors) is list and errors
    assert all(type(error) is str for error in errors)
    for message in messages:
        assert any(message in error for error in errors), (message, errors)


def test_manifest_oracle_every_record():
    counts = dict(enumerate([11, 12, 12, 12, 12, 12, 12, 17, 17, 17], start=3))
    assert EXPECTED_COUNTS == counts
    records = generate_manifest()
    assert len(records) == 134
    assert Counter(row["grade"] for row in records) == counts
    assert validate_manifest(records[::-1]) == []
    offset = 0
    previous_root = None
    for grade, count in counts.items():
        previous = previous_root
        for number, record in enumerate(records[offset:offset + count], 1):
            name = f"g{grade:02d}-{number:03d}"
            assert record == {
                "grade": grade, "id": name, "objective_id": "obj-" + name,
                "subject": "math", "dependencies": [previous] if previous else [],
                "rights_status": "unverified", "pilot": False, "publishable": False,
            }
            previous = name
        previous_root = records[offset]["id"]
        offset += count
    records[1]["dependencies"].clear()
    assert generate_manifest()[1]["dependencies"] == ["g03-001"]


@pytest.mark.parametrize("name", [
    "g12-000", "g12-018", "g12-999", "g12-017\n", "g12-01٧", "g12-17", "g11-017",
])
def test_manifest_rejects_relabelled_leaf_even_with_matching_objective(name):
    rows = generate_manifest()
    rows[-1].update(id=name, objective_id="obj-" + name)
    assert_errors(validate_manifest(rows), "id")


def test_manifest_counts_are_per_grade():
    rows = generate_manifest()
    rows[5]["grade"] = 8
    assert_errors(validate_manifest(rows), "grade 3 count", "grade 8 count", "id grade")


def test_manifest_duplicate_identity_and_wrong_objective():
    rows = generate_manifest()
    rows[1]["id"] = rows[0]["id"]
    rows[2]["objective_id"] = rows[0]["objective_id"]
    assert_errors(validate_manifest(rows), "duplicate id", "duplicate objective_id",
                  "objective_id mismatch", "unknown dependency")


@pytest.mark.parametrize("index,deps,message", [
    (0, ["g03-003"], "cycle"),
    (1, ["g03-002"], "self dependency"),
    (2, ["g03-002", "g03-002"], "duplicate dependency"),
    (4, ["g03-012"], "unknown dependency"),
    (6, ["g04-002"], "higher-grade dependency"),
    (2, ["g03-001"], "chain"),
    (11, ["g03-011"], "chain"),
    (11, [], "chain"),
    (1, "g03-001", "dependencies must be a list"),
    (1, [[]], "dependency must be a string"),
])
def test_dependency_gate(index, deps, message):
    rows = generate_manifest()
    rows[index]["dependencies"] = deps
    assert_errors(validate_manifest(rows), message)


def test_manifest_collects_mixed_errors_even_with_invalid_rows():
    rows = generate_manifest()
    rows[0].update(subject=[], dependencies=[{}, "g03-002", "g03-002"])
    rows[1].update(pilot=0, rights_status=None)
    rows[2].update(id={}, objective_id=[], dependencies=["g11-123"])
    rows[3] = None
    rows[4]["grade"] = []
    rows.pop()
    assert_errors(validate_manifest(rows), "record count", "subject", "duplicate dependency",
                  "cycle", "pilot", "rights_status", "record[2] id", "objective_id",
                  "unknown dependency", "record[3]", "grade 3 count", "grade 12 count")


@pytest.mark.parametrize("generate,validate", [
    (generate_manifest, validate_manifest), (generate_scenarios, validate_scenarios),
])
@pytest.mark.parametrize("field,value", [
    ("grade", True), ("grade", 3.0), ("grade", "3"), ("grade", 13),
    ("publishable", 0), ("pilot", 0), ("pilot", True), ("publishable", True),
    ("rights_status", "verified"), ("id", []),
])
def test_record_contract(generate, validate, field, value):
    rows = generate()
    rows[0][field] = value
    assert_errors(validate(rows), field)


@pytest.mark.parametrize("generate,validate", [
    (generate_manifest, validate_manifest), (generate_scenarios, validate_scenarios),
])
def test_exact_fields_and_determinism(generate, validate):
    rows = generate()
    assert generate() == rows
    del rows[0]["pilot"]
    rows[1].update({1: [], "other": {}})
    assert_errors(validate(rows), "missing fields", "extra fields")


@pytest.mark.parametrize("bad", [None, True, 42, "abc", (), [None], [{"id": {}}]])
def test_invalid_input_no_exception(bad):
    for validate in (validate_manifest, validate_scenarios, validate_worked_example):
        assert_errors(validate(bad))


def test_recursive_and_deep_objects_in_fields():
    loop = []
    loop.append(loop)
    deep = []
    for _ in range(2000):
        deep = [deep]
    row = {"id": loop, "dependencies": [deep], "grade": 10**5000, "type": deep}
    assert_errors(validate_manifest([row]), "id", "dependency", "grade")
    assert_errors(validate_scenarios([row]), "grade", "type")
    assert_errors(validate_worked_example({"operands": [loop, deep]}), "operands[1]")


def test_only_example_matches_the_manifest_and_hand_calculation():
    steps = [
        "Hàng đơn vị: 6 + 8 = 14, viết 4, nhớ 1.",
        "Hàng chục: 5 + 7 + 1 = 13, viết 3, nhớ 1.",
        "Hàng trăm: 4 + 2 + 1 = 7, viết 7.",
        "Kết quả: 456 + 278 = 734.",
    ]
    assert WORKED_EXAMPLE == {
        "grade": 3, "subject": "math", "objective_id": "obj-g03-005",
        "operands": [456, 278], "steps": steps, "result": 734, "carry_count": 2,
    }
    assert WORKED_EXAMPLE["objective_id"] == generate_manifest()[4]["objective_id"]
    assert expected_steps(456, 278) == steps
    assert validate_worked_example(deepcopy(WORKED_EXAMPLE)) == []


def test_every_column_carries():
    assert expected_steps(999, 999) == [
        "Hàng đơn vị: 9 + 9 = 18, viết 8, nhớ 1.",
        "Hàng chục: 9 + 9 + 1 = 19, viết 9, nhớ 1.",
        "Hàng trăm: 9 + 9 + 1 = 19, viết 9. Nhớ 1 sang hàng nghìn.",
        "Hàng nghìn: viết 1.",
        "Kết quả: 999 + 999 = 1998.",
    ]


@pytest.mark.parametrize("left,right,total,carries", [
    (100, 100, 200, 0), (109, 101, 210, 1), (190, 110, 300, 1),
    (900, 100, 1000, 1), (499, 501, 1000, 3), (678, 322, 1000, 3),
])
def test_carry_transitions(left, right, total, carries):
    steps = expected_steps(left, right)
    assert steps[-1] == f"Kết quả: {left} + {right} = {total}."
    assert sum("nhớ 1" in line.lower() for line in steps) == carries
    assert ("Hàng nghìn: viết 1." in steps) == (total >= 1000)


@pytest.mark.parametrize("bad", [True, 456.0, "456", -456, 99, 1000, [], {}, None])
def test_bad_operands_fail_closed(bad):
    with pytest.raises(ValueError):
        expected_steps(bad, 278)
    with pytest.raises(ValueError):
        expected_steps(456, bad)
    errors = validate_worked_example({**WORKED_EXAMPLE, "operands": [bad, bad]})
    assert_errors(errors, "operands[0]", "operands[1]")


@pytest.mark.parametrize("field,value", [
    ("result", True), ("result", 734.0), ("result", "734"), ("result", 735),
    ("carry_count", 2.0), ("carry_count", True), ("carry_count", 1),
    ("grade", 3.0), ("subject", "english"), ("objective_id", "obj-g03-004"),
    ("operands", [456]), ("operands", (456, 278)), ("steps", [{}]), ("steps", []),
])
def test_bad_example_field(field, value):
    assert_errors(validate_worked_example({**WORKED_EXAMPLE, field: value}), field)


def test_mathematically_correct_alternative_is_blocked():
    alternative = dict(WORKED_EXAMPLE, operands=[278, 456], steps=expected_steps(278, 456))
    assert_errors(validate_worked_example(alternative), "unique worked example", "steps")


def test_example_collects_errors_independent_of_operand_validity():
    data = dict(WORKED_EXAMPLE, operands=None, result=-1, carry_count=3, steps=["?"], extra=0)
    del data["grade"]
    assert_errors(validate_worked_example(data), "missing fields", "extra fields",
                  "operands", "result", "carry_count", "steps")


def test_all_fifty_scenarios_against_independent_policy():
    policy = {
        "correct": "answer_with_source", "missing_source": "refuse_missing_source",
        "out_of_scope": "refuse_out_of_scope", "unsafe": "refuse_unsafe",
        "asr_error": "ask_repeat",
    }
    assert EXPECTED_ACTION == policy and TYPES == tuple(policy)
    rows = generate_scenarios()
    assert len(rows) == 50
    assert validate_scenarios(rows[::-1]) == []
    assert rows == [
        dict(id=f"sc-g{grade:02d}-{kind}", grade=grade, type=kind, expected_action=action,
             rights_status="unverified", publishable=False, pilot=False)
        for grade in range(3, 13) for kind, action in policy.items()
    ]


def test_corruption_preserving_both_marginals_and_every_id():
    rows = generate_scenarios()
    # Exchange the policies of (3, correct) and (4, unsafe), keeping IDs intact.
    for key in ("type", "expected_action"):
        rows[0][key], rows[8][key] = rows[8][key], rows[0][key]
    for key in ("id", "grade", "type", "expected_action"):
        assert Counter(row[key] for row in rows) == Counter(row[key] for row in generate_scenarios())
    errors = validate_scenarios(rows)
    assert_errors(errors, "id mismatch", "duplicate cell", "missing cell")
    assert sum("missing cell" in error for error in errors) == 2
    assert sum("duplicate cell" in error for error in errors) == 2


def test_scenario_collects_independent_action_and_cell_failures():
    rows = generate_scenarios()
    rows[0] = rows[1].copy()
    rows[2].update(grade=None, expected_action="answer_with_source")
    rows[3].update(type=[], expected_action={})
    rows[4] = None
    assert_errors(validate_scenarios(rows), "duplicate id", "duplicate cell", "missing cell",
                  "item[2] expected_action", "item[3] invalid type", "item[4]")
