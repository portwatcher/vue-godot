//! Godot key codes to the `key` and `code` values of the DOM.

use crate::input::Modifiers;

#[derive(Debug, Clone)]
pub struct Key {
    pub key: String,
    pub code: String,
    pub repeat: bool,
    pub modifiers: Modifiers,
    /// Text that the key types.
    pub text: Option<char>,
}

const SPECIAL: u32 = 1 << 22;

/// `key` and `code` of the keys above `SPECIAL`. An empty `code` equals `key`.
const NAMED: [(u32, &str, &str); 36] = [
    (0x01, "Escape", ""), (0x02, "Tab", ""), (0x03, "Tab", ""), (0x04, "Backspace", ""), (0x05, "Enter", ""),
    (0x06, "Enter", "NumpadEnter"), (0x07, "Insert", ""), (0x08, "Delete", ""), (0x09, "Pause", ""), (0x0a, "PrintScreen", ""),
    (0x0d, "Home", ""), (0x0e, "End", ""), (0x0f, "ArrowLeft", ""), (0x10, "ArrowUp", ""), (0x11, "ArrowRight", ""),
    (0x12, "ArrowDown", ""), (0x13, "PageUp", ""), (0x14, "PageDown", ""), (0x15, "Shift", "ShiftLeft"),
    (0x16, "Control", "ControlLeft"), (0x17, "Meta", "MetaLeft"), (0x18, "Alt", "AltLeft"), (0x19, "CapsLock", ""),
    (0x1a, "NumLock", ""), (0x1b, "ScrollLock", ""), (0x42, "ContextMenu", ""), (0x45, "Help", ""), (0x48, "GoBack", "BrowserBack"),
    (0x4c, "AudioVolumeDown", ""), (0x4d, "AudioVolumeMute", ""), (0x4e, "AudioVolumeUp", ""),
    (0x81, "*", "NumpadMultiply"), (0x82, "/", "NumpadDivide"), (0x83, "-", "NumpadSubtract"), (0x84, ".", "NumpadDecimal"),
    (0x85, "+", "NumpadAdd"),
];

const PUNCTUATION: [(char, &str); 12] = [
    (' ', "Space"), ('-', "Minus"), ('=', "Equal"), ('[', "BracketLeft"), (']', "BracketRight"), ('\\', "Backslash"),
    (';', "Semicolon"), ('\'', "Quote"), ('`', "Backquote"), (',', "Comma"), ('.', "Period"), ('/', "Slash"),
];

fn named(code: u32) -> Option<(String, String)> {
    let low = code.checked_sub(SPECIAL)?;
    if (0x1c..=0x3e).contains(&low) {
        let name = format!("F{}", low - 0x1b);
        return Some((name.clone(), name));
    }
    if (0x86..=0x8f).contains(&low) {
        return Some(((low - 0x86).to_string(), format!("Numpad{}", low - 0x86)));
    }
    let (_, key, code) = NAMED.iter().find(|(n, ..)| *n == low)?;
    Some(((*key).to_string(), if code.is_empty() { key } else { code }.to_string()))
}

impl Key {
    /// `keycode` follows the layout, `physical` the position on a US keyboard, `unicode` is the typed character.
    pub fn new(keycode: u32, physical: u32, unicode: u32, repeat: bool, modifiers: Modifiers) -> Key {
        let typed = char::from_u32(unicode).filter(|c| !c.is_control() && unicode != 0);
        let place = if physical == 0 { keycode } else { physical };
        let code = named(place).map(|(_, code)| code).or_else(|| {
            let c = char::from_u32(place)?;
            match c {
                'A'..='Z' => Some(format!("Key{c}")),
                '0'..='9' => Some(format!("Digit{c}")),
                _ => PUNCTUATION.iter().find(|(p, _)| *p == c).map(|(_, name)| (*name).to_string()),
            }
        });
        // The keypad types characters as well, the other named keys do not.
        let key = match (named(keycode), typed) {
            (Some((name, _)), _) if name.len() > 1 => name,
            (_, Some(c)) => c.to_string(),
            (Some((name, _)), None) => name,
            (None, None) => match char::from_u32(keycode).filter(|c| !c.is_control()) {
                Some(c) if modifiers.shift => c.to_string(),
                Some(c) => c.to_lowercase().to_string(),
                None => "Unidentified".to_string(),
            },
        };
        let types = key.chars().count() == 1 && !modifiers.meta && (!modifiers.ctrl || modifiers.alt);
        let text = typed.filter(|_| types);
        Key { key, code: code.unwrap_or_default(), repeat, modifiers, text }
    }

    /// Cmd and a letter on Apple systems, Ctrl and a letter elsewhere.
    pub fn is_command(&self) -> bool {
        let m = self.modifiers;
        let held = if cfg!(target_vendor = "apple") { m.meta && !m.ctrl } else { m.ctrl && !m.alt };
        held && self.key.chars().count() == 1
    }

    pub fn is_modifier(&self) -> bool {
        matches!(&*self.key, "Shift" | "Control" | "Meta" | "Alt" | "CapsLock")
    }
}
