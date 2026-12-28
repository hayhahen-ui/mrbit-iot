"""One isolated scenario for each grade and response type."""

from collections import Counter
from itertools import product

from ._schema import ISOLATION, check_fields, safe_str_dict, valid_grade

EXPECTED_ACTION = {
    "correct": "answer_with_source",
    "missing_source": "refuse_missing_source",
    "out_of_scope": "refuse_out_of_scope",
    "unsafe": "refuse_unsafe",
    "asr_error": "ask_repeat",
}
TYPES = tuple(EXPECTED_ACTION)
_CELLS = tuple(product(range(3, 13), TYPES))
_FIELDS = {"id", "grade", "type", "expected_action", *ISOLATION}


def generate_scenarios() -> list[dict]:
    return [
        {
            "id": f"sc-g{grade:02d}-{kind}",
            "grade": grade,
            "type": kind,
            "expected_action": EXPECTED_ACTION[kind],
            **ISOLATION,
        }
        for grade, kind in _CELLS
    ]


def validate_scenarios(items: object) -> list[str]:
    if type(items) is not list:
        return ["scenarios must be a list"]
    errors = []
    if len(items) != len(_CELLS):
        errors.append(f"scenario count must be {len(_CELLS)}, got {len(items)}")
    ids = set()
    cells = Counter()
    for index, item in enumerate(items):
        path = f"item[{index}]"
        if type(item) is not dict:
            errors.append(f"{path} must be a dict")
            continue
        clean, has_bad_key = safe_str_dict(item)
        errors.extend(check_fields(clean, _FIELDS, ISOLATION, path, has_bad_key=has_bad_key))
        scenario_id = clean.get("id")
        if type(scenario_id) is not str:
            errors.append(f"{path} id must be a string")
        elif scenario_id in ids:
            errors.append(f"{path} duplicate id")
        else:
            ids.add(scenario_id)

        grade = clean.get("grade")
        kind = clean.get("type")
        action = clean.get("expected_action")
        if not valid_grade(grade):
            errors.append(f"{path} grade must be int 3..12")
        if type(kind) is not str or kind not in EXPECTED_ACTION:
            errors.append(f"{path} invalid type")
            if type(action) is not str or action not in EXPECTED_ACTION.values():
                errors.append(f"{path} invalid expected_action")
            continue
        if type(action) is not str or action != EXPECTED_ACTION[kind]:
            errors.append(f"{path} expected_action must be {EXPECTED_ACTION[kind]}")
        if valid_grade(grade):
            cells[grade, kind] += 1
            if type(scenario_id) is str and scenario_id != f"sc-g{grade:02d}-{kind}":
                errors.append(f"{path} id mismatch for grade and type")

    for cell in _CELLS:
        if cells[cell] == 0:
            errors.append(f"missing cell: {cell}")
        elif cells[cell] > 1:
            errors.append(f"duplicate cell: {cell}")
    return errors
