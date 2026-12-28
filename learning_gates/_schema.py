"""Checks shared by the three record validators."""

ISOLATION = {"rights_status": "unverified", "publishable": False, "pilot": False}


def safe_str_dict(record: dict) -> tuple[dict[str, object], bool]:
    """Copy exact-str keyed entries without invoking key __eq__/__hash__."""
    clean: dict[str, object] = {}
    has_bad_key = False
    for key, value in record.items():
        if type(key) is str:
            clean[key] = value
        else:
            has_bad_key = True
    return clean, has_bad_key


def check_fields(
    record: dict,
    fields: set[str],
    fixed: dict,
    path: str,
    *,
    has_bad_key: bool = False,
) -> list[str]:
    """Check the exact schema and constants without formatting untrusted objects."""
    clean, found_bad = safe_str_dict(record)
    errors = []
    missing = fields.difference(clean)
    if missing:
        errors.append(f"{path} missing fields: {', '.join(sorted(missing))}")
    if has_bad_key or found_bad or any(key not in fields for key in clean):
        errors.append(f"{path} extra fields")
    for key, expected in fixed.items():
        if key in clean:
            value = clean[key]
            if type(value) is not type(expected) or value != expected:
                errors.append(f"{path} {key} must be {expected!r}")
    return errors


def valid_grade(grade: object) -> bool:
    return type(grade) is int and 3 <= grade <= 12
