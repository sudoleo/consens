//! The menu of the symbol. The system draws it: it is there at once on any
//! computer and costs nothing while it is closed.
use tray_icon::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem};

use crate::system;
use crate::view;

/// "&" marks a letter for the keyboard in the system's menus.
fn plain(text: &str) -> String {
    text.replace('&', "&&")
}

pub fn build(shown: &view::Menu) -> Menu {
    let menu = Menu::new();
    let add = |item: &dyn IsMenuItem| {
        let _ = menu.append(item);
    };
    for work in &shown.works {
        add(&*system::work_item(work, &plain));
    }
    for group in &shown.groups {
        if !menu.items().is_empty() {
            add(&PredefinedMenuItem::separator());
        }
        for item in group {
            let enabled = !item.command.is_empty();
            match item.checked {
                Some(checked) => add(&CheckMenuItem::with_id(&item.command, plain(&item.text), true, checked, None)),
                None => match system::special_item(item, &plain) {
                    Some(special) => add(&*special),
                    None => add(&MenuItem::with_id(&item.command, plain(&item.text), enabled, None)),
                },
            }
        }
    }
    system::adorn(&menu, shown);
    menu
}
