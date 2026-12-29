"""Screenshots of a small shop, as an agent would take them of what it built."""
STYLE = """
* { box-sizing: border-box; margin: 0; } body { background: #f6f1ea; color: #2c211b; font: 15px/1.45 -apple-system, "Helvetica Neue", sans-serif; }
header { display: flex; align-items: center; justify-content: space-between; padding: 14px 20px; background: #3a2820; color: #f6f1ea; font-weight: 600; letter-spacing: .02em; }
header span { font-weight: 400; font-size: 13px; opacity: .8; } main { padding: 20px; } h1 { font: 600 26px/1.2 Georgia, serif; margin-bottom: 14px; }
.row { display: flex; align-items: center; gap: 12px; padding: 11px 0; border-bottom: 1px solid #e2d8cb; } .row b { margin-left: auto; font-weight: 600; }
.free b { color: #2f7a55; } .sum { font-weight: 600; font-size: 17px; border: 0; } .go { margin-top: 12px; padding: 13px; border-radius: 9px; background: #a4552b; color: #fff; text-align: center; font-weight: 600; }
.grid { display: grid; grid-template-columns: repeat(var(--columns), 1fr); gap: 14px; } .card { background: #fff; border-radius: 12px; overflow: hidden; } .card div { padding: 10px 12px 12px; } .card small { color: #87766a; }
.card svg { display: block; width: 100%; background: var(--ground); } .hero { padding: 26px 22px; border-radius: 14px; background: linear-gradient(110deg, #3a2820, #7d4a2e); color: #f6f1ea; margin-bottom: 16px; }
.hero h1 { margin: 0 0 6px; font-size: 29px; }
"""
BAG = """<div class="card" style="--ground: {ground}"><svg viewBox="0 0 160 120"><path d="M56 24h48l6 14v66a6 6 0 0 1-6 6H56a6 6 0 0 1-6-6V38z" fill="{bag}"/><path d="M50 38h60l-6-14H56z" fill="#0002"/>
<rect x="62" y="54" width="36" height="34" rx="3" fill="#f6f1ea"/><ellipse cx="80" cy="67" rx="7" ry="9.5" fill="{bag}" transform="rotate(28 80 67)"/><path d="M77 59c5 5 1 11 6 16" stroke="#f6f1ea" stroke-width="1.5" fill="none"/></svg><div>{name}<br><small>{price}</small></div></div>"""
BAGS = "".join(BAG.format(name=name, price=price, ground=ground, bag=bag) for name, price, ground, bag in (
    ("Hausmischung", "14,90 €", "#eadfce", "#7d4a2e"), ("Äthiopien Sidamo", "17,50 €", "#dfe5dc", "#3f5b4a"), ("Espresso Nacht", "15,90 €", "#e6dada", "#3a2820"), ("Kolumbien Huila", "16,50 €", "#efe0c8", "#b0682f")))
HEAD = "<header>Rösterei am Markt<span>Kaffee &nbsp; Über uns &nbsp; Warenkorb</span></header>"


def cart(rows, shipping, total):
    lines = "".join(f'<div class="row">{name}<b>{price}</b></div>' for name, price in rows)
    return f'{HEAD}<main><h1>Warenkorb</h1>{lines}<div class="row{" free" if shipping == "kostenlos" else ""}">Versand<b>{shipping}</b></div><div class="row sum">Summe<b>{total}</b></div><div class="go">Zur Kasse</div></main>'


def home(columns):
    return f'{HEAD}<main style="--columns: {columns}"><div class="hero"><h1>Frisch für den Frühling</h1>Zwei neue Röstungen, ab 50 € versandkostenfrei.</div><div class="grid">{BAGS}</div></main>'


PAGES = {
    "warenkorb.png": (480, 380, cart([("Hausmischung, 500 g", "14,90 €")], "4,90 €", "19,80 €")),
    "warenkorb-frei.png": (480, 380, cart([("Hausmischung, 500 g × 3", "44,70 €"), ("Filterpapier", "8,00 €")], "kostenlos", "52,70 €")),
    "startseite.png": (900, 460, home(4)),
    "startseite-handy.png": (390, 700, home(2)),
    "roestungen.png": (640, 420, f'{HEAD}<main style="--columns: 4"><h1>Unsere Röstungen</h1><div class="grid">{BAGS}</div></main>'),
}


def taken(browser, folder):
    """Each of PAGES as a file of the shop."""
    context = browser.new_context(device_scale_factor=2)
    page = context.new_page()
    for name, (width, height, body) in PAGES.items():
        page.set_viewport_size({"width": width, "height": height})
        page.set_content(f"<!doctype html><meta charset=utf-8><style>{STYLE}</style>{body}")
        page.screenshot(path=folder / name)
    context.close()
