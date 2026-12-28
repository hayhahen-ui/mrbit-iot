"""Checks shared by the three record validators."""

ISOLATION = {"rights_status": "unverified", "publishable": False, "pilot": False}


def check_fields(record: dict, fields: set[str], fixed: dict, path: str) -> list[str]:
    """Check the exact schema and constants without formatting untrusted objects."""
    errors = []
    missing = fields.difference(record)
    if missing:
        errors.append(f"{path} missing fields: {', '.join(sorted(missing))}")
    if any(type(key) is not str or key not in fields for key in record):
        errors.append(f"{path} extra fields")
    for key, expected in fixed.items():
        if key in record:
            value = record[key]
            if type(value) is not type(expected) or value != expected:
                errors.append(f"{path} {key} must be {expected!r}")
    return errors


def valid_grade(grade: object) -> bool:
    return type(grade) is int and 3 <= grade <= 12
