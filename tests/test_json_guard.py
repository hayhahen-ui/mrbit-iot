import pytest

from learning_gates.json_guard import (
    has_cycle, loads_strict, placeholders_preserved, validate_id,
)


def test_strict_json_preserves_types_and_independent_scopes():
    data = loads_strict(
        '[{"x":999999999}, {"x":-999999999}, true, null, 1.25, -9.999e8, "1e400"]'
    )
    assert data == [{"x": 999999999}, {"x": -999999999}, True, None, 1.25, -999900000, "1e400"]
    assert type(data[0]["x"]) is int
    assert type(data[4]) is float


@pytest.mark.parametrize("text", [
    '{"name":null,"name":false}',
    '[{"a":[{"nested":{"b":2,"b":2}}]}]',
    r'{"x":1,"\u0078":2}',
])
def test_duplicate_decoded_key_at_any_depth(text):
    with pytest.raises(ValueError, match="duplicate key"):
        loads_strict(text)


@pytest.mark.parametrize("token", [
    "1000000000", "-1000000000", "1000000000.0", "-1000000000.01",
    "1e9", "-1E+9", "10.0e8", "1e400", "-1e400", "NaN", "Infinity", "-Infinity",
    pytest.param("1" * 10000, id="ten-thousand-digits"),
])
def test_all_number_syntaxes_are_bounded(token):
    with pytest.raises(ValueError):
        loads_strict('{"a": [0, ' + token + "]}")


@pytest.mark.parametrize("value", [b"{}", bytearray(b"[]"), {}, 0, False, None])
def test_json_requires_str(value):
    with pytest.raises(TypeError):
        loads_strict(value)


@pytest.mark.parametrize("value", ["abc", "a12", "a_-", "g03-001", "z" * 64])
def test_valid_id(value):
    assert validate_id(value) is True


@pytest.mark.parametrize("value", [
    "aa", "z" * 65, "1aa", "Aaa", "_ab", "abc\n", "ab\u0661", "a\u200bb", "a bc",
    "abé", "a.b", "", [], {}, None,
])
def test_invalid_id(value):
    assert validate_id(value) is False


def test_dag_sharing_is_not_a_cycle_even_at_depth():
    leaf = []
    subtree = leaf
    for _ in range(3000):
        subtree = (subtree, {"shared": subtree})
    assert has_cycle(subtree) is False
    leaf.append(subtree)
    assert has_cycle(subtree) is True


def test_direct_cycle_and_shared_sibling():
    parent = {}
    nodes = [parent, parent]
    assert has_cycle(nodes) is False
    parent["self"] = parent
    assert has_cycle(nodes) is True
    assert has_cycle(0) is False


def test_placeholders_must_preserve_exact_order():
    assert placeholders_preserved(
        'Mời {{user}} <b title="a > b">{count}</b> $x+1$',
        'Invite {{user}} <b title="a > b">{count}</b> for $x+1$',
    ) is True
    assert placeholders_preserved(
        'Mời {{user}} <b title="a > b">{count}</b> $x+1$',
        '$x+1$ <b title="a > b">{count}</b> for {{user}}',
    ) is False


@pytest.mark.parametrize("before,after", [
    ("{name}", "{name} {name}"),
    ("{a} {a}", "{a}"),
    ("{a}", "{a} {a}"),
    ("{a} {b}", "{b} {a}"),
    ("Xin chào {name}", "Hello {name} {extra}"),
    ("", "{extra}"),
    ("{{a}}", "{a}"),
    ("{a}", "{{a}}"),
    ("{a}", "{{a}"),
    ("{{a}}", "{{{a}}}"),
    ("{a_b1}", "{a_b2}"),
    ("<b>hello</b>", "<b>hi"),
    ("<i>hi</i>", "<i>hi</b>"),
    ("<br/>", ""),
    ('<b title="{x}">{y}</b>', '<b title="{y}">{x}</b>'),
    ('<b title="a > b">', '<b title="a > c">'),
    ("$x+1$", "$x+2$"),
    ("$1+{x}$ $2+{y}$", "$1+{y}$ $2+{x}$"),
    ("$x$ $x$", "$x$"),
    ("$x$ $y$", "$y$ $x$"),
    ('href="{url}"', "{url}"),
    ('href="{url}"', "href={url}"),
    ("href='{url}'", "{url}"),
    ('href="{url}"', "href='{url}'"),
    ('href="{{url}}"', "{{url}}"),
    ('href="https://example.com/{id}"', "href=https://example.com/{id}"),
    ('href="a>b/{url}"', "{url}"),
    ('href="a>b/{url}"', "href=a>b/{url}"),
    ("href='a>b/{url}'", "{url}"),
    ('href="a>b/{{url}}"', "{{url}}"),
    ('href="a>b/{url}}"', 'href="a>b/{url}}"'),
    ('href="a<b/{url}"', "{url}"),
    ('href="a\nb/{url}"', "{url}"),
    ("href='a<b/{url}'", "{url}"),
    ("href='a\nb/{url}'", "{url}"),
    ('<a href="a<b/{url}">x</a>', "{url}"),
    ('<a href="a\nb/{url}">x</a>', "{url}"),
    ('href="https://a.com/$x/{url}"', 'href="https://a.com/$x/{url}"'),
    ("{name}", "{name} {{name}"),
    ("{{name}", "{{name}"),
    ("{name}}", "{name}}"),
    ("} {name}", "} {name}"),
    ("{name}", "{name} {"),
    ("{na{me}}", "{na{me}}"),
    ('<b title="{na{me}}"></b>', '<b title="{na{me}}"></b>'),
    ('<a href="{url">', '<a href="{url">'),
    ('<a href="{url">x">', '<a href="{url">x">'),
    ('<b title="$x{y$"></b>', '<b title="$x{y$"></b>'),
    ('<b title="$x"></b>', '<b title="$x"></b>'),
    ("$x+1$", "$$x+1$"),
    ("$x$", "$x$$"),
    ("$x{y$", "$x{y$"),
    ("${x$", "${x$"),
    ("$x}$", "$x}$"),
    ("$$x{y$$", "$$x{y$$"),
    (r"$\{a}$", r"$\{a}$"),
    ("$$x+1$$", "$x+1$"),
    ("$$x+1$$", "$$x+1$"),
    ("$$x+1$", "$$x+1$"),
    ("$$", "$$"),
    ("a $ b", "a $ b"),
    (None, "hi"),
    ("ok", []),
])
def test_lost_or_changed_token(before, after):
    assert placeholders_preserved(before, after) is False


def test_href_placeholder_preserved_when_unchanged():
    assert placeholders_preserved('Xem href="{url}" nhé', 'See href="{url}" please') is True
    assert placeholders_preserved('Xem href="a>b/{url}" nhé', 'See href="a>b/{url}" please') is True
    assert placeholders_preserved("Xem href='a>b/{url}' nhé", "See href='a>b/{url}' please") is True
    assert placeholders_preserved('Xem href="a<b/{url}" nhé', 'See href="a<b/{url}" please') is True
    assert placeholders_preserved('Xem href="a\nb/{url}" nhé', 'See href="a\nb/{url}" please') is True
    assert placeholders_preserved("Xem href='a<b/{url}' nhé", "See href='a<b/{url}' please") is True
    assert placeholders_preserved("Xem href='a\nb/{url}' nhé", "See href='a\nb/{url}' please") is True
    assert placeholders_preserved('<a href="{url}">x</a>', '<a href="{url}">y</a>') is True
    assert placeholders_preserved('<a href="a>b/{url}">x</a>', '<a href="a>b/{url}">y</a>') is True
    assert placeholders_preserved('<a href="a<b/{url}">x</a>', '<a href="a<b/{url}">y</a>') is True
    assert placeholders_preserved('<a href="a\nb/{url}">x</a>', '<a href="a\nb/{url}">y</a>') is True


@pytest.mark.parametrize("href_quote", ['"', "'"])
@pytest.mark.parametrize("title_quote", ['"', "'"])
@pytest.mark.parametrize("delimiter", ["$", "$$"])
def test_math_cannot_span_html_attributes(href_quote, title_quote, delimiter):
    href = f'href={href_quote}{{u}}{delimiter}{href_quote}'
    for value in (f"{delimiter}x", f"x{delimiter}"):
        tag = f'<a {href} title={title_quote}{value}{title_quote}>'
        assert placeholders_preserved(tag + "A</a>", tag + "B</a>") is False

    formula = f"{delimiter}x{delimiter}"
    tag = f'<a href={href_quote}{{u}}{href_quote} title={title_quote}{formula}{title_quote}>'
    assert placeholders_preserved(tag + "A</a>", tag + "B</a>") is True


@pytest.mark.parametrize("quote", ['"', "'"])
@pytest.mark.parametrize("placeholder", ["{url}", "{{url}}"])
@pytest.mark.parametrize("index", ["1", "12", "i+1"])
def test_standalone_href_with_math_subscript(quote, placeholder, index):
    value = f"q/{placeholder}/$x_{{{index}}}$"
    href = f"href={quote}{value}{quote}"
    assert placeholders_preserved(href, f"href={value}") is False
    assert placeholders_preserved("Xem " + href, "See " + href) is True


def test_display_math_and_prose_angle_brackets():
    assert placeholders_preserved("Tính $$x+1$$", "Compute $$x+1$$") is True
    assert placeholders_preserved(r"Tính $\frac{a}{b}$", r"Compute $\frac{a}{b}$") is True
    assert placeholders_preserved(r"Tính $\{a\}$", r"Compute $\{a\}$") is True
    assert placeholders_preserved(r'<b title="$\frac{a}{b}$">x</b>', r'<b title="$\frac{a}{b}$">y</b>') is True
    assert placeholders_preserved("Nếu a > b thì {name}", "If a > b then {name}") is True
