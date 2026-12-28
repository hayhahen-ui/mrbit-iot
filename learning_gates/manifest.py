"""Generate and check the grade-by-grade math objective chains."""

import re
from collections import Counter
from graphlib import CycleError, TopologicalSorter

from ._schema import ISOLATION, check_fields, safe_str_dict, valid_grade

EXPECTED_COUNTS = {
    3: 11, 4: 12, 5: 12, 6: 12, 7: 12, 8: 12, 9: 12,
    10: 17, 11: 17, 12: 17,
}
_FIXED = {"subject": "math", **ISOLATION}
_FIELDS = {"id", "grade", "objective_id", "dependencies", *_FIXED}
_ID = re.compile(r"g(0[3-9]|1[0-2])-([0-9]{3})")


def _dependencies(grade: int, number: int) -> list[str]:
    if number > 1:
        return [f"g{grade:02d}-{number - 1:03d}"]
    if grade > 3:
        return [f"g{grade - 1:02d}-001"]
    return []


def generate_manifest() -> list[dict]:
    records = []
    for grade, count in EXPECTED_COUNTS.items():
        for number in range(1, count + 1):
            record_id = f"g{grade:02d}-{number:03d}"
            records.append({
                "id": record_id,
                "grade": grade,
                "objective_id": f"obj-{record_id}",
                "dependencies": _dependencies(grade, number),
                **_FIXED,
            })
    return records


def _parse_id(value: object) -> tuple[int, int] | None:
    if type(value) is not str:
        return None
    match = _ID.fullmatch(value)
    if match:
        grade, number = map(int, match.groups())
        if 1 <= number <= EXPECTED_COUNTS[grade]:
            return grade, number
    return None


def _check_dependencies(record: dict, path: str, grades: dict, graph: TopologicalSorter) -> list[str]:
    dependencies = record.get("dependencies")
    if type(dependencies) is not list:
        return [f"{path} dependencies must be a list"]

    errors = []
    record_id = record.get("id")
    grade = record.get("grade")
    seen = set()
    for offset, dependency in enumerate(dependencies):
        location = f"{path}.dependencies[{offset}]"
        if type(dependency) is not str:
            errors.append(f"{location} dependency must be a string")
            continue
        if dependency in seen:
            errors.append(f"{location} duplicate dependency")
        seen.add(dependency)
        if _parse_id(dependency) is None:
            errors.append(f"{location} invalid dependency id")
        target_grade = grades.get(dependency)
        if dependency not in grades:
            errors.append(f"{location} unknown dependency")
        elif valid_grade(grade) and valid_grade(target_grade) and target_grade > grade:
            errors.append(f"{location} higher-grade dependency")
        if type(record_id) is str:
            if record_id == dependency:
                errors.append(f"{location} self dependency")
            graph.add(record_id, dependency)

    position = _parse_id(record_id)
    if position and (len(seen) != len(dependencies) or dependencies != _dependencies(*position)):
        errors.append(f"{path} dependencies violate chain")
    return errors


def validate_manifest(records: object) -> list[str]:
    if type(records) is not list:
        return ["records must be a list"]

    errors = []
    total = sum(EXPECTED_COUNTS.values())
    if len(records) != total:
        errors.append(f"record count must be {total}, got {len(records)}")

    counts = Counter()
    grades = {}
    objectives = set()
    clean_rows: list[tuple[int, dict[str, object]]] = []
    for index, record in enumerate(records):
        path = f"record[{index}]"
        if type(record) is not dict:
            errors.append(f"{path} must be a dict")
            continue
        clean, has_bad_key = safe_str_dict(record)
        clean_rows.append((index, clean))
        errors.extend(check_fields(clean, _FIELDS, _FIXED, path, has_bad_key=has_bad_key))
        grade = clean.get("grade")
        if valid_grade(grade):
            counts[grade] += 1
        else:
            errors.append(f"{path} grade must be int 3..12")

        record_id = clean.get("id")
        position = _parse_id(record_id)
        if position is None:
            errors.append(f"{path} id invalid or out of range")
        elif valid_grade(grade) and grade != position[0]:
            errors.append(f"{path} id grade mismatch")
        if type(record_id) is str:
            if record_id in grades:
                errors.append(f"{path} duplicate id")
            else:
                grades[record_id] = grade

        objective = clean.get("objective_id")
        if type(objective) is not str:
            errors.append(f"{path} objective_id must be a string")
        else:
            if objective in objectives:
                errors.append(f"{path} duplicate objective_id")
            objectives.add(objective)
            if position is None or objective != f"obj-{record_id}":
                errors.append(f"{path} objective_id mismatch or invalid")

    for grade, expected in EXPECTED_COUNTS.items():
        if counts[grade] != expected:
            errors.append(f"grade {grade} count must be {expected}, got {counts[grade]}")

    # A reference may point to a later row when the input is shuffled.
    graph = TopologicalSorter()
    for index, clean in clean_rows:
        errors.extend(_check_dependencies(clean, f"record[{index}]", grades, graph))
    try:
        graph.prepare()
    except CycleError:
        errors.append("dependency cycle detected")
    return errors
