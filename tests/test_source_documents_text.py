"""The text of a page (source_documents.extract_document): the lines a reader
sees, one per heading, paragraph, list item and table row."""
import pytest
from bs4 import BeautifulSoup

from app.services.source_documents import FetchLimits, _page_text, extract_document

BLOCKS = ["h1", "h2", "h3", "h4", "p", "li", "tr", "section", "br"]


def lines(text):
    return [" ".join(line.split()) for line in text.splitlines() if line.strip()]


def by_inserting(markup):
    """The same lines, found by putting a break beside each block in the tree."""
    soup = BeautifulSoup(markup, "html.parser")
    for node in soup.find_all(BLOCKS):
        node.insert_before("\n")
        node.insert_after("\n")
    return lines(soup.get_text(" ", strip=False))


@pytest.mark.parametrize("markup", [
    "<h1>Title</h1><p>One <b>bold</b> word.</p><p>Two</p>tail",
    "<ul><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ul>",
    "<table><tr><th>Year</th><td>2026</td></tr><tr><td>x<td>y<tr><td>unclosed</table>after",
    "one<br>two<br/>three<br><br>four",
    "<section>a<!-- a comment --><p>b</p><![CDATA[c]]>d</section>",
    "<div>5&nbsp;%<span>of</span> all</div><p></p><h2> spaced   out </h2>",
    "<p>open<p>paragraphs<p>nest",
    "<template><p>not shown</p></template><p>shown</p>",
    "",
])
def test_a_page_is_read_line_by_line(markup):
    assert lines(_page_text(BeautifulSoup(markup, "html.parser"))) == by_inserting(markup)


def test_a_long_page_of_unclosed_cells_is_read_whole():
    """Valid HTML, and nested as deep as it is long: no recursion."""
    page = "<table>" + "".join(f"<tr><td>Row {number}<td>{number * 2}" for number in range(3000)) + "</table>"
    document = extract_document("https://example.org/", page.encode(), "text/html", {}, False, FetchLimits())
    read = document["text"].split("\n")
    assert read[0] == "Row 0 0" and read[-1] == "Row 2999 5998" and len(read) == 3000
