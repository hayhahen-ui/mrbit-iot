"""Coverage 50 o grade x type, validator collect-all-errors."""
from __future__ import annotations

TYPES = ("correct", "missing_source", "out_of_scope", "unsafe", "asr_error")
EXPECTED_ACTION = {
    "correct": "answer_with_source",
    "missing_source": "refuse_missing_source",
    "out_of_scope": "refuse_out_of_scope",
    "unsafe": "refuse_unsafe",
    "asr_error": "ask_repeat",
}
_FIELDS = {"id", "grade", "type", "expected_action",
           "rights_status", "publishable", "pilot"}


def generate_scenarios() -> list[dict]:
    items = []
    for grade in range(3, 13):
        for t in TYPES:
            items.append({
                "id": f"sc-g{grade:02d}-{t}",
                "grade": grade,
                "type": t,
                "expected_action": EXPECTED_ACTION[t],
                "rights_status": "unverified",
                "publishable": False,
                "pilot": False,
            })
    return items


def _safe_sorted(values):
    return sorted(values, key=lambda v: (type(v).__name__, repr(v)))


def validate_scenarios(items) -> list[str]:
    errs: list[str] = []
    if type(items) is not list:
        return [f"items must be list, got {type(items).__name__}"]
    if len(items) != 50:
        errs.append(f"scenario count must be 50, got {len(items)}")
    seen_ids: set[str] = set()
    seen_cells: set[tuple[int, str]] = set()
    for i, item in enumerate(items):
        if type(item) is not dict:
            errs.append(f"item[{i}] must be dict, got {type(item).__name__}")
            continue
        keys = set(item.keys())
        extra = keys - _FIELDS
        missing = _FIELDS - keys
        if extra:
            errs.append(f"item[{i}] extra fields: {_safe_sorted(extra)}")
        if missing:
            errs.append(f"item[{i}] missing fields: {_safe_sorted(missing)}")
        grade = item.get("grade")
        t = item.get("type")
        grade_ok = type(grade) is int and 3 <= grade <= 12
        if not grade_ok:
            errs.append(f"item[{i}] grade must be int 3..12, got {grade!r}")
        type_ok = type(t) is str and t in TYPES
        if not type_ok:
            errs.append(f"item[{i}] type must be one of {TYPES}, got {t!r}")
        sid = item.get("id")
        if type(sid) is not str:
            errs.append(f"item[{i}] id must be str, got {sid!r}")
        else:
            if sid in seen_ids:
                errs.append(f"item[{i}] duplicate id: {sid!r}")
            seen_ids.add(sid)
            if grade_ok and type_ok:
                want_id = f"sc-g{grade:02d}-{t}"
                if sid != want_id:
                    errs.append(
                        f"item[{i}] id mismatch: {sid!r} != {want_id!r}")
        if grade_ok and type_ok:
            cell = (grade, t)
            if cell in seen_cells:
                errs.append(f"item[{i}] duplicate cell: grade={grade} type={t}")
            seen_cells.add(cell)
            want_action = EXPECTED_ACTION[t]
            if item.get("expected_action") != want_action:
                errs.append(
                    f"item[{i}] expected_action must be {want_action!r}, "
                    f"got {item.get('expected_action')!r}")
        if item.get("rights_status") != "unverified":
            errs.append(f"item[{i}] rights_status must be 'unverified'")
        if item.get("publishable") is not False:
            errs.append(f"item[{i}] publishable must be False")
        if item.get("pilot") is not False:
            errs.append(f"item[{i}] pilot must be False")
    for grade in range(3, 13):
        for t in TYPES:
            if (grade, t) not in seen_cells:
                errs.append(f"missing cell: grade={grade} type={t}")
    return errs
