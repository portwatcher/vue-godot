//! Text controls: `<input>` and `<textarea>`. Value, caret, selection, composition and their paint.
//!
//! Offsets are bytes of the value inside this module, characters towards the host, and UTF-16 units
//! towards JavaScript. The *shown* text differs from the value: passwords show dots, and a running
//! composition is shown at the caret but is not part of the value yet.

use crate::dom::{Tree, state, NodeId, NONE};
use crate::engine::Engine;
use crate::host::{wrap, Run, Seg, TextInput};
use crate::input::{quoted, Act};
use crate::keys::Key;
use crate::style::{Align, Style};
use crate::units::{from_utf16, join_words, utf16};
use crate::value::Rgba;
use std::rc::Rc;
use taffy::style::Direction;

/// Without line breaks and spaces that do not show.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

const BLINK_MS: f64 = 530.0;
const UNDO_LIMIT: usize = 200;
const SELECTION: Rgba = Rgba { r: 0.2, g: 0.56, b: 1.0, a: 0.35 };
/// Input types without editable text.
const NOT_TEXT: [&str; 10] = ["checkbox", "radio", "button", "submit", "reset", "hidden", "range", "color", "file", "image"];

/// A change of the value that a listener can still prevent.
pub struct Edit {
    pub input_type: &'static str,
    pub range: (usize, usize),
    pub text: String,
}

struct Line {
    /// Characters of the shown text.
    start: usize,
    end: usize,
    seg: u32,
    x: f32,
}

#[derive(Default)]
pub struct Control {
    pub value: String,
    /// The user or a script set the value: it no longer follows the document.
    dirty: bool,
    anchor: usize,
    head: usize,
    /// At a soft line break the caret is at the end of the first line, not at the start of the next.
    before_break: bool,
    composition: Option<(String, usize)>,
    /// Value at the last `change`, and whether the user edited since then.
    settled: String,
    edited: bool,
    undo: Vec<(String, usize, usize)>,
    redo: Vec<(String, usize, usize)>,
    last_edit: &'static str,
    /// Horizontal position that Up and Down keep.
    goal: Option<f32>,
    paragraphs: Vec<u32>,
    lines: Vec<Line>,
    line_height: f32,
    baseline: f32,
    /// Top and height of the letters in a line, which are the size of the caret too.
    letters: [f32; 2],
    text_size: [f32; 2],
    placeholder: bool,
    /// The ellipsis after a chosen option that does not fit: its part and position in the line.
    dots: Option<(u32, f32)>,
    color: Rgba,
    shown_for: Option<(Rc<Style>, [f32; 2])>,
    fresh: bool,
    blink_from: f64,
    caret_on: bool,
}

impl Control {
    fn range(&self) -> (usize, usize) {
        (self.anchor.min(self.head), self.anchor.max(self.head))
    }

    /// Byte offset of the value to character offset of the shown text.
    fn shown_offset(&self, byte: usize) -> usize {
        let extra = match &self.composition {
            Some((text, _)) if byte > self.head => text.chars().count(),
            _ => 0,
        };
        self.value[..byte].chars().count() + extra
    }

    fn value_offset(&self, shown: usize) -> usize {
        let mut at = shown;
        if let Some((text, _)) = &self.composition {
            let start = self.value[..self.head].chars().count();
            at = if at <= start { at } else { at.saturating_sub(text.chars().count()).max(start) };
        }
        self.value.char_indices().nth(at).map_or(self.value.len(), |(i, _)| i)
    }

    fn caret(&self) -> usize {
        let inside = self.composition.as_ref().map_or(0, |(_, at)| *at);
        self.value[..self.head].chars().count() + inside
    }

    fn line_of(&self, shown: usize) -> usize {
        let line = self.lines.iter().rposition(|l| l.start <= shown).unwrap_or(0);
        let soft = line > 0 && self.lines[line].start == shown && self.lines[line - 1].end == shown;
        if soft && self.before_break { line - 1 } else { line }
    }

    fn snapshot(&self) -> (String, usize, usize) {
        (self.value.clone(), self.anchor, self.head)
    }
}

pub fn run_of<'a>(text: &'a str, font: u32, style: &Style) -> Run<'a> {
    let t = &style.text;
    Run { text, font, size: t.size, letter_spacing: t.letter_spacing, width: 0.0, features: t.features | t.line_break }
}

impl Engine {
    /// A control that the user can type in.
    pub fn is_text_control(&self, node: NodeId) -> bool {
        self.shows_value(node) && !self.is_select(node)
    }

    pub fn is_select(&self, node: NodeId) -> bool {
        self.element(node).is_some_and(|e| e.tag == self.names.select)
    }

    /// A control that draws its value: text controls, and `<select>` with the chosen option.
    pub fn shows_value(&self, node: NodeId) -> bool {
        self.nodes[node as usize].control.is_some()
            && !self.attribute(node, "type").is_some_and(|t| &*self.tag(node) == "input" && NOT_TEXT.contains(&&*t.to_ascii_lowercase()))
    }

    fn control(&self, node: NodeId) -> Option<&Control> {
        self.nodes.get(node as usize)?.control.as_deref()
    }

    fn control_mut(&mut self, node: NodeId) -> Option<&mut Control> {
        self.nodes.get_mut(node as usize)?.control.as_deref_mut()
    }

    pub fn is_multiline(&self, node: NodeId) -> bool {
        &*self.tag(node) == "textarea"
    }

    pub fn release_control(&mut self, node: NodeId) {
        if let Some(control) = self.nodes[node as usize].control.take() {
            for paragraph in control.paragraphs {
                self.host.free_paragraph(paragraph);
            }
        }
    }

    // ------------------------------------------------------------- script

    /// Until somebody edits, the value is that of the document.
    pub fn follow_document(&mut self, mut node: NodeId) {
        while node != NONE && self.element(node).is_some_and(|e| e.tag == self.names.option || e.tag == self.names.optgroup) {
            node = self.nodes[node as usize].parent;
        }
        if self.control(node).is_none_or(|c| c.dirty) {
            return;
        }
        let value = if self.is_select(node) {
            let options = self.options(node);
            let chosen = options.iter().rev().find(|n| self.attribute(**n, "selected").is_some()).or(options.first());
            // Without options the select shows its own text.
            self.option_label(chosen.copied().unwrap_or(node))
        } else if self.is_multiline(node) {
            let children = &self.nodes[node as usize].children;
            let text: String = children.iter().filter_map(|n| self.nodes[*n as usize].text.as_deref()).collect();
            text.strip_prefix('\n').map(str::to_string).unwrap_or(text)
        } else {
            self.attribute(node, "value").unwrap_or_default()
        };
        if self.control(node).is_some_and(|c| c.value != value) {
            self.replace_value(node, value);
        }
        self.mark_empty(node);
    }

    fn options(&self, select: NodeId) -> Vec<NodeId> {
        let mut out = Vec::new();
        for &child in &self.nodes[select as usize].children {
            match self.element(child).map(|e| e.tag) {
                Some(tag) if tag == self.names.option => out.push(child),
                Some(tag) if tag == self.names.optgroup => out.extend(self.options(child)),
                _ => {}
            }
        }
        out
    }

    fn option_label(&self, option: NodeId) -> String {
        self.attribute(option, "label").unwrap_or_else(|| {
            // The second text of a `<select>` is not shown.
            let most = if self.is_select(option) { 1 } else { usize::MAX };
            one_line(&self.texts_in(option).take(most).collect::<String>())
        })
    }

    fn texts_in(&self, node: NodeId) -> impl Iterator<Item = &str> {
        self.nodes[node as usize].children.iter().filter_map(|n| self.nodes[*n as usize].text.as_deref())
    }

    pub fn widest_option(&mut self, select: NodeId, style: &Rc<Style>) -> f32 {
        let options = self.options(select);
        let mut labels: Vec<String> = if options.is_empty() {
            self.texts_in(select).flat_map(|text| text.split('\n')).map(one_line).collect()
        } else {
            options.into_iter().map(|n| self.option_label(n)).collect()
        };
        labels.retain(|label| !label.is_empty());
        let labels: Vec<String> = labels.into_iter().map(|label| style.text.case.apply(label, true)).collect();
        let font = self.font_of(style);
        labels.iter().fold(0.0, |widest, label| {
            let (paragraph, width) = self.host.shape(&[run_of(label, font, style)]);
            self.host.free_paragraph(paragraph);
            width.max(widest)
        })
    }

    fn replace_value(&mut self, node: NodeId, value: String) {
        let Some(control) = self.control_mut(node) else { return };
        control.anchor = value.len();
        control.head = value.len();
        control.settled.clone_from(&value);
        control.value = value;
        control.edited = false;
        control.composition = None;
        control.undo.clear();
        control.redo.clear();
        control.fresh = false;
    }

    /// `:placeholder-shown`.
    fn mark_empty(&mut self, node: NodeId) {
        let empty = self.control(node).is_some_and(|c| c.value.is_empty() && c.composition.is_none());
        let on = empty && self.attribute(node, "placeholder").is_some();
        self.set_state_of(node, state::PLACEHOLDER_SHOWN, on);
    }

    /// Value and selection in UTF-16 units.
    pub fn text_state(&mut self, node: NodeId) -> Option<(String, u32, u32)> {
        self.follow_document(node);
        if let Some(value) = self.clean_value(node) {
            return Some((value, 0, 0));
        }
        let control = self.control(node)?;
        let (start, end) = control.range();
        Some((control.value.clone(), utf16(&control.value, start), utf16(&control.value, end)))
    }

    pub fn set_text_state(&mut self, node: NodeId, value: Option<&str>, selection: Option<(u32, u32)>) {
        self.follow_document(node);
        let multiline = self.is_multiline(node);
        let Some(control) = self.control(node) else { return };
        let before = control.snapshot();
        if let Some(value) = value {
            let value = if multiline { value.replace("\r\n", "\n") } else { value.replace(['\n', '\r'], "") };
            if control.value != value {
                self.replace_value(node, value);
            }
        }
        let Some(control) = self.control_mut(node) else { return };
        control.dirty |= value.is_some();
        if let Some((start, end)) = selection {
            control.anchor = from_utf16(&control.value, start.min(end));
            control.head = from_utf16(&control.value, end);
            control.last_edit = "";
        }
        if control.snapshot() == before {
            return;
        }
        self.mark_empty(node);
        self.redraw_control(node);
        if self.input.focused == node {
            self.reveal_caret(node, false);
            self.sync_text_input(node);
        }
    }

    // -------------------------------------------------------------- focus

    pub fn start_editing(&mut self, node: NodeId) {
        if !self.is_text_control(node) {
            return;
        }
        self.follow_document(node);
        if let Some(control) = self.control_mut(node) {
            control.settled.clone_from(&control.value);
            control.edited = false;
        }
        self.redraw_control(node);
        self.sync_text_input(node);
    }

    pub fn stop_editing(&mut self, node: NodeId) {
        if self.is_text_control(node) {
            self.compose(String::new(), 0);
            self.send_change(node);
            self.end_text_input(node);
        }
    }

    /// Hides the caret and the screen keyboard, without events.
    pub fn end_text_input(&mut self, node: NodeId) {
        if self.is_text_control(node) {
            if let Some(control) = self.control_mut(node) {
                control.composition = None;
            }
            self.redraw_control(node);
            self.host.text_input(&TextInput { active: false, restart: true, kind: 0, text: "", selection: [0; 2], caret: [0.0; 4] });
        }
    }

    pub fn control_value(&self, node: NodeId) -> &str {
        self.control(node).map_or("", |c| &c.value)
    }

    /// The user chose another value without typing.
    pub fn user_value(&mut self, node: NodeId, value: String) {
        let Some(control) = self.control_mut(node).filter(|c| c.value != value) else { return };
        if !control.edited {
            control.settled.clone_from(&control.value);
        }
        control.value = value;
        (control.dirty, control.edited) = (true, true);
        self.bump(node);
        let id = self.public(node);
        self.push_event("input", id, "\"data\":null,\"inputType\":\"\"", Act::None);
    }

    /// The paragraphs that a control without editable text shows.
    pub fn keep_control_text(&mut self, node: NodeId, paragraph: u32) {
        match self.control_mut(node) {
            Some(control) => control.paragraphs.push(paragraph),
            None => self.host.free_paragraph(paragraph),
        }
    }

    pub fn drop_control_text(&mut self, node: NodeId) {
        for paragraph in self.control_mut(node).map(|c| std::mem::take(&mut c.paragraphs)).unwrap_or_default() {
            self.host.free_paragraph(paragraph);
        }
    }

    pub fn send_change(&mut self, node: NodeId) {
        let Some(control) = self.control_mut(node) else { return };
        let changed = std::mem::take(&mut control.edited) && control.settled != control.value;
        control.settled.clone_from(&control.value);
        if changed {
            let id = self.public(node);
            self.push_event("change", id, "\"data\":null,\"inputType\":\"\"", Act::None);
        }
    }

    /// Tells the system the text, the kind of keyboard and the place of the caret.
    pub fn sync_text_input(&mut self, node: NodeId) {
        self.report_text_input(node, true);
    }

    /// Whether the user types into the control now.
    fn takes_typing(&self, node: NodeId) -> bool {
        node != NONE && self.input.focused == node && self.is_text_control(node) && !self.has_state(node, state::READ_ONLY)
    }

    /// Where the user types, in the viewport. It moves with the page and not only with the text, so nobody tells it.
    pub fn typing_caret(&mut self) -> Option<[f32; 4]> {
        let node = self.input.focused;
        if !self.takes_typing(node) {
            return self.page_caret();
        }
        self.update();
        self.layout_controls();
        self.caret_rect(node).map(|r| self.map_rect(node, r))
    }

    fn report_text_input(&mut self, node: NodeId, restart: bool) {
        if !self.takes_typing(node) {
            return;
        }
        self.layout_controls();
        let mode = self.attribute(node, "inputmode").or_else(|| self.attribute(node, "type")).unwrap_or_default();
        // The numbers of `DisplayServer.VirtualKeyboardType`.
        let kind = match &*mode.to_ascii_lowercase() {
            _ if self.is_multiline(node) => 1,
            "numeric" => 2,
            "decimal" | "number" => 3,
            "tel" => 4,
            "email" => 5,
            "password" => 6,
            "url" => 7,
            _ => 0,
        };
        let caret = self.caret_rect(node).map(|r| self.map_rect(node, r)).unwrap_or_default();
        let Some(control) = self.control(node) else { return };
        let (start, end) = control.range();
        let text = control.value.clone();
        let selection = [text[..start].chars().count() as u32, text[..end].chars().count() as u32];
        self.host.text_input(&TextInput { active: true, restart, kind, text: &text, selection, caret });
    }

    // --------------------------------------------------------------- keys

    /// Handles a key in the focused text control. Returns whether it used the key.
    pub fn edit_key(&mut self, node: NodeId, key: &Key) -> bool {
        if !self.is_text_control(node) || self.is_disabled(node) {
            return false;
        }
        let apple = cfg!(target_vendor = "apple");
        let m = key.modifiers;
        let (word, line) = if apple { (m.alt, m.meta) } else { (m.ctrl, false) };
        let multiline = self.is_multiline(node);
        let Some(control) = self.control(node) else { return false };
        let (start, end) = control.range();
        let (head, length) = (control.head, control.value.len());
        if key.is_command() {
            match &*key.key.to_ascii_lowercase() {
                "a" => self.set_selection(node, 0, length),
                "c" | "x" => {
                    let secret = self.attribute(node, "type").as_deref() == Some("password");
                    if start < end && !secret {
                        let text = self.control(node).map(|c| c.value[start..end].to_string()).unwrap_or_default();
                        self.host.clipboard_set(&text);
                        if key.key.eq_ignore_ascii_case("x") {
                            self.request_edit(node, "deleteByCut", (start, end), String::new());
                        }
                    }
                }
                "v" => {
                    let text = self.host.clipboard_get();
                    if !text.is_empty() {
                        self.request_edit(node, "insertFromPaste", (start, end), text);
                    }
                }
                "z" if m.shift => self.request_edit(node, "historyRedo", (0, 0), String::new()),
                "z" => self.request_edit(node, "historyUndo", (0, 0), String::new()),
                "y" => self.request_edit(node, "historyRedo", (0, 0), String::new()),
                _ => return false,
            }
            return true;
        }
        let vertical = matches!(&*key.key, "ArrowUp" | "ArrowDown");
        if !vertical {
            if let Some(control) = self.control_mut(node) {
                control.goal = None;
            }
        }
        let target = match &*key.key {
            "ArrowLeft" | "ArrowRight" => {
                let forward = key.key == "ArrowRight";
                if start < end && !m.shift && !word && !line {
                    if forward { end } else { start }
                } else if line {
                    self.line_edge(node, forward)
                } else {
                    self.step(node, head, forward, word)
                }
            }
            "ArrowUp" | "ArrowDown" => {
                let down = key.key == "ArrowDown";
                if multiline && !line { self.step_line(node, down) } else if down { length } else { 0 }
            }
            "Home" | "End" => {
                let to_end = key.key == "End";
                if m.ctrl && to_end { length } else if m.ctrl { 0 } else { self.line_edge(node, to_end) }
            }
            "Backspace" | "Delete" => {
                let forward = key.key == "Delete";
                let kind = match (forward, word, line) {
                    (false, _, true) => "deleteSoftLineBackward",
                    (true, _, true) => "deleteSoftLineForward",
                    (false, true, _) => "deleteWordBackward",
                    (true, true, _) => "deleteWordForward",
                    (false, ..) => "deleteContentBackward",
                    (true, ..) => "deleteContentForward",
                };
                let range = if start < end {
                    (start, end)
                } else {
                    let other = if line { self.line_edge(node, forward) } else { self.step(node, head, forward, word) };
                    (head.min(other), head.max(other))
                };
                if self.input.android_keyboard && kind == "deleteContentBackward" && start == end {
                    let units = self.control_value(node).get(range.0..range.1).map_or(0, |t| t.encode_utf16().count());
                    self.input.spare_keys = (units.saturating_sub(1), self.input.now);
                }
                if range.0 < range.1 {
                    self.request_edit(node, kind, range, String::new());
                }
                return true;
            }
            "Enter" => {
                if multiline {
                    self.request_edit(node, "insertLineBreak", (start, end), "\n".to_string());
                } else {
                    // Sending the form is the job of the caller.
                    self.send_change(node);
                    if self.input.android_keyboard {
                        self.sync_text_input(node);
                    }
                }
                return true;
            }
            _ => {
                let Some(c) = key.text else { return false };
                self.request_edit(node, "insertText", (start, end), c.to_string());
                return true;
            }
        };
        let anchor = if m.shift { self.control(node).map_or(target, |c| c.anchor) } else { target };
        self.select(node, anchor, target, true);
        if key.key == "End" || (line && key.key == "ArrowRight") {
            if let Some(control) = self.control_mut(node) {
                control.before_break = true;
            }
        }
        true
    }

    /// The words of a text: pairs of a start and an end, in letters.
    pub fn words(&mut self, text: &str) -> Vec<u32> {
        join_words(text, &self.host.breaks(text, true))
    }

    /// Next caret position by character or by word.
    fn step(&mut self, node: NodeId, from: usize, forward: bool, word: bool) -> usize {
        let Some(control) = self.control(node) else { return from };
        let text = control.value.clone();
        if self.attribute(node, "type").as_deref() == Some("password") && word {
            return if forward { text.len() } else { 0 };
        }
        let offsets: Vec<usize> = text.char_indices().map(|(i, _)| i).chain([text.len()]).collect();
        let at = offsets.partition_point(|o| *o < from) as u32;
        // Word breaks come as pairs of start and end.
        let breaks = if word { self.words(&text) } else { self.host.breaks(&text, false) };
        let found = if word {
            let mut edges = breaks.chunks_exact(2);
            if forward { edges.find(|w| w[1] > at).map(|w| w[1]) } else { edges.rev().find(|w| w[0] < at).map(|w| w[0]) }
        } else if forward {
            breaks.iter().copied().find(|b| *b > at)
        } else {
            breaks.iter().rev().copied().find(|b| *b < at)
        };
        let to = found.unwrap_or(if forward { u32::MAX } else { 0 }) as usize;
        offsets.get(to).copied().unwrap_or(text.len())
    }

    fn line_edge(&mut self, node: NodeId, end: bool) -> usize {
        self.layout_controls();
        let Some(control) = self.control(node) else { return 0 };
        let Some(line) = control.lines.get(control.line_of(control.caret())) else { return 0 };
        control.value_offset(if end { line.end } else { line.start })
    }

    fn step_line(&mut self, node: NodeId, down: bool) -> usize {
        self.layout_controls();
        let Some(rect) = self.caret_rect(node) else { return 0 };
        let Some(control) = self.control_mut(node) else { return 0 };
        let x = *control.goal.get_or_insert(rect[0]);
        let line = control.line_of(control.caret());
        let next = if down { line + 1 } else { line.wrapping_sub(1) };
        if next >= control.lines.len() {
            return if down { control.value.len() } else { 0 };
        }
        self.offset_in_line(node, next, x)
    }

    // ------------------------------------------------------------ editing

    pub fn request_edit(&mut self, node: NodeId, input_type: &'static str, range: (usize, usize), text: String) {
        if self.has_state(node, state::READ_ONLY) {
            return;
        }
        let text = if self.is_multiline(node) { text.replace("\r\n", "\n") } else { text.replace(['\n', '\r'], "") };
        let text = match self.attribute(node, "type").as_deref() {
            Some("number") => text.chars().filter(|c| c.is_ascii_digit() || matches!(c, '.' | '-' | '+' | 'e' | 'E')).collect(),
            _ => text,
        };
        let deletes = input_type.starts_with("delete") || input_type.starts_with("history");
        if text.is_empty() && !deletes {
            return;
        }
        let fields = Self::input_fields(input_type, &text);
        let id = self.public(node);
        self.push_event("beforeinput", id, &fields, Act::Edit { node: id, edit: Edit { input_type, range, text } });
    }

    /// An edit that a menu of the page makes for the user: over the selection, with the events and the limits of typing, and one
    /// step to undo. False for a type that is no such edit.
    pub fn edit_text(&mut self, node: NodeId, input_type: &str, text: &str) -> bool {
        let Some(kind) = ["deleteByCut", "insertFromPaste"].into_iter().find(|kind| *kind == input_type) else { return false };
        if node == NONE || !self.is_text_control(node) || self.is_disabled(node) {
            return true;
        }
        self.follow_document(node);
        let Some((start, end)) = self.control(node).map(|c| c.range()) else { return true };
        if kind == "insertFromPaste" {
            self.request_edit(node, kind, (start, end), text.to_string());
        } else if start < end {
            self.request_edit(node, kind, (start, end), String::new());
        }
        true
    }

    pub fn input_fields(input_type: &str, text: &str) -> String {
        let data = if text.is_empty() || input_type == "insertLineBreak" { "null".to_string() } else { quoted(text) };
        format!("\"data\":{data},\"inputType\":\"{input_type}\"")
    }

    pub fn apply_edit(&mut self, node: NodeId, edit: Edit) {
        if node == NONE {
            return;
        }
        let limit = self.attribute(node, "maxlength").and_then(|v| v.trim().parse::<usize>().ok());
        let Some(control) = self.control_mut(node) else { return };
        let before = control.snapshot();
        let mut data = edit.text;
        match edit.input_type {
            "historyUndo" | "historyRedo" => {
                let undo = edit.input_type == "historyUndo";
                let from = if undo { control.undo.pop() } else { control.redo.pop() };
                let Some((value, anchor, head)) = from else { return };
                if undo { control.redo.push(before.clone()) } else { control.undo.push(before.clone()) }
                (control.value, control.anchor, control.head) = (value, anchor, head);
                control.last_edit = "";
            }
            kind => {
                // The listener can have changed the value.
                let floor = |mut at: usize| {
                    at = at.min(control.value.len());
                    while !control.value.is_char_boundary(at) {
                        at -= 1;
                    }
                    at
                };
                let (start, end) = (floor(edit.range.0), floor(edit.range.1));
                if let Some(limit) = limit {
                    let used = (control.value.encode_utf16().count() - control.value[start..end].encode_utf16().count()).min(limit);
                    let fits = from_utf16(&data, (limit - used) as u32);
                    let whole = data[..fits].encode_utf16().count() <= limit - used;
                    data.truncate(if whole { fits } else { data[..fits].char_indices().last().map_or(0, |(i, _)| i) });
                }
                if start == end && data.is_empty() {
                    return;
                }
                // Typing in a row is one step to undo.
                if kind != "insertText" || control.last_edit != kind || start != end || data == " " {
                    control.undo.push(before.clone());
                    if control.undo.len() > UNDO_LIMIT {
                        control.undo.remove(0);
                    }
                }
                control.redo.clear();
                control.value.replace_range(start..end, &data);
                control.anchor = start + data.len();
                control.head = control.anchor;
                control.last_edit = kind;
            }
        }
        control.dirty = true;
        control.edited = true;
        control.fresh = false;
        control.before_break = false;
        control.goal = None;
        self.mark_empty(node);
        self.redraw_control(node);
        self.reveal_caret(node, false);
        self.report_text_input(node, false);
        let id = self.public(node);
        self.push_event("input", id, &Self::input_fields(edit.input_type, &data), Act::None);
        self.push_event("selectionchange", id, "\"data\":null,\"inputType\":\"\"", Act::None);
    }

    /// The system composes text (IME). An empty text ends the composition; the result arrives as typed characters.
    pub fn compose(&mut self, text: String, caret: usize) {
        let node = self.input.focused;
        if self.is_edit_host(node) {
            return self.compose_page(node, &text);
        }
        if node == NONE || !self.is_text_control(node) || self.has_state(node, state::READ_ONLY) {
            return;
        }
        let Some(control) = self.control_mut(node) else { return };
        let was = control.composition.is_some();
        if text.is_empty() && !was {
            return;
        }
        let selected = control.range();
        let id = self.public(node);
        let fields = Self::input_fields("insertCompositionText", &text);
        if !was {
            // The composition replaces the selection.
            if selected.0 < selected.1 {
                self.apply_edit(node, Edit { input_type: "deleteContentBackward", range: selected, text: String::new() });
            }
            self.push_event("compositionstart", id, "\"data\":\"\",\"inputType\":\"\"", Act::None);
        }
        let kind = if text.is_empty() { "compositionend" } else { "compositionupdate" };
        self.push_event(kind, id, &fields, Act::None);
        if let Some(control) = self.control_mut(node) {
            let caret = caret.min(text.chars().count());
            control.composition = if text.is_empty() { None } else { Some((text, caret)) };
            control.fresh = false;
        }
        self.mark_empty(node);
        self.redraw_control(node);
        self.reveal_caret(node, false);
        self.report_text_input(node, false);
    }

    // ---------------------------------------------------------- selection

    pub fn set_selection(&mut self, node: NodeId, anchor: usize, head: usize) {
        self.select(node, anchor, head, false);
    }

    /// `jumps` is for the keys that move the caret: see `reveal_caret`.
    fn select(&mut self, node: NodeId, anchor: usize, head: usize, jumps: bool) {
        let Some(control) = self.control_mut(node) else { return };
        let changed = (control.anchor, control.head) != (anchor, head);
        control.anchor = anchor;
        control.head = head;
        control.before_break = false;
        control.last_edit = "";
        self.redraw_control(node);
        self.reveal_caret(node, jumps);
        if changed {
            let id = self.public(node);
            self.push_event("selectionchange", id, "\"data\":null,\"inputType\":\"\"", Act::None);
            self.report_text_input(node, false);
        }
    }

    /// Tab into a one-line input selects its text.
    pub fn select_all(&mut self, node: NodeId) {
        if self.is_text_control(node) && !self.is_multiline(node) {
            let length = self.control(node).map_or(0, |c| c.value.len());
            self.set_selection(node, 0, length);
        }
    }

    pub fn place_caret_at(&mut self, node: NodeId, at: [f32; 2], count: u32, drag: bool) {
        let to = self.offset_at(node, at);
        let (start, end) = match count {
            0 | 1 => (to, to),
            2 => {
                let from = self.step(node, self.next_boundary(node, to), false, true);
                (from, self.step(node, from, true, true))
            }
            _ => (self.line_edge(node, false), self.line_edge(node, true)),
        };
        self.set_selection(node, start, end);
        if drag && count <= 1 {
            self.select_with_pointer(node);
        }
        // The user can have closed the screen keyboard: ask for it again.
        self.sync_text_input(node);
    }

    /// The place belongs to the selection, or is at its edge.
    pub fn is_selected(&mut self, node: NodeId, at: [f32; 2]) -> bool {
        let to = self.offset_at(node, at);
        self.control(node).is_some_and(|control| {
            let (start, end) = control.range();
            start < end && (start..=end).contains(&to)
        })
    }

    fn next_boundary(&self, node: NodeId, at: usize) -> usize {
        self.control(node).and_then(|c| c.value[at..].chars().next()).map_or(at, |c| at + c.len_utf8())
    }

    pub fn select_to_point(&mut self, node: NodeId, at: [f32; 2]) {
        if self.is_text_control(node) && self.nodes[node as usize].layout.is_some() {
            let to = self.offset_at(node, at);
            let anchor = self.control(node).map_or(to, |c| c.anchor);
            self.set_selection(node, anchor, to);
        }
    }

    fn offset_in_line(&mut self, node: NodeId, line: usize, x: f32) -> usize {
        let Some(control) = self.control(node) else { return 0 };
        let Some(line) = control.lines.get(line) else { return control.value.len() };
        if control.placeholder {
            return 0;
        }
        let (start, end, seg, from) = (line.start, line.end, line.seg, line.x);
        let inside = if seg == 0 { 0 } else { self.host.hit_char(seg, x - from) as usize };
        self.control(node).map_or(0, |c| c.value_offset((start + inside).min(end)))
    }

    fn offset_at(&mut self, node: NodeId, at: [f32; 2]) -> usize {
        self.layout_controls();
        let [x, y] = crate::paint::unmapped(&self.to_viewport(node), at).unwrap_or_default();
        let content = self.value_box(node);
        let scroll = self.scroll_of(node);
        let x = x - content[0] + scroll[0];
        let y = y - self.text_top(node) + scroll[1];
        let Some(control) = self.control(node) else { return 0 };
        let line = (y / control.line_height).floor().max(0.0) as usize;
        self.offset_in_line(node, line.min(control.lines.len().saturating_sub(1)), x)
    }

    // ------------------------------------------------------ layout, paint

    fn redraw_control(&mut self, node: NodeId) {
        let now = self.input.now;
        if let Some(control) = self.control_mut(node) {
            control.blink_from = now;
            control.caret_on = true;
        }
        self.bump(node);
    }

    /// An attribute changed: the text can look different.
    pub fn refresh_control(&mut self, node: NodeId) {
        if let Some(control) = self.control_mut(node) {
            control.fresh = false;
        }
    }

    fn bump(&mut self, node: NodeId) {
        if let Some(state) = self.nodes[node as usize].layout.as_deref_mut() {
            state.version += 1;
        }
        self.paint_dirty = true;
    }

    /// Blinks the caret.
    pub fn blink(&mut self) {
        self.blink_page_caret();
        let (node, now) = (self.input.focused, self.input.now);
        if node == NONE || !self.is_text_control(node) {
            return;
        }
        let Some(control) = self.control_mut(node) else { return };
        let on = ((now - control.blink_from) / BLINK_MS) as i64 % 2 == 0;
        if std::mem::replace(&mut control.caret_on, on) != on {
            self.bump(node);
        }
    }

    /// Lays out the text of every control whose text, look or size changed.
    pub fn layout_controls(&mut self) {
        for index in 0..self.controls.len() {
            let node = self.controls[index];
            if self.nodes[node as usize].layout.is_none() || !self.shows_value(node) {
                continue;
            }
            let style = self.nodes[node as usize].style.clone();
            let c = self.value_box(node);
            let room = [c[2], c[3]];
            let same = |k: &(Rc<Style>, [f32; 2])| Rc::ptr_eq(&k.0, &style) && k.1 == room;
            if self.control(node).is_some_and(|c| c.fresh && c.shown_for.as_ref().is_some_and(same)) {
                continue;
            }
            self.layout_control(node, &style, room);
        }
    }

    fn layout_control(&mut self, node: NodeId, style: &Rc<Style>, room: [f32; 2]) {
        let multiline = self.is_multiline(node);
        let secret = self.attribute(node, "type").as_deref() == Some("password");
        let hint = self.attribute(node, "placeholder").unwrap_or_default();
        let look = self.placeholder_style(node).unwrap_or_else(|| style.clone());
        let Some(control) = self.nodes[node as usize].control.as_deref_mut() else { return };
        let mut text = control.value.clone();
        if let Some((composed, _)) = &control.composition {
            text.insert_str(control.head, composed);
        }
        if secret {
            text = "•".repeat(text.chars().count());
        }
        let placeholder = text.is_empty() && !hint.is_empty();
        if placeholder {
            text = hint;
        }
        let old = std::mem::take(&mut control.paragraphs);
        for paragraph in old {
            self.host.free_paragraph(paragraph);
        }
        let style_now = if placeholder { &look } else { style };
        // The value stays as it is typed.
        let text = style_now.text.case.apply(text, !placeholder);
        let (above, below, ascent, descent) = self.value_extent(node, style_now);
        let font = self.font_of(style_now);
        let t = &style_now.text;
        let flags = wrap::COMMIT | wrap::KEEP_SPACES | wrap::ANYWHERE;
        let limit = if multiline && !t.nowrap { room[0] } else { f32::INFINITY };
        let (mut lines, mut paragraphs, mut segs) = (Vec::new(), Vec::new(), Vec::<Seg>::new());
        let (mut from, mut widest) = (0, 0.0f32);
        for hard in text.split('\n') {
            let length = hard.chars().count();
            if hard.is_empty() {
                lines.push((Line { start: from, end: from, seg: 0, x: 0.0 }, 0.0));
            } else {
                let (paragraph, _) = self.host.shape(&[run_of(hard, font, style_now)]);
                paragraphs.push(paragraph);
                segs.clear();
                self.host.wrap(paragraph, limit, flags, &mut segs);
                for seg in &segs {
                    let line = Line { start: from + seg.start as usize, end: from + seg.end as usize, seg: seg.handle, x: 0.0 };
                    lines.push((line, seg.width));
                    widest = widest.max(seg.width);
                }
            }
            from += length + 1;
        }
        // The chosen option of a `<select>` has one line. Where it is too long, it ends with an ellipsis or is cut off.
        let mut dots = None;
        if self.is_select(node) && style.ellipsis && widest > room[0] + 0.5 {
            if let Some((line, width)) = lines.first_mut().filter(|(line, _)| line.seg != 0) {
                let paragraph = self.shape_dots(style);
                paragraphs.push(paragraph);
                let sign = self.place_dots(paragraph);
                let kept = self.host.cut(line.seg, (room[0] - sign.width).max(0.0), true);
                *width = kept + sign.width;
                dots = Some((sign.handle, kept));
            }
        }
        for (line, width) in &mut lines {
            let free = (room[0] - *width).max(0.0);
            line.x = match t.align {
                Align::Center => free / 2.0,
                Align::End | Align::Right => free,
                Align::Start if style.layout.direction == Direction::Rtl => free,
                _ => 0.0,
            };
        }
        let height = above + below;
        let color = t.color;
        let Some(control) = self.nodes[node as usize].control.as_deref_mut() else { return };
        // One more pixel for the caret at the end of the text.
        control.text_size = [if placeholder { 0.0 } else { widest + 1.0 }, height * lines.len() as f32];
        control.lines = lines.into_iter().map(|(line, _)| line).collect();
        control.paragraphs = paragraphs;
        control.line_height = height;
        control.baseline = above;
        control.letters = [above - ascent, ascent + descent];
        control.placeholder = placeholder;
        control.dots = dots;
        control.color = color;
        control.shown_for = Some((style.clone(), room));
        control.fresh = true;
        self.bump(node);
        let at = self.scroll_of(node);
        self.scroll_to(node, at);
    }

    /// Size of the text beyond the content box, for the scroll range.
    pub fn control_overflow(&self, node: NodeId) -> Option<[f32; 2]> {
        let size = self.control(node).filter(|_| self.is_text_control(node))?.text_size;
        let c = self.value_box(node);
        Some(if self.is_multiline(node) { [0.0, (size[1] - c[3]).max(0.0)] } else { [(size[0] - c[2]).max(0.0), 0.0] })
    }

    /// Top of the first line in the border box. One-line inputs centre their text.
    fn text_top(&self, node: NodeId) -> f32 {
        let c = self.value_box(node);
        let height = self.control(node).map_or(0.0, |c| c.line_height);
        if self.is_multiline(node) { c[1] } else { c[1] + ((c[3] - height) / 2.0).round() }
    }

    /// The caret relative to the content box and the first line.
    fn caret_rect(&mut self, node: NodeId) -> Option<[f32; 4]> {
        let control = self.control(node)?;
        let caret = if control.placeholder { 0 } else { control.caret() };
        let number = control.line_of(caret);
        let line = control.lines.get(number)?;
        let (start, seg, from, height, [above, tall]) = (line.start, line.seg, line.x, control.line_height, control.letters);
        let inside = if seg == 0 || caret <= start { 0.0 } else { self.host.caret_x(seg, (caret - start) as u32) };
        Some([from + inside, number as f32 * height + above, 1.0, tall])
    }

    fn map_rect(&self, node: NodeId, r: [f32; 4]) -> [f32; 4] {
        let (m, c, scroll) = (self.to_viewport(node), self.value_box(node), self.scroll_of(node));
        let (x, y) = (r[0] + c[0] - scroll[0], r[1] + self.text_top(node) - scroll[1]);
        crate::paint::bounds(&m, [x, y, x + r[2], y + r[3]])
    }

    /// Scrolls the caret into the control: as little as it takes, or with `jumps` to the middle when nothing of it shows.
    fn reveal_caret(&mut self, node: NodeId, jumps: bool) {
        self.update();
        let Some(rect) = self.caret_rect(node) else { return };
        let c = self.value_box(node);
        // Several lines show in the padding too, one line only between the paddings.
        let (before, room) = if self.is_multiline(node) {
            let ([top, _, _, left], port) = (crate::paint::borders(&self.nodes[node as usize].style), self.port(node));
            ([c[0] - left, c[1] - top], port)
        } else {
            ([0.0; 2], [c[2], c[3]])
        };
        let mut to = self.scroll_of(node);
        for i in 0..2 {
            let (start, size) = (rect[i] + before[i], rect[i + 2]);
            let hidden = start + size <= to[i] || start >= to[i] + room[i];
            to[i] = if jumps && hidden && i == 1 { start + (size - room[i]) / 2.0 } else { to[i].min(start).max(start + size - room[i]) };
        }
        self.scroll_to(node, to);
    }

    pub fn draw_control(&mut self, node: NodeId, item: u32) {
        if !self.shows_value(node) || !self.nodes[node as usize].style.text.visible {
            return;
        }
        self.layout_controls();
        let (left, top) = (self.value_box(node)[0], self.text_top(node));
        let focused = self.input.focused == node;
        let caret = if focused { self.caret_rect(node) } else { None };
        let tint = {
            let t = &self.nodes[node as usize].style.text;
            t.caret.unwrap_or(t.color)
        };
        let Some(control) = self.nodes[node as usize].control.as_deref() else { return };
        let (start, end) = control.range();
        let (from, to) = (control.shown_offset(start), control.shown_offset(end));
        let marked = control.composition.as_ref().map(|(text, _)| {
            let at = control.value[..control.head].chars().count();
            (at, at + text.chars().count())
        });
        let mut x_of = |line: &Line, at: usize| {
            let at = at.clamp(line.start, line.end) - line.start;
            line.x + if line.seg == 0 || at == 0 { 0.0 } else { self.host.caret_x(line.seg, at as u32) }
        };
        let mut rects = Vec::new();
        for (number, line) in control.lines.iter().enumerate() {
            let y = top + number as f32 * control.line_height;
            if focused && !control.placeholder && from < to && from <= line.end && to > line.start {
                let (a, b) = (x_of(line, from), x_of(line, to));
                // A selected line end shows as a small box.
                let b = if to > line.end { b + control.line_height * 0.25 } else { b };
                rects.push(([left + a, y, b - a, control.line_height], SELECTION));
            }
            if let Some((a, b)) = marked.filter(|(a, b)| *a < line.end && *b > line.start) {
                let (a, b) = (x_of(line, a), x_of(line, b));
                rects.push(([left + a, y + control.baseline + 2.0, b - a, 1.0], control.color));
            }
        }
        for (rect, color) in rects {
            self.host.draw_rect(item, rect, color.clamped());
        }
        for (number, line) in control.lines.iter().enumerate() {
            if line.seg != 0 {
                let baseline = self.level(node, top + number as f32 * control.line_height + control.baseline);
                self.host.draw_text(item, line.seg, left + line.x, baseline, control.color.clamped());
            }
        }
        if let (Some((seg, x)), Some(line)) = (control.dots, control.lines.first()) {
            let baseline = self.level(node, top + control.baseline);
            self.host.draw_text(item, seg, left + line.x + x, baseline, control.color.clamped());
        }
        if let Some(r) = caret.filter(|_| control.caret_on && from == to) {
            self.host.draw_rect(item, [left + r[0], top + r[1], 1.0, r[3]], tint.clamped());
        }
    }
}
