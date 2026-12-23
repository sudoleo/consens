"""page_has_diagram, page_has_code and page_has_shapes decide whether a
public page loads diagram-render.js, code-highlight.js and answer-shapes.js,
and public_markdown marks the blocks they read."""

from pathlib import Path

from jinja2 import Environment

from app.core.answer_assets import contains_code, contains_diagram, contains_shapes, register_answer_globals
from app.services.public_markdown import render_public_markdown

FENCE = "```"


def _block(source, language="mermaid", fence=FENCE):
    return f"{fence}{language}\n{source}\n{fence}"


def test_only_a_closed_mermaid_block_keeps_its_mark():
    html = render_public_markdown(f"Text\n\n{_block('flowchart LR\n  A --> B')}\n\nEnd")
    assert '<pre><code class="language-mermaid">flowchart LR\n  A --&gt; B\n</code></pre>' in html
    assert contains_diagram(html)
    # As in the app (markdown-stream.js fenceClosed): half a diagram is code.
    cut_off = render_public_markdown(f"Text\n\n{FENCE}mermaid\nflowchart LR\n  A --> B")
    assert "language-mermaid" not in cut_off and "<pre><code>flowchart LR" in cut_off
    # A language nothing on the page reads carries no class.
    for other in (_block("+[>+<-]", "brainfuck"), _block("pie", "mermaidjs"), "    indented code", _block("plain", "")):
        assert "class=" not in render_public_markdown(other)


def test_a_closed_block_in_a_known_language_keeps_it_for_its_syntax_tones():
    html = render_public_markdown(f"Text\n\n{_block('print(1)', 'Python title')}")
    assert '<pre><code class="language-python">print(1)\n</code></pre>' in html
    assert contains_code(html) and not contains_diagram(html)
    assert 'class="language-c++"' in render_public_markdown(_block("int x;", "c++"))
    # Cut off inside the block: plain, as in the app.
    cut_off = render_public_markdown(f"{FENCE}python\nprint(1)")
    assert "class=" not in cut_off and not contains_code(cut_off)
    # A diagram is no code to highlight: a page of only diagrams loads no highlighter.
    assert not contains_code(render_public_markdown(_block("pie")))


def test_a_diagram_is_found_whatever_the_fence_and_wherever_it_stands():
    for text in (_block("pie", "Mermaid"), _block("pie", "mermaid title", fence="~~~~"),
                 "> " + _block("pie").replace("\n", "\n> "),
                 "- item\n\n  " + _block("pie").replace("\n", "\n  ")):
        assert 'class="language-mermaid"' in render_public_markdown(text), text


def test_a_model_cannot_write_the_mark_itself():
    # html=False: markup in the answer is text, and nh3 keeps no other class.
    html = render_public_markdown('<pre><code class="language-mermaid">pie</code></pre>\n\n`x`{.language-python}')
    assert "<code class=" not in html


ICON = '<svg viewBox="0 0 24 24">\n  <path d="M12 2v20"/>\n</svg>'


def test_an_svg_is_a_picture_however_the_answer_wrote_it():
    picture = '<pre><code class="language-svg">&lt;svg viewBox="0 0 24 24"&gt;\n  &lt;path d="M12 2v20"/&gt;\n&lt;/svg&gt;\n</code></pre>'
    # A ```svg block, an ```xml block or one without a language whose code is an <svg> element,
    # and an <svg> element in the text itself, nested <svg> and blank lines inside included.
    for text in (_block(ICON, "svg"), _block(ICON, "xml"), _block(ICON, ""), f"Here:\n{ICON}\nAfter."):
        html = render_public_markdown(text)
        assert picture in html, text
        assert contains_diagram(html) and not contains_code(html), text
    assert 'class="language-svg"' in render_public_markdown(_block(f'<?xml version="1.0"?>\n<!-- logo -->\n{ICON}', "xml"))
    nested = render_public_markdown('<svg viewBox="0 0 9 9">\n\n  <svg x="1"><rect/></svg>\n\n</svg>\n\nEnd')
    assert nested.count("<pre>") == 1 and "  &lt;svg x=" in nested and "<p>End</p>" in nested
    # Other markup stays code or text: an ```xml document, HTML that holds an <svg>, an element
    # mentioned in a sentence or one the answer never closed.
    assert 'class="language-xml"' in render_public_markdown(_block("<note/>", "xml"))
    assert 'class="language-html"' in render_public_markdown(_block(ICON, "html"))
    assert "<pre>" not in render_public_markdown("Use the <svg> element.")
    assert "<pre>" not in render_public_markdown('<svg viewBox="0 0 1 1">\n<rect/>')
    # An internal subset could declare entities: no picture.
    assert "language-svg" not in render_public_markdown(_block(f'<!DOCTYPE svg [<!ENTITY a "b">]>\n{ICON}', "xml"))
    # Its attributes may begin on the next line; in a quote it is a picture too.
    assert picture.replace(" viewBox", "\n viewBox") in render_public_markdown(ICON.replace(" viewBox", "\n viewBox"))
    assert contains_diagram(render_public_markdown("> " + ICON.replace("\n", "\n> ")))


def test_words_after_an_svg_on_its_line_are_the_paragraph_below_it():
    # tests/js/markdown-svg.test.mjs reads the same text in the app.
    html = render_public_markdown('<svg width="10" height="10"><circle r="5"/></svg> **Online**\nNext line.')
    assert '&lt;circle r="5"/&gt;&lt;/svg&gt;\n</code></pre>\n<p><strong>Online</strong></p>' in html
    assert "<p>Next line.</p>" in html
    # On the element's last line too, and its markup stays text.
    html = render_public_markdown(f"{ICON[:-6]}</svg>  then <b>this</b>")
    assert contains_diagram(html) and "<p>then &lt;b&gt;this&lt;/b&gt;</p>" in html


def test_unclosed_svg_tags_render_a_share_page_at_once():
    """A share page renders its answer on every request, without a cache:
    lines that each begin an <svg> never closed were each counted to the
    end of the text (2,000 lines took 10 s), and a line of "<svg " was read
    from each of them to its end."""
    import time
    for text in ("<svg>\n" * 2000, "<svg " * 4000, "Text.\n<svg x>\n" * 1000):
        started = time.perf_counter()
        html = render_public_markdown(text)
        assert time.perf_counter() - started < 2, text[:12]
        assert "<pre>" not in html


def test_nested_context_values_are_scanned():
    mark = '<pre><code class="language-mermaid">pie\n</code></pre>'
    assert contains_diagram({"turns": [{"answer_html": mark}]})
    assert not contains_diagram({"count": 3, "items": ("<pre><code>pie</code></pre>", None), "flag": True})
    assert contains_code({"turns": [{"answer_html": '<pre><code class="language-sql">select 1\n</code></pre>'}]})
    assert not contains_code({"turns": [{"answer_html": mark}], "count": 3})


def test_jinja_globals_see_route_context_and_includes():
    env = Environment()

    class Templates:
        pass

    templates = Templates()
    templates.env = env
    register_answer_globals(templates)
    page = env.from_string("{{ 'diagrams' if page_has_diagram() else '' }}{{ 'code' if page_has_code() else '' }}")
    assert page.render(answer_html="<p>plain</p><pre><code>x</code></pre>") == ""
    assert page.render(answer_html='<pre><code class="language-mermaid">pie\n</code></pre>') == "diagrams"
    assert page.render(answer_html='<pre><code class="language-ts">let a;\n</code></pre>') == "code"


def test_a_table_or_a_numbered_list_loads_the_shapes_and_keeps_every_word():
    table = render_public_markdown("| Dafür | Dagegen |\n|---|---|\n| Spart Betriebskosten | Teurer in der Anschaffung |")
    steps = render_public_markdown("1. **Fragen.** Drei Angebote.\n2. **Antragen.** Vor dem Auftrag.")
    # The server writes the plain table and list; the page draws them, so a crawler reads every word.
    assert "<table>" in table and "Teurer in der Anschaffung" in table and contains_shapes(table)
    assert "<ol>" in steps and "Fragen." in steps and contains_shapes({"turns": [{"answer_html": steps}]})
    assert not contains_shapes(render_public_markdown("- one\n- two\n\nText"))


def test_an_answer_from_the_right_loads_the_script_that_sets_it_there():
    assert contains_shapes({"turns": [{"answer_html": render_public_markdown("مرحبا بالعالم.")}]})
    assert not contains_shapes(render_public_markdown("Grüße aus Köln – 12 €."))


def test_a_public_table_scrolls_instead_of_breaking_its_amounts():
    # "22.00/0 €" on a phone: .share-md breaks anywhere for long addresses.
    css = (Path(__file__).resolve().parents[1] / "static/css/public-pages.css").read_text(encoding="utf-8")
    assert ".share-md :is(th, td) { overflow-wrap: break-word; }" in css
    assert ".share-md .is-short { white-space: nowrap; }" in css
    assert ".share-md td:not(.is-short, .is-numeric) { min-width: 7rem; }" in css


def test_two_headed_bullet_sections_load_the_shapes():
    # Pros and cons as two sections stand side by side in the app
    # (answer-shapes.js facingSections); the page needs the script for it.
    facing = render_public_markdown("## Dafür\n\n- Spart Kosten\n- Leiser\n\n## Dagegen\n\n- Teurer\n- Braucht Platz")
    assert "<ul>" in facing and contains_shapes({"turns": [{"answer_html": facing}]})
    assert not contains_shapes(render_public_markdown("## Überblick\n\n- one\n- two\n\nText"))
