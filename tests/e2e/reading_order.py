"""A screen reader and the Tab key follow the page, not the CSS."""

# What a card says and asks, in the order of the page and in the order it is seen: line by line, a line from the left.
READ_AND_SEEN = """card => {
  const parts = [...card.querySelectorAll('button, p, h2, td, th, dt, dd, pre, figcaption')].filter(node => node.checkVisibility() && node.textContent.trim() && !node.querySelector('button, p, td'));
  const place = new Map(parts.map(node => [node, node.getBoundingClientRect()]));
  const beside = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.height, b.height) / 2;
  const words = nodes => nodes.map(node => node.textContent.trim());
  return [words(parts), words([...parts].sort((one, two) => { const a = place.get(one), b = place.get(two); return beside(a, b) ? a.left - b.left : a.top - b.top; }))];
}"""


def read_as_seen(card):
    read, seen = card.evaluate(READ_AND_SEEN)
    assert read and read == seen, [read, seen]
    # The card stands over the message field, so it is read before it.
    assert card.evaluate("""card => { const field = document.getElementById('questionInput'); if (!card.closest('#agentHold') || !field) return true;
      return Boolean(card.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING); }""")
