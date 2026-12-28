"""P2 Toan 3: mot worked example duy nhat 456+278=734."""
from __future__ import annotations

_FIELDS = {"grade", "subject", "objective_id", "operands",
           "result", "steps", "carry_count"}


def _digits(n):
    return n % 10, (n // 10) % 10, n // 100


def _check_operand(x):
    return type(x) is int and 100 <= x <= 999 and abs(x) < 10 ** 9


def _carry_count(a, b):
    ua, ta, ha = _digits(a)
    ub, tb, hb = _digits(b)
    c1 = 1 if ua + ub >= 10 else 0
    c2 = 1 if ta + tb + c1 >= 10 else 0
    c3 = 1 if ha + hb + c2 >= 10 else 0
    return c1 + c2 + c3


def expected_steps(a, b) -> list[str]:
    if not _check_operand(a) or not _check_operand(b):
        raise ValueError(f"operands must be int 100..999, got {a!r}, {b!r}")
    ua, ta, ha = _digits(a)
    ub, tb, hb = _digits(b)
    su = ua + ub
    c1 = 1 if su >= 10 else 0
    st = ta + tb + c1
    c2 = 1 if st >= 10 else 0
    sh = ha + hb + c2
    steps = [
        f"Hàng đơn vị: {ua} + {ub} = {su}, viết {su % 10}"
        + (", nhớ 1." if c1 else "."),
        f"Hàng chục: {ta} + {tb}" + (" + 1" if c1 else "")
        + f" = {st}, viết {st % 10}" + (", nhớ 1." if c2 else "."),
        f"Hàng trăm: {ha} + {hb}" + (" + 1" if c2 else "")
        + f" = {sh}, viết {sh % 10}."
        + (" Nhớ 1 sang hàng nghìn." if sh >= 10 else ""),
    ]
    if sh >= 10:
        steps.append("Hàng nghìn: viết 1.")
    steps.append(f"Kết quả: {a} + {b} = {a + b}.")
    return steps


WORKED_EXAMPLE = {
    "grade": 3,
    "subject": "math",
    "objective_id": "obj-g03-005",
    "operands": [456, 278],
    "result": 734,
    "steps": expected_steps(456, 278),
    "carry_count": 2,
}


def _safe_sorted(values):
    return sorted(values, key=lambda v: (type(v).__name__, repr(v)))


def validate_worked_example(data) -> list[str]:
    errs: list[str] = []
    if type(data) is not dict:
        return [f"data must be dict, got {type(data).__name__}"]
    keys = set(data.keys())
    extra, missing = keys - _FIELDS, _FIELDS - keys
    if extra:
        errs.append(f"extra fields: {_safe_sorted(extra)}")
    if missing:
        errs.append(f"missing fields: {_safe_sorted(missing)}")
    if type(data.get("grade")) is not int or data.get("grade") != 3:
        errs.append(f"grade must be int 3, got {data.get('grade')!r}")
    if data.get("subject") != "math":
        errs.append(f"subject must be 'math', got {data.get('subject')!r}")
    if data.get("objective_id") != "obj-g03-005":
        errs.append(f"objective_id must be 'obj-g03-005', got {data.get('objective_id')!r}")
    ops = data.get("operands")
    ops_ok = type(ops) is list and len(ops) == 2
    if not ops_ok:
        errs.append(f"operands must be list of 2, got {ops!r}")
    else:
        for idx, x in enumerate(ops):
            if not _check_operand(x):
                errs.append(f"operands[{idx}] must be int 100..999, got {x!r}")
                ops_ok = False
        if ops != [456, 278]:
            errs.append(f"operands must be [456, 278] for the unique worked example, got {ops!r}")
    result = data.get("result")
    if type(result) is not int:
        errs.append(f"result must be int, got {result!r}")
    elif ops_ok and result != ops[0] + ops[1]:
        errs.append(f"result must be {ops[0] + ops[1]}, got {result}")
    carry = data.get("carry_count")
    if type(carry) is not int:
        errs.append(f"carry_count must be int, got {carry!r}")
    elif ops_ok and carry != _carry_count(ops[0], ops[1]):
        errs.append(f"carry_count must be {_carry_count(ops[0], ops[1])}, got {carry}")
    steps = data.get("steps")
    if type(steps) is not list or any(type(s) is not str for s in steps):
        errs.append("steps must be list[str]")
    elif ops_ok and steps != expected_steps(ops[0], ops[1]):
        errs.append("steps mismatch expected_steps")
    return errs
