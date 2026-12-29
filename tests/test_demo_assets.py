"""The demo's files and the numbers its texts quote come from one model.

static/demo.js plays a turn in which the agent calculates whether to buy or
keep renting a flat, shares a chart and a spreadsheet (static/demo/, written
by scripts/demo_assets.py) and its reviewers mark a mistake that flips the
result. Every number the answer and the notes quote must be the model's, and
the files the demo loads must be there.
"""
import importlib.util
import json
import re
import sys
import zipfile
from dataclasses import replace
from pathlib import Path
from xml.dom import minidom

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
DEMO = (ROOT / "static" / "demo.js").read_text(encoding="utf-8") + (
    ROOT / "static" / "js" / "demo-scenario.js"
).read_text(encoding="utf-8")


def _assets():
    spec = importlib.util.spec_from_file_location("demo_assets", ROOT / "scripts" / "demo_assets.py")
    module = importlib.util.module_from_spec(spec)
    # Its dataclasses look their module up while they are made.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_the_answer_and_the_notes_quote_the_model():
    assets = _assets()
    agent = assets.Inputs()
    rows = assets.years(agent)
    checked = replace(agent, tax=0.055)
    updated = assets.years(checked)
    assert round(assets.costs(checked) - assets.costs(agent)) == 6200
    assert "€6,200 to the purchase costs" in DEMO
    assert round(rows[agent.stay].lead, -2) == 9200
    assert "buying comes out about €9,200 ahead" in DEMO
    assert assets.ahead_from(rows) == 9
    assert round(updated[agent.stay].lead) == -745
    assert "renting comes out about €745 ahead" in DEMO
    assert assets.ahead_from(updated) == 13
    assert round(updated[15].debt, -3) == 161000
    assert "about €161,000" in DEMO
    assert assets.ahead_from(assets.years(replace(checked, value_growth=0.01))) == 26
    assert "in year 26" in DEMO
    shown = json.loads(re.search(r"const DEMO_LEADS = (\[[^;]+\]);", DEMO)[1])
    assert shown == [round(row.lead) for row in updated[5:21]]


def test_the_files_the_demo_loads_are_there():
    folder = ROOT / "static" / "demo"
    for lang in ("en", "de"):
        for ending in ("png", "pdf", "xlsx"):
            path = folder / f"buy-vs-rent.{lang}.{ending}"
            assert path.is_file() and path.stat().st_size > 1000, path
            if ending != "png":
                assert f"/static/demo/buy-vs-rent.${{lang}}.{ending}" in DEMO
        assert (folder / f"buy-vs-rent.{lang}.pdf").read_bytes().startswith(b"%PDF")
        # The PDF preview embeds the chart of the checked calculation.
        with Image.open(folder / f"buy-vs-rent.{lang}.png") as chart:
            assert chart.size == (1600, 1000)
        # A real spreadsheet: every part is XML, the 30 years are formulas.
        with zipfile.ZipFile(folder / f"buy-vs-rent.{lang}.xlsx") as book:
            for name in book.namelist():
                minidom.parseString(book.read(name))
            cells = minidom.parseString(book.read("xl/worksheets/sheet1.xml")).getElementsByTagName("c")
            values = [float(v.firstChild.data) for c in cells if c.getAttribute("t") != "inlineStr"
                      for v in c.getElementsByTagName("v")]
            assert 0.055 in values and 0.035 not in values
            assert -745 in [round(n) for n in values]
            years = book.read("xl/worksheets/sheet2.xml").decode("utf-8")
            assert years.count("<f>") > 200


def test_the_demo_prints_the_models_years():
    """The command of the demo prints years of the model (DEMO_AGENT_YEARS)."""
    rows = _assets().years(_assets().Inputs())
    for year in (9, 12, 30):
        buying, renting = round(rows[year].buying), round(rows[year].savings)
        assert f"[{year}, {buying}, {renting}]" in DEMO
