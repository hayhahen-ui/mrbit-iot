"""Strict JSON decoding and checks on in-memory input and translated strings."""

import json
import re
from collections import Counter

_ID = re.compile(r"[a-z][a-z0-9_-]{2,63}")
_TOKEN = re.compile(
    r"""(?i)\bhref\s*=\s*(?:"[^"\r\n<>]*\{[A-Za-z_][A-Za-z_0-9]*\}[^"\r\n<>]*"|'[^'\r\n<>]*\{[A-Za-z_][A-Za-z_0-9]*\}[^'\r\n<>]*')"""
    r"|(?<!\{)\{\{[A-Za-z_][A-Za-z_0-9]*\}\}(?!\})"
    r"|(?<!\{)\{[A-Za-z_][A-Za-z_0-9]*\}(?!\})"
    r"""|</?[A-Za-z](?:[^<>"']|"[^"]*"|'[^']*')*>"""
    r"|\$[^$]+\$"
)
_LIMIT = 10**9


def _unique_object(pairs: list[tuple]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate key: {key!r}")
        result[key] = value
    return result


def _integer(token: str) -> int:
    # Check length before converting arbitrarily long integer strings.
    if len(token.lstrip("-")) > 9:
        raise ValueError("integer magnitude must be below 1e9")
    return int(token)


def _finite_float(token: str) -> float:
    value = float(token)
    # The same check covers NaN, infinities and overflow from finite exponents.
    if not -_LIMIT < value < _LIMIT:
        raise ValueError("number must be finite with magnitude below 1e9")
    return value


def loads_strict(text: str) -> object:
    if type(text) is not str:
        raise TypeError("JSON input must be str")
    return json.loads(
        text,
        object_pairs_hook=_unique_object,
        parse_int=_integer,
        parse_float=_finite_float,
        parse_constant=_finite_float,
    )


def validate_id(value: object) -> bool:
    return type(value) is str and _ID.fullmatch(value) is not None


def has_cycle(obj: object) -> bool:
    """Iterative DFS. Only links into the active path constitute a cycle."""
    ancestors = set()
    finished = set()
    stack = [(None, iter((obj,)))]
    while stack:
        parent, children = stack[-1]
        try:
            child = next(children)
        except StopIteration:
            stack.pop()
            if parent is not None:
                ancestors.remove(parent)
                finished.add(parent)
            continue
        if type(child) not in (list, tuple, dict, set, frozenset):
            continue
        identity = id(child)
        if identity in ancestors:
            return True
        if identity not in finished:
            ancestors.add(identity)
            values = child.values() if type(child) is dict else child
            stack.append((identity, iter(values)))
    return False


def placeholders_preserved(before: str, after: str) -> bool:
    """Retain each token with its multiplicity, including entire tags and formulas."""
    if type(before) is not str or type(after) is not str:
        return False
    return Counter(_TOKEN.findall(before)) <= Counter(_TOKEN.findall(after))
