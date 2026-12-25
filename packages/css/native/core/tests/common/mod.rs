#![allow(dead_code)]
//! The engine with a test double instead of Godot: every character is half an em wide.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use vuegodot_css_core::engine::{Engine, Env};
use vuegodot_css_core::host::{wrap, BoxPaint, Host, ItemState, Run, Seg, TextInput};
use vuegodot_css_core::paint::{bounds, multiply, IDENTITY};
use vuegodot_css_core::value::Rgba;

/// The parent of an item after its real one went.
pub const NOWHERE: u32 = u32::MAX;

#[derive(Default)]
pub struct Log {
    pub boxes: usize,
    pub shadows: Vec<BoxPaint>,
    pub last_box: [f32; 2],
    pub live_items: i32,
    /// Items that are not drawn now.
    pub hidden: HashSet<u32>,
    pub live_paragraphs: i32,
    pub texts: usize,
    /// The text that was shaped last.
    pub shaped: String,
    /// Size and features of each run of the last paragraph.
    pub runs: Vec<(f32, u32)>,
    /// Colours of the texts that were drawn.
    pub inks: Vec<Rgba>,
    /// Family and language of each font that the engine asked for.
    pub fonts: Vec<String>,
    /// Place and visible part of the last picture.
    pub picture: Option<([f32; 4], [f32; 4])>,
    /// Standard deviation and place of the last blurred picture.
    pub blurred: Option<(f32, [f32; 4])>,
    pub triangles: usize,
    /// The last state of each item.
    pub states: HashMap<u32, ItemState>,
    /// What each item holds: where, and what it is.
    pub content: HashMap<u32, Vec<([f32; 4], String)>>,
    pub masks: usize,
    /// Shapes that cut the content of a round box.
    pub cuts: usize,
    pub picking: Option<(u32, String)>,
    pub rects: Vec<([f32; 4], Rgba)>,
    /// Parts and where they were drawn.
    pub placed: Vec<(u32, f32)>,
    /// Markup, place and only colour of each drawing.
    pub vectors: Vec<(String, [f32; 4], Option<Rgba>)>,
    pub let_go: Vec<u32>,
    pub clipboard: String,
    /// Active, text, and the place of the caret.
    pub input: Option<(bool, String, [f32; 4])>,
}

#[derive(Default)]
pub struct Double {
    pub log: Rc<RefCell<Log>>,
    /// Characters with the run they belong to and their width.
    paragraphs: HashMap<u32, Paragraph>,
    last_paragraph: u32,
    items: HashSet<u32>,
    free_items: Vec<u32>,
    /// What the drawing belongs to now, see `mask` of the host.
    part: u32,
    /// Widths of the characters of each committed part.
    parts: HashMap<u32, Vec<f32>>,
    letters: HashMap<u32, String>,
    last_part: u32,
}

#[derive(Default)]
struct Paragraph {
    text: Vec<(char, u32, f32)>,
    parts: Vec<u32>,
}

impl Double {
    fn item(&self, item: u32) {
        assert!(self.items.contains(&item), "item {item} is gone");
    }
    fn draw(&self, item: u32, rect: [f32; 4], what: String) {
        self.item(item);
        self.log.borrow_mut().content.entry(item).or_default().push((rect, format!("{} {what}", self.part)));
    }
}

/// Left, top, right and bottom of x, y, width and height.
fn corners([x, y, w, h]: [f32; 4]) -> [f32; 4] {
    [x, y, x + w, y + h]
}

impl Log {
    /// All that shows in a window with this size, from the back to the front.
    pub fn picture(&self, size: [f32; 2]) -> Vec<String> {
        let mut inside: HashMap<u32, Vec<(i32, u32)>> = HashMap::new();
        for (item, state) in &self.states {
            inside.entry(state.parent).or_default().push((state.index, *item));
        }
        inside.values_mut().for_each(|list| list.sort_unstable());
        let mut out = Vec::new();
        self.look(0, &inside, IDENTITY, [0.0, 0.0, size[0], size[1]], 1.0, &mut out);
        out
    }
    fn look(&self, item: u32, inside: &HashMap<u32, Vec<(i32, u32)>>, at: [f32; 6], clip: [f32; 4], opacity: f32, out: &mut Vec<String>) {
        for (_, child) in inside.get(&item).into_iter().flatten().filter(|(_, child)| !self.hidden.contains(child)) {
            let state = &self.states[child];
            let (at, opacity) = (multiply(&at, &state.matrix), opacity * state.opacity);
            let cut = |rect: [f32; 4]| -> Option<[f32; 4]> {
                let [x, y, w, h] = bounds(&at, corners(rect));
                let part = [x.max(clip[0]), y.max(clip[1]), (x + w).min(clip[2]), (y + h).min(clip[3])];
                (part[0] < part[2] && part[1] < part[3]).then_some(part)
            };
            for (rect, what) in self.content.get(child).into_iter().flatten() {
                if cut(*rect).is_some() {
                    let place = bounds(&at, corners(*rect)).map(|v| (v * 10.0).round() / 10.0);
                    out.push(format!("{place:?} {opacity:.2} {what}"));
                }
            }
            let clip = if state.clip == 0 { Some(clip) } else { cut(state.clip_rect) };
            if let Some(clip) = clip {
                let moved = multiply(&at, &[1.0, 0.0, 0.0, 1.0, -state.scroll[0], -state.scroll[1]]);
                self.look(*child, inside, moved, clip, opacity, out);
            }
        }
    }
}

impl Host for Double {
    fn font(&mut self, family: &str, _: u16, _: bool, language: &str) -> u32 {
        self.log.borrow_mut().fonts.push(format!("{family}|{language}"));
        0
    }
    fn font_metrics(&mut self, _: u32, size: f32) -> (f32, f32) {
        (size * 0.75, size * 0.25)
    }
    fn shape(&mut self, runs: &[Run]) -> (u32, f32) {
        let mut out = Vec::new();
        self.log.borrow_mut().runs = runs.iter().map(|run| (run.size, run.features)).collect();
        for (i, run) in runs.iter().enumerate() {
            self.log.borrow_mut().shaped = run.text.to_string();
            if run.text.is_empty() {
                out.push(('\u{fffc}', i as u32, run.width));
            }
            out.extend(run.text.chars().map(|c| (c, i as u32, run.size * 0.5 + run.letter_spacing)));
        }
        let width = out.iter().map(|c| c.2).sum();
        self.last_paragraph += 1;
        self.paragraphs.insert(self.last_paragraph, Paragraph { text: out, parts: Vec::new() });
        self.log.borrow_mut().live_paragraphs += 1;
        (self.last_paragraph, width)
    }
    fn wrap(&mut self, paragraph: u32, width: f32, flags: u32, out: &mut Vec<Seg>) {
        let Paragraph { text, parts } = self.paragraphs.get_mut(&paragraph).expect("a paragraph");
        // A new commit takes the place of the old one.
        if flags & wrap::COMMIT != 0 {
            parts.drain(..).for_each(|part| drop((self.parts.remove(&part), self.letters.remove(&part))));
        }
        let (mut line, mut x, mut start) = (0, 0.0, 0);
        while start < text.len() {
            let end = text[start..].iter().position(|c| c.0 == ' ').map_or(text.len(), |n| start + n + 1);
            let word: f32 = text[start..end].iter().filter(|c| c.0 != ' ').map(|c| c.2).sum();
            if x > 0.0 && x + word > width {
                line += 1;
                x = 0.0;
            }
            for (letter, run, w) in &text[start..end] {
                let commit = flags & wrap::COMMIT != 0;
                match out.last_mut() {
                    Some(s) if s.line == line && s.run == *run => {
                        s.width += w;
                        s.end += 1;
                    }
                    last => {
                        let from = last.filter(|s| s.run == *run).map_or(0, |s| s.end);
                        if commit {
                            self.last_part += 1;
                            parts.push(self.last_part);
                        }
                        let handle = if commit { self.last_part } else { 0 };
                        out.push(Seg { line, run: *run, x, width: *w, handle, start: from, end: from + 1 });
                    }
                }
                if commit {
                    self.parts.entry(self.last_part).or_default().push(*w);
                    self.letters.entry(self.last_part).or_default().push(*letter);
                }
                x += w;
            }
            start = end;
        }
    }
    fn free_paragraph(&mut self, paragraph: u32) {
        // 0 is a paragraph that was never shaped.
        if paragraph != 0 {
            let gone = self.paragraphs.remove(&paragraph).expect("a paragraph that is freed once");
            gone.parts.iter().for_each(|part| drop((self.parts.remove(part), self.letters.remove(part))));
            self.log.borrow_mut().live_paragraphs -= 1;
        }
    }
    fn pick_color(&mut self, node: u32, value: &str) {
        self.log.borrow_mut().picking = Some((node, value.into()));
    }
    fn cut(&mut self, seg: u32, width: f32, keep_one: bool) -> f32 {
        let widths = self.parts.get_mut(&seg).expect("a part that is there");
        while widths.len() > usize::from(keep_one) && widths.iter().sum::<f32>() > width {
            widths.pop();
        }
        widths.iter().sum()
    }
    fn new_item(&mut self) -> u32 {
        self.log.borrow_mut().live_items += 1;
        // As in Godot, a new item gets the number of the last one that went.
        let item = self.free_items.pop().unwrap_or(self.items.len() as u32 + 1);
        self.items.insert(item);
        item
    }
    fn free_item(&mut self, item: u32) {
        self.log.borrow_mut().states.remove(&item);
        self.log.borrow_mut().hidden.remove(&item);
        self.log.borrow_mut().content.remove(&item);
        // What is in it stays, and is nowhere.
        for state in self.log.borrow_mut().states.values_mut().filter(|s| s.parent == item) {
            state.parent = NOWHERE;
        }
        assert!(self.items.remove(&item), "item {item} is freed once");
        self.free_items.push(item);
        self.log.borrow_mut().live_items -= 1;
    }
    fn show_item(&mut self, item: u32, shows: bool) {
        self.item(item);
        let hidden = &mut self.log.borrow_mut().hidden;
        assert!(if shows { hidden.remove(&item) } else { hidden.insert(item) }, "item {item} was so already");
    }
    fn update_item(&mut self, item: u32, state: &ItemState) {
        self.item(item);
        self.log.borrow_mut().states.insert(item, *state);
    }
    fn clear_item(&mut self, item: u32) {
        self.item(item);
        self.log.borrow_mut().content.remove(&item);
    }
    fn draw_box(&mut self, item: u32, paint: &BoxPaint) {
        if paint.shadow {
            self.log.borrow_mut().shadows.push(*paint);
        }
        let more = if paint.shadow { paint.blur + paint.spread } else { 0.0 };
        self.draw(item, [paint.x - more, paint.y - more, paint.w + 2.0 * more, paint.h + 2.0 * more], format!("{paint:?}"));
        let mut log = self.log.borrow_mut();
        log.boxes += 1;
        log.last_box = [paint.w, paint.h];
    }
    fn draw_text(&mut self, item: u32, part: u32, x: f32, baseline: f32, ink: Rgba) {
        self.item(item);
        let widths = self.parts.get(&part).unwrap_or_else(|| panic!("part {part} is gone"));
        let letters: String = self.letters[&part].chars().take(widths.len()).collect();
        self.draw(item, [x, baseline - 1.0, widths.iter().sum(), 1.0], format!("{letters} {ink:?}"));
        let mut log = self.log.borrow_mut();
        log.texts += 1;
        log.inks.push(ink);
        log.placed.push((part, x));
    }
    fn draw_polygon(&mut self, _: u32, _: &[[f32; 2]], _: Rgba) {}
    fn draw_mesh(&mut self, _: u32, points: &[[f32; 2]], _: &[Rgba]) {
        self.log.borrow_mut().triangles += points.len() / 3;
    }
    fn mask(&mut self, item: u32, part: u32) {
        self.item(item);
        self.part = part;
        let mut log = self.log.borrow_mut();
        log.masks += usize::from(part == 1);
        log.cuts += usize::from(part == 2);
    }
    fn draw_vector(&mut self, item: u32, markup: &str, rect: [f32; 4], tone: Option<Rgba>, _: bool) {
        self.draw(item, rect, format!("{markup} {tone:?}"));
        self.log.borrow_mut().vectors.push((markup.into(), rect, tone));
    }
    fn draw_rect(&mut self, item: u32, rect: [f32; 4], color: Rgba) {
        self.draw(item, rect, format!("{color:?}"));
        self.log.borrow_mut().rects.push((rect, color));
    }
    fn draw_picture(&mut self, item: u32, node: u32, rect: [f32; 4], part: [f32; 4], _: &[[f32; 2]; 4]) {
        self.draw(item, rect, format!("picture of {node} {part:?}"));
        self.log.borrow_mut().picture = Some((rect, part));
    }
    fn draw_blurred(&mut self, _: u32, _: u32, blur: f32, _: &BoxPaint, rect: [f32; 4], _: [f32; 4], _: &[[f32; 2]; 4]) {
        self.log.borrow_mut().blurred = Some((blur, rect));
    }
    fn let_go(&mut self, node: u32) {
        self.log.borrow_mut().let_go.push(node);
    }
    fn caret_x(&mut self, seg: u32, character: u32) -> f32 {
        self.parts[&seg].iter().take(character as usize).sum()
    }
    fn hit_char(&mut self, seg: u32, x: f32) -> u32 {
        let widths = &self.parts[&seg];
        (x / widths[0]).round().clamp(0.0, widths.len() as f32) as u32
    }
    fn breaks(&mut self, text: &str, words: bool) -> Vec<u32> {
        let chars: Vec<char> = text.chars().collect();
        if !words {
            return (1..=chars.len() as u32).collect();
        }
        let mut out = Vec::new();
        for i in 0..chars.len() {
            if chars[i] != ' ' && (i == 0 || chars[i - 1] == ' ') {
                out.push(i as u32);
            }
            if chars[i] != ' ' && chars.get(i + 1).is_none_or(|c| *c == ' ') {
                out.push(i as u32 + 1);
            }
        }
        out
    }
    fn clipboard_get(&mut self) -> String {
        self.log.borrow().clipboard.clone()
    }
    fn clipboard_set(&mut self, text: &str) {
        self.log.borrow_mut().clipboard = text.to_string();
    }
    fn text_input(&mut self, input: &TextInput) {
        self.log.borrow_mut().input = Some((input.active, input.text.to_string(), input.caret));
    }
}

pub struct Page {
    pub engine: Engine,
    pub log: Rc<RefCell<Log>>,
}

impl Page {
    /// Nodes are `(id, parent, tag, class, style)`; the first one is the root.
    pub fn new(nodes: &[(u32, u32, &str, &str, &str)]) -> Page {
        let log = Rc::new(RefCell::new(Log::default()));
        let mut engine = Engine::new(Box::new(Double { log: log.clone(), ..Double::default() }));
        engine.load(include_bytes!("../cascade.vgcss"), false).unwrap();
        engine.set_env(Env { width: 400.0, height: 800.0, dark: false, reduced_motion: false, hover: true });
        for (id, parent, tag, class, style) in nodes {
            engine.create_element(*id, tag);
            engine.set_attribute(*id, "class", Some(class));
            engine.set_attribute(*id, "style", Some(style));
            if *parent != 0 {
                engine.insert(*id, *parent, 0);
            }
        }
        engine.set_root(nodes[0].0);
        Page { engine, log }
    }
    pub fn flush(&mut self) {
        self.engine.update();
        self.engine.paint();
    }
    pub fn rect(&mut self, id: u32) -> [f32; 4] {
        self.flush();
        self.engine.rect(self.engine.node_of(id)).expect("a box")
    }
}

