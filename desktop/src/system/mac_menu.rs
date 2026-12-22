//! The menu with what a Mac's menus can do: symbols, a state at the right edge and a line with its own button.
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObjectProtocol};
use objc2::{AnyThread, MainThreadMarker, MainThreadOnly, msg_send, sel};
use objc2_app_kit::{
    NSAttributedStringNSStringDrawing, NSButton, NSColor, NSFont, NSFontAttributeName, NSFontWeightSemibold, NSForegroundColorAttributeName, NSImage, NSImageSymbolConfiguration, NSImageView, NSLineBreakMode, NSMenu,
    NSMenuItem, NSMutableParagraphStyle, NSParagraphStyleAttributeName, NSTextAlignment, NSTextField, NSTextTab, NSView,
};
use objc2_foundation::{NSArray, NSAttributedString, NSData, NSDictionary, NSMutableAttributedString, NSPoint, NSRect, NSSize, NSString};
use tray_icon::menu::{ContextMenu, IsMenuItem, Menu, MenuItem};

use super::mac::dark;
use crate::view::{self, Item, Work};

/// As wide as in the design; longer addresses are cut in the middle.
const WIDTH: f64 = 326.0;
/// Between the text's left edge and the right end of the state.
const TEXT: f64 = 254.0;

pub fn work_item(work: &Work, plain: &dyn Fn(&str) -> String) -> Box<dyn IsMenuItem> {
    Box::new(MenuItem::with_id(&work.stop.command, plain(&work.title), true, None))
}

pub fn special_item(_: &Item, _: &dyn Fn(&str) -> String) -> Option<Box<dyn IsMenuItem>> {
    None
}

pub fn adorn(menu: &Menu, shown: &view::Menu) {
    let (Some(menu), Some(main)) = (unsafe { menu.ns_menu().cast::<NSMenu>().as_ref() }, MainThreadMarker::new()) else { return };
    menu.setMinimumWidth(WIDTH);
    let mut at = 0;
    for work in &shown.works {
        if let Some(item) = menu.itemAtIndex(at) {
            item.setView(Some(&work_view(&item, work, main)));
        }
        at += 1;
    }
    for (index, group) in shown.groups.iter().enumerate() {
        if index > 0 || !shown.works.is_empty() {
            at += 1;
        }
        for entry in group {
            if let Some(item) = menu.itemAtIndex(at) {
                item.setImage(symbol(entry.icon).as_deref());
                // macOS 27 leaves symbols out of menus unless they are asked for; older ones do not know the question.
                if item.respondsToSelector(sel!(setPreferredImageVisibility:)) {
                    let visible: isize = 1;
                    let _: () = unsafe { msg_send![&*item, setPreferredImageVisibility: visible] };
                }
                if !entry.dot.is_empty() {
                    item.setAttributedTitle(Some(&standing(entry)));
                }
            }
            at += 1;
        }
    }
}

fn symbol(icon: &str) -> Option<Retained<NSImage>> {
    let name = match icon {
        "folder" => "folder",
        "lock" => "lock",
        "hand" => "hand.raised",
        "chat" => "bubble.left",
        "pause" => "pause.circle",
        "play" => "play.circle",
        "computer" => "laptopcomputer",
        "link" => "link",
        "down" => "arrow.down.circle",
        "power" => "power",
        "close" => "xmark",
        _ => return None,
    };
    NSImage::imageWithSystemSymbolName_accessibilityDescription(&NSString::from_str(name), None)
}

fn colour(light: (u8, u8, u8), dark_one: (u8, u8, u8)) -> Retained<NSColor> {
    let (red, green, blue) = if dark() { dark_one } else { light };
    NSColor::colorWithSRGBRed_green_blue_alpha(f64::from(red) / 255.0, f64::from(green) / 255.0, f64::from(blue) / 255.0, 1.0)
}

fn styled(text: &str, font: &NSFont, colour: &NSColor) -> Retained<NSAttributedString> {
    let (keys, values): ([&NSString; 2], [&AnyObject; 2]) = (unsafe { [NSFontAttributeName, NSForegroundColorAttributeName] }, [font, colour]);
    unsafe { NSAttributedString::initWithString_attributes(NSAttributedString::alloc(), &NSString::from_str(text), Some(&NSDictionary::from_slices(&keys, &values))) }
}

/// "Verbunden" on the left, dot and account at the right edge.
fn standing(entry: &Item) -> Retained<NSAttributedString> {
    let (font, small) = (NSFont::menuFontOfSize(0.0), NSFont::menuFontOfSize(12.0));
    let ink = NSColor::labelColor();
    let dim = NSColor::secondaryLabelColor();
    let dot = match entry.dot {
        "good" => colour((33, 120, 99), (109, 192, 164)),
        "attention" => colour((183, 121, 31), (224, 180, 92)),
        _ => dim.clone(),
    };
    let left = styled(&entry.text, &font, &ink);
    let room = TEXT - left.size().width - 30.0;
    let mut detail = entry.detail.clone();
    while styled(&detail, &small, &dim).size().width > room && detail.chars().count() > 8 {
        let letters: Vec<char> = detail.chars().filter(|letter| *letter != '…').collect();
        let half = (letters.len() - 1) / 2;
        detail = letters[..half].iter().chain(&['…']).chain(&letters[letters.len() - half..]).collect();
    }
    let line = NSMutableAttributedString::new();
    for part in [left, styled("\t", &font, &ink), styled("●", &NSFont::menuFontOfSize(8.0), &dot), styled(&if detail.is_empty() { String::new() } else { format!("  {detail}") }, &small, &dim)] {
        line.appendAttributedString(&part);
    }
    let style = NSMutableParagraphStyle::new();
    let stop = unsafe { NSTextTab::initWithTextAlignment_location_options(NSTextTab::alloc(), NSTextAlignment::Right, TEXT, &NSDictionary::new()) };
    style.setTabStops(Some(&NSArray::from_retained_slice(&[stop])));
    unsafe { line.addAttribute_value_range(NSParagraphStyleAttributeName, &style, (0..line.length()).into()) };
    Retained::into_super(line)
}

fn at(x: f64, y: f64, width: f64, height: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
}

/// What is running: whose program, which chat, since when, and the button that ends it.
fn work_view(item: &NSMenuItem, work: &Work, main: MainThreadMarker) -> Retained<NSView> {
    let row = NSView::initWithFrame(NSView::alloc(main), at(0.0, 0.0, WIDTH, 58.0));

    let tile = NSView::initWithFrame(NSView::alloc(main), at(14.0, 10.0, 38.0, 38.0));
    tile.setWantsLayer(true);
    if let Some(layer) = tile.layer() {
        layer.setBackgroundColor(Some(&NSColor::whiteColor().CGColor()));
        layer.setCornerRadius(10.0);
        layer.setBorderWidth(0.5);
        layer.setBorderColor(Some(&NSColor::separatorColor().CGColor()));
    }
    let picture: &[u8] = if work.provider == "claude" { include_bytes!("../../../static/icons/chat_icons/claude.png") } else { include_bytes!("../../../static/icons/chat_icons/chatgpt.png") };
    let logo = NSImageView::initWithFrame(NSImageView::alloc(main), at(8.0, 8.0, 22.0, 22.0));
    logo.setImage(NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(picture)).as_deref());
    tile.addSubview(&logo);
    row.addSubview(&tile);

    let words = [(&work.title, 29.0, NSFont::systemFontOfSize_weight(14.0, unsafe { NSFontWeightSemibold }), NSColor::labelColor()), (&work.text, 11.0, NSFont::systemFontOfSize(12.5), NSColor::secondaryLabelColor())];
    for (text, y, font, ink) in words {
        let label = NSTextField::labelWithString(&NSString::from_str(text), main);
        label.setFont(Some(&font));
        label.setTextColor(Some(&ink));
        label.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
        label.setFrame(at(62.0, y, WIDTH - 62.0 - 56.0, 18.0));
        row.addSubview(&label);
    }

    // The button does what choosing this line would do.
    let button = unsafe { NSButton::buttonWithTitle_target_action(&NSString::new(), item.target().as_deref(), item.action(), main) };
    button.setFrame(at(WIDTH - 46.0, 14.0, 30.0, 30.0));
    button.setBordered(false);
    button.setImage(NSImage::imageWithSystemSymbolName_accessibilityDescription(&NSString::from_str("stop.circle.fill"), Some(&NSString::from_str(&work.stop.text))).as_deref());
    let size = NSImageSymbolConfiguration::configurationWithPointSize_weight(26.0, 0.0);
    // The square in full, its circle only as a shade.
    button.setSymbolConfiguration(Some(&size.configurationByApplyingConfiguration(&NSImageSymbolConfiguration::configurationWithHierarchicalColor(&NSColor::labelColor()))));
    row.addSubview(&button);
    row
}
