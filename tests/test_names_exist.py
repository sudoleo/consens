"""Every name a module uses exists: a missing import in a rarely used branch
shows only when that branch runs, and there it is often the error path."""
import builtins
import symtable
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODULE_NAMES = {"__file__", "__name__", "__doc__", "__annotations__", "__spec__", "__package__", "__path__"}


def tables(table):
    yield table
    for child in table.get_children():
        yield from tables(child)


def missing_names(source, name):
    """``["file:line name"]`` of the global names nothing in the module sets
    (the line is where their function begins)."""
    top = symtable.symtable(source, name, "exec")
    scopes = list(tables(top))
    known = set(dir(builtins)) | MODULE_NAMES
    known |= {symbol.get_name() for symbol in top.get_symbols()
              if symbol.is_assigned() or symbol.is_imported() or symbol.is_namespace()}
    known |= {symbol.get_name() for scope in scopes for symbol in scope.get_symbols()
              if symbol.is_declared_global() and symbol.is_assigned()}
    return [f"{name}:{scope.get_lineno()} {symbol.get_name()}" for scope in scopes for symbol in scope.get_symbols()
            if symbol.is_referenced() and (scope is top or symbol.is_global()) and symbol.get_name() not in known]


def test_no_module_uses_a_name_that_does_not_exist():
    files = [ROOT / "main.py", *sorted((ROOT / "app").rglob("*.py")), *sorted((ROOT / "scripts").rglob("*.py"))]
    assert len(files) > 200
    missing = [found for path in files
               for found in missing_names(path.read_text(encoding="utf-8-sig"), path.relative_to(ROOT).as_posix())]
    assert missing == []


def test_the_look_finds_a_missing_import_and_nothing_else():
    source = """
import logging
def rare():
    try:
        later()
    except ValueError as exc:
        logging.warning(shown(exc), [item for item in __file__])
def later():
    global counted
    counted = 1
class Kept:
    size = 1
    def grow(self): return counted + self.size
"""
    assert missing_names(source, "m.py") == ["m.py:3 shown"]
    assert missing_names("print(gone)", "m.py") == ["m.py:0 gone"]
