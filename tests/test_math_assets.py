"""page_has_math decides whether a public page loads KaTeX.

A miss would show raw LaTeX until math-render.js loads KaTeX itself, so the
check has to cover every form math-render.js typesets.
"""

import json
from pathlib import Path

import pytest
from jinja2 import Environment

from app.core.math_assets import contains_math, register_math_globals


@pytest.mark.parametrize("text", [
    r"The map \(F:\mathbb C^3\to\mathbb C^3\)",
    r"\[ \det(DF)=-2 \]",
    "$$x^2$$",
    r"\begin{align} a &= b \end{align}",
    r"costs $5 and $x^2$ more",
    r"inline $\alpha$",
    r"escaped dollar inside $a\$b_1$",
    "Mit $K$ und $n = 240$ gerechnet",
    "3-SAT nicht in O(2^{εn})",
    "Wert (n+1)^{2}",
    "<p>s_{k} = 0</p>",
])
def test_formulas_are_found(text):
    assert contains_math(text)


@pytest.mark.parametrize("text", [
    "Photosynthese wandelt Licht in Energie um.",
    "6,7 Mrd. $ in Q1 gegenueber 6,7 Mrd. $ in Q2",
    "Price: $5 to $10",
    "Es kostet $5, $6 oder 7$ je Stueck.",
    "Preise in $/l und $/m sowie $HOME$",
    "a_b and c^d without dollars",
    "$x\ny_1$",
])
def test_plain_text_and_currency_are_not_math(text):
    assert not contains_math(text)


def test_nested_context_values_are_scanned():
    assert contains_math({"differences": [{"claim": r"we get \(x\)"}]})
    assert not contains_math({"count": 3, "items": ("a", None), "flag": True})


def test_jinja_global_sees_route_context_and_includes():
    env = Environment()

    class Templates:
        pass

    templates = Templates()
    templates.env = env
    register_math_globals(templates)
    env.globals["organization_jsonld"] = '{"name": "consens.io"}'
    page = env.from_string("{% if page_has_math() %}katex{% else %}none{% endif %}")
    assert page.render(answer_html="<p>plain</p>") == "none"
    assert page.render(answer_html=r"<p>\(x^2\)</p>") == "katex"
    local = env.from_string(r"{% set lead = '$$a$$' %}{{ 'katex' if page_has_math() else 'none' }}")
    assert local.render() == "katex"


def test_json_ld_escapes_do_not_count_as_latex():
    env = Environment()

    class Templates:
        pass

    templates = Templates()
    templates.env = env
    register_math_globals(templates)
    page = env.from_string("{{ 'katex' if page_has_math() else 'none' }}")
    escaped = r'{"text":"Kostet $5 f\u00fcr Kinder.\nSonst $10"}'
    assert contains_math(escaped)  # what the unfiltered scan would have said
    assert page.render(jsonld=escaped, answer_html="<p>Kostet $5 für Kinder.</p>") == "none"
    assert page.render(jsonld=escaped, answer_html=r"<p>\(x\)</p>") == "katex"


def test_formula_spans_are_the_formulas_math_render_sets():
    from app.core.math_assets import formula_spans

    text = r"It costs $5 and $10, $x \in [0, 1]$ and $$f([1])$$ and \( y_{[2]} \) and $K$ and $plain$."
    assert [text[start:end] for start, end in formula_spans(text)] == [
        r"$x \in [0, 1]$", "$$f([1])$$", r"\( y_{[2]} \)", "$K$"]


DOLLARS = json.loads((Path(__file__).parent / "fixtures" / "dollar-math.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("text", DOLLARS["formulas"])
def test_double_dollars_around_a_formula(text):
    from app.core.math_assets import math_spans

    assert [text[start:end] for start, end in math_spans(text)] == [text]
    assert contains_math(text)


@pytest.mark.parametrize("text", DOLLARS["prices"])
def test_double_dollars_are_also_a_price_class(text):
    from app.core.math_assets import formula_spans

    assert list(formula_spans(text)) == []
    assert not contains_math(text)
    # A formula further down is still one.
    after = text + "\n\n$$x^2 = 4$$"
    assert [after[start:end] for start, end in formula_spans(after)] == ["$$x^2 = 4$$"]


def test_a_share_page_keeps_a_table_of_price_classes():
    from app.services.public_markdown import render_public_markdown

    html = render_public_markdown(DOLLARS["prices"][0])
    assert "<td>$$</td>" in html and "<td>$$$</td>" in html and "<td>Pizza</td>" in html


def test_a_line_that_begins_with_a_price_class_is_a_sentence():
    from app.services.llm.consensus_engine import _enumerate_consensus_sentences

    answer = "$$ = 20–40 € je Person.\n\nDie Osteria ist gut.\n\n$$ x = 1 $$\n\nDanach geht es weiter."
    _, sentences = _enumerate_consensus_sentences(answer)
    assert sentences == ["$$ = 20–40 € je Person.", "Die Osteria ist gut.", "Danach geht es weiter."]
