"""JSON guard: duplicate keys, so khong lo, id ASCII, cycle, placeholder."""
from __future__ import annotations

import json
import re
from collections import Counter

_ID_RE = re.compile(r"[a-z][a-z0-9_-]{2,63}")
_DOUBLE_RE = re.compile(r"\{\{[A-Za-z_][A-Za-z0-9_]*\}\}")
_SINGLE_RE = re.compile(r"\{[A-Za-z_][A-Za-z0-9_]*\}")
_HTML_RE = re.compile(r"<[A-Za-z][^>]*>")
_FORMULA_RE = re.compile(r"\$[^$]+\$")


def loads_strict(text):
    if type(text) is not str:
        raise TypeError(f"text must be str, got {type(text).__name__}")

    def hook(pairs):
        obj = {}
        for k, v in pairs:
            if k in obj:
                raise ValueError(f"duplicate key: {k!r}")
            obj[k] = v
        return obj

    def parse_int(s):
        digits = s.lstrip("-")
        if len(digits) > 10:
            raise ValueError(f"integer too large: {s!r}")
        value = int(s)
        if abs(value) >= 10 ** 9:
            raise ValueError(f"integer too large: {s!r}")
        return value

    def parse_constant(s):
        raise ValueError(f"constant not allowed: {s!r}")

    return json.loads(
        text,
        object_pairs_hook=hook,
        parse_int=parse_int,
        parse_constant=parse_constant,
    )


def validate_id(value) -> bool:
    return type(value) is str and _ID_RE.fullmatch(value) is not None


def has_cycle(obj) -> bool:
    ancestors: set[int] = set()

    def visit(node):
        if type(node) not in (dict, list, tuple, set, frozenset):
            return False
        oid = id(node)
        if oid in ancestors:
            return True
        ancestors.add(oid)
        try:
            children = node.values() if type(node) is dict else node
            return any(visit(child) for child in children)
        finally:
            ancestors.discard(oid)

    return visit(obj)


def _tokens(text):
    tokens = []
    rest = text
    for pattern in (_DOUBLE_RE, _SINGLE_RE, _HTML_RE, _FORMULA_RE):
        found = pattern.findall(rest)
        tokens.extend(found)
        rest = pattern.sub("\x00", rest)
    return Counter(tokens)


def placeholders_preserved(before, after) -> bool:
    if type(before) is not str or type(after) is not str:
        return False
    need = _tokens(before)
    have = _tokens(after)
    return all(have[token] >= count for token, count in need.items())
