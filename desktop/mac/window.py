"""Finder resolves the background relative to the mounted volume, even after a rename."""
import sys
from pathlib import Path

from ds_store import DSStore
from mac_alias import Alias

volume = Path(sys.argv[1])
with DSStore.open(str(volume / ".DS_Store"), "w+") as store:
    store["."]["vSrn"] = ("long", 1)
    store["."]["icvl"] = (b"type", "icnv")
    store["."]["bwsp"] = {
        "WindowBounds": "{{220, 150}, {560, 368}}",
        "ShowStatusBar": False, "ShowToolbar": False, "ShowPathbar": False,
        "ShowSidebar": False, "ContainerShowSidebar": False, "ShowTabView": False,
        "PreviewPaneVisibility": False, "SidebarWidth": 0,
    }
    store["."]["icvp"] = {
        "viewOptionsVersion": 1, "arrangeBy": "none", "labelOnBottom": True,
        "showIconPreview": True, "showItemInfo": False, "textSize": 14.0, "iconSize": 112.0,
        "gridOffsetX": 0.0, "gridOffsetY": 0.0, "gridSpacing": 100.0,
        "scrollPositionX": 0.0, "scrollPositionY": 0.0,
        "backgroundType": 2,
        "backgroundImageAlias": Alias.for_file(str(volume / ".background.tiff")).to_bytes(),
    }
    store["consens.app"]["Iloc"] = (280, 161)
