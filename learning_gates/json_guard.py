"""Strict JSON decoding and checks on in-memory input and translated strings."""

import json
import re
from collections import OrderedDict, defaultdict

_ID = re.compile(r"[a-z][a-z0-9_-]{2,63}")
_TOKEN = re.compile(
    # Capture the whole quoted href before interpreting braces inside formulas.
    r"""(?i)\bhref\s*=\s*(?:"[^"{$]*[{$][^"]*"|'[^'{$]*[{$][^']*')"""
    r"|(?<!\{)\{\{[A-Za-z_][A-Za-z_0-9]*\}\}(?!\})"
    r"|(?<!\{)\{[A-Za-z_][A-Za-z_0-9]*\}(?!\})"
    r"""|</?[A-Za-z](?:[^<>"']|"[^"]*"|'[^']*')*>"""
    r"|\$\$[^$]+\$\$"
    r"|\$[^$]+\$"
)
_ATTRIBUTE_PART = re.compile(r"""[^\s"']+|"[^"]*"|'[^']*'""")
_INNER_INLINE_VALID = re.compile(
    r"(?<!\{)\{\{[A-Za-z_][A-Za-z_0-9]*\}\}(?!\})"
    r"|(?<!\{)\{[A-Za-z_][A-Za-z_0-9]*\}(?!\})"
    r"|\$\$[^$]+\$\$"
    r"|\$[^$]+\$"
)
_LEFTOVER = re.compile(r"[{}$]")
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
    """Iterative DFS using identity-only type checks (safe with hostile metaclasses)."""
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
        cls = type(child)
        is_dict = cls is dict or cls is defaultdict or cls is OrderedDict
        if not (
            is_dict
            or cls is list
            or cls is tuple
            or cls is set
            or cls is frozenset
        ):
            continue
        identity = id(child)
        if identity in ancestors:
            return True
        if identity not in finished:
            ancestors.add(identity)
            values = dict.values(child) if is_dict else child
            stack.append((identity, iter(values)))
    return False


def _balanced_braces(text: str, *, allow_escaped: bool = False) -> bool:
    depth = 0
    index = 0
    length = len(text)
    while index < length:
        char = text[index]
        if allow_escaped and char == "\\" and index + 1 < length:
            index += 2
            continue
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth < 0:
                return False
        index += 1
    return depth == 0


def _valid_attribute_part(text: str) -> bool:
    pos = 0
    for match in _INNER_INLINE_VALID.finditer(text):
        if _LEFTOVER.search(text, pos, match.start()):
            return False
        inner = match.group(0)
        if inner.startswith("$") and not _valid_token(inner):
            return False
        pos = match.end()
    return _LEFTOVER.search(text, pos) is None


def _valid_token(token: str) -> bool:
    """Validate that {, }, and $ delimiters inside a matched token are well-formed."""
    if token.startswith("$$") and token.endswith("$$") and len(token) >= 5:
        return _balanced_braces(token[2:-2], allow_escaped=True)
    if token.startswith("$") and token.endswith("$") and len(token) >= 3:
        return _balanced_braces(token[1:-1], allow_escaped=True)
    if token.startswith("<") or token.lower().startswith("href"):
        # A dollar in one attribute cannot close a formula in another.
        return all(
            _valid_attribute_part(part.group())
            for part in _ATTRIBUTE_PART.finditer(token)
        )
    return True


def _extract_tokens(text: str) -> list[str] | None:
    """Return ordered valid tokens, or None if {, }, or $ is unbalanced anywhere."""
    tokens = []
    pos = 0
    for match in _TOKEN.finditer(text):
        if _LEFTOVER.search(text, pos, match.start()):
            return None
        token = match.group(0)
        if not _valid_token(token):
            return None
        tokens.append(token)
        pos = match.end()
    if _LEFTOVER.search(text, pos):
        return None
    return tokens


def placeholders_preserved(before: str, after: str) -> bool:
    """Retain the exact token sequence and reject unbalanced {, }, or $ delimiters."""
    if type(before) is not str or type(after) is not str:
        return False
    before_tokens = _extract_tokens(before)
    if before_tokens is None:
        return False
    after_tokens = _extract_tokens(after)
    if after_tokens is None:
        return False
    return before_tokens == after_tokens
