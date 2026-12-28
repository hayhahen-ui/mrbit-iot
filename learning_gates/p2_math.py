"""Grade 3 column addition and the single allowed worked example."""

from ._schema import check_fields, safe_str_dict

_OPERANDS = (456, 278)
_FIXED = {
    "grade": 3,
    "subject": "math",
    "objective_id": "obj-g03-005",
    "result": 734,
    "carry_count": 2,
}
_FIELDS = {"operands", "steps", *_FIXED}


def _valid_operand(value: object) -> bool:
    return type(value) is int and 100 <= value <= 999


def expected_steps(a: int, b: int) -> list[str]:
    """Raise ValueError for operands outside the three-digit exercise domain."""
    if not _valid_operand(a) or not _valid_operand(b):
        raise ValueError("operands must be int 100..999")
    steps = []
    carry = 0
    for place, divisor in (("đơn vị", 1), ("chục", 10), ("trăm", 100)):
        left = a // divisor % 10
        right = b // divisor % 10
        expression = f"{left} + {right}" + (" + 1" if carry else "")
        total = left + right + carry
        carry, digit = divmod(total, 10)
        step = f"Hàng {place}: {expression} = {total}, viết {digit}"
        if carry and divisor == 100:
            step += ". Nhớ 1 sang hàng nghìn."
        else:
            step += ", nhớ 1." if carry else "."
        steps.append(step)
    if carry:
        steps.append("Hàng nghìn: viết 1.")
    steps.append(f"Kết quả: {a} + {b} = {a + b}.")
    return steps


WORKED_EXAMPLE = {
    **_FIXED,
    "operands": list(_OPERANDS),
    "steps": expected_steps(*_OPERANDS),
}


def validate_worked_example(data: object) -> list[str]:
    if type(data) is not dict:
        return ["example must be a dict"]
    clean, has_bad_key = safe_str_dict(data)
    errors = check_fields(clean, _FIELDS, _FIXED, "example", has_bad_key=has_bad_key)
    operands = clean.get("operands")
    if type(operands) is not list or len(operands) != 2:
        errors.append("operands must be list of 2 integers")
    if type(operands) is list:
        for index, operand in enumerate(operands):
            if not _valid_operand(operand):
                errors.append(f"operands[{index}] must be int 100..999")
            elif index < 2 and operand != _OPERANDS[index]:
                errors.append(f"operands[{index}] differs from the unique worked example")

    # Compare independently so malformed operands cannot mask a wrong explanation.
    steps = clean.get("steps")
    if type(steps) is not list or any(type(step) is not str for step in steps):
        errors.append("steps must be list[str]")
    elif steps != expected_steps(*_OPERANDS):
        errors.append("steps mismatch for 456 + 278")
    return errors
