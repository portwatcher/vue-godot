#![allow(dead_code)]
//! The engine with a test double instead of Godot: every character is half an em wide.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use vuegodot_css_core::engine::{Engine, Env};
use vuegodot_css_core::host::{wrap, BoxPaint, Host, ItemState, Run, Seg, TextInput};
use vuegodot_css_core::paint::{bounds, multiply, IDENTITY};
use vuegodot_css_core::value::Rgba;

/// The parent of an item that lost its parent.
pub const LOST: u32 = u32::MAX;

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
    /// Each text with its font, in the order of `fonts`, since a test cleared them.
    pub words: Vec<(String, u32)>,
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
    /// The texts and plain rectangles that each item holds: where, and what it is.
    pub content: HashMap<u32, Vec<([f32; 4], String)>>,
    /// The boxes that each item holds.
    pub boxes_in: HashMap<u32, Vec<BoxPaint>>,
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
    last_item: u32,
    /// The renderer gives the numbers of items that are gone to new ones.
    free_items: Vec<u32>,
    /// Widths of the characters of each committed part.
    parts: HashMap<u32, Vec<f32>>,
    /// And the characters themselves. An ellipsis cuts off the widths only.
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
        self.log.borrow_mut().content.entry(item).or_default().push((rect, what));
    }
}

/// Left, top, right and bottom of x, y, width and height.
fn corners([x, y, w, h]: [f32; 4]) -> [f32; 4] {
    [x, y, x + w, y + h]
}

impl Log {
    /// The texts and plain rectangles that show in a window with this size, from the back to the front: x, y, width and height,
    /// and what it is.
    pub fn shown(&self, size: [f32; 2]) -> Vec<([f32; 4], &str)> {
        let mut inside: HashMap<u32, Vec<(i32, u32)>> = HashMap::new();
        for (item, state) in &self.states {
            inside.entry(state.parent).or_default().push((state.index, *item));
        }
        inside.values_mut().for_each(|list| list.sort_unstable());
        let mut out = Vec::new();
        self.look(0, &inside, IDENTITY, corners([0.0, 0.0, size[0], size[1]]), &mut out);
        out
    }
    /// Where an item is in the window.
    pub fn matrix_of(&self, item: u32) -> [f32; 6] {
        let state = &self.states[&item];
        let Some(parent) = self.states.get(&state.parent) else { return state.matrix };
        let scroll = if state.above != 0 { [0.0; 2] } else { parent.scroll };
        multiply(&self.matrix_of(state.parent), &multiply(&[1.0, 0.0, 0.0, 1.0, -scroll[0], -scroll[1]], &state.matrix))
    }

    fn look<'a>(&'a self, item: u32, inside: &HashMap<u32, Vec<(i32, u32)>>, at: [f32; 6], clip: [f32; 4], out: &mut Vec<([f32; 4], &'a str)>) {
        for (_, child) in inside.get(&item).into_iter().flatten().filter(|(_, child)| !self.hidden.contains(child)) {
            let state = &self.states[child];
            let at = multiply(&at, &state.matrix);
            let cut = |rect: [f32; 4]| -> Option<[f32; 4]> {
                let [left, top, right, bottom] = corners(bounds(&at, corners(rect)));
                let part = [left.max(clip[0]), top.max(clip[1]), right.min(clip[2]), bottom.min(clip[3])];
                (part[0] < part[2] && part[1] < part[3]).then_some(part)
            };
            for (rect, what) in self.content.get(child).into_iter().flatten().filter(|(rect, _)| cut(*rect).is_some()) {
                out.push((bounds(&at, corners(*rect)).map(|v| (v * 10.0).round() / 10.0), what));
            }
            if let Some(clip) = if state.clip == 0 { Some(clip) } else { cut(state.clip_rect) } {
                let moved = multiply(&at, &[1.0, 0.0, 0.0, 1.0, -state.scroll[0], -state.scroll[1]]);
                self.look(*child, inside, moved, clip, out);
            }
        }
    }
}

impl Host for Double {
    fn font(&mut self, family: &str, _: u16, _: bool, language: &str) -> u32 {
        let mut log = self.log.borrow_mut();
        log.fonts.push(format!("{family}|{language}"));
        log.fonts.len() as u32 - 1
    }
    fn font_metrics(&mut self, _: u32, size: f32) -> (f32, f32) {
        (size * 0.75, size * 0.25)
    }
    fn shape(&mut self, runs: &[Run]) -> (u32, f32) {
        let mut out = Vec::new();
        self.log.borrow_mut().runs = runs.iter().map(|run| (run.size, run.features)).collect();
        for (i, run) in runs.iter().enumerate() {
            self.log.borrow_mut().shaped = run.text.to_string();
            self.log.borrow_mut().words.push((run.text.to_string(), run.font));
            if run.text.is_empty() {
                out.push(('\u{fffc}', i as u32, run.width));
            }
            out.extend(run.text.chars().map(|c| (c, i as u32, if c == '\n' { 0.0 } else { run.size * 0.5 + run.letter_spacing })));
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
            let end = text[start..].iter().position(|c| matches!(c.0, ' ' | '\n')).map_or(text.len(), |n| start + n + 1);
            let word: f32 = text[start..end].iter().filter(|c| c.0 != ' ').map(|c| c.2).sum();
            if start > 0 && text[start - 1].0 == '\n' || x > 0.0 && x + word > width {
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
        let item = self.free_items.pop().unwrap_or_else(|| {
            self.last_item += 1;
            self.last_item
        });
        self.items.insert(item);
        item
    }
    fn free_item(&mut self, item: u32) {
        self.log.borrow_mut().states.remove(&item);
        self.log.borrow_mut().hidden.remove(&item);
        self.log.borrow_mut().content.remove(&item);
        self.log.borrow_mut().boxes_in.remove(&item);
        assert!(self.items.remove(&item), "item {item} is freed once");
        self.free_items.push(item);
        // What is in it stays without a place until it gets another one.
        self.log.borrow_mut().states.values_mut().filter(|s| s.parent == item).for_each(|s| s.parent = LOST);
        self.log.borrow_mut().live_items -= 1;
    }
    fn show_item(&mut self, item: u32, shows: bool) {
        self.item(item);
        let hidden = &mut self.log.borrow_mut().hidden;
        assert!(if shows { hidden.remove(&item) } else { hidden.insert(item) }, "item {item} was so already");
    }
    fn update_item(&mut self, item: u32, state: &ItemState) {
        self.item(item);
        if state.above != 0 {
            self.item(state.parent);
        }
        self.log.borrow_mut().states.insert(item, *state);
    }
    fn clear_item(&mut self, item: u32) {
        self.item(item);
        self.log.borrow_mut().content.remove(&item);
        self.log.borrow_mut().boxes_in.remove(&item);
    }
    fn draw_box(&mut self, item: u32, paint: &BoxPaint) {
        if paint.shadow {
            self.log.borrow_mut().shadows.push(*paint);
        }
        self.item(item);
        let mut log = self.log.borrow_mut();
        log.boxes += 1;
        log.boxes_in.entry(item).or_default().push(*paint);
        log.last_box = [paint.w, paint.h];
    }
    fn draw_text(&mut self, item: u32, part: u32, x: f32, baseline: f32, ink: Rgba) {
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
        let mut log = self.log.borrow_mut();
        log.masks += usize::from(part == 1);
        log.cuts += usize::from(part == 2);
    }
    fn draw_vector(&mut self, _: u32, markup: &str, rect: [f32; 4], tone: Option<Rgba>, _: bool) {
        self.log.borrow_mut().vectors.push((markup.into(), rect, tone));
    }
    fn draw_rect(&mut self, item: u32, rect: [f32; 4], color: Rgba) {
        self.draw(item, rect, format!("{color:?}"));
        self.log.borrow_mut().rects.push((rect, color));
    }
    fn draw_picture(&mut self, _: u32, _: u32, rect: [f32; 4], part: [f32; 4], _: &[[f32; 2]; 4]) {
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
    fn hit_whole(&mut self, seg: u32, count: u32, x: f32) -> u32 {
        assert_eq!(self.letters[&seg].chars().count(), count as usize);
        // Every letter of a part has the same width, also those that are cut off.
        (x / self.parts[&seg][0]).round().clamp(0.0, count as f32) as u32
    }
    fn selection(&mut self, seg: u32, start: u32, end: u32) -> Vec<[f32; 2]> {
        let (from, to) = (self.caret_x(seg, start), self.caret_x(seg, end));
        if from < to { vec![[from, to]] } else { Vec::new() }
    }
    fn breaks(&mut self, text: &str, words: bool) -> Vec<u32> {
        let chars: Vec<char> = text.chars().collect();
        if !words {
            return (1..=chars.len() as u32).collect();
        }
        // As Godot: only letters and digits, so `don't` is two words here.
        let is_word = |at: usize| chars.get(at).is_some_and(|c| c.is_alphanumeric());
        (0..=chars.len()).filter(|at| is_word(*at) != (*at > 0 && is_word(at - 1))).map(|at| at as u32).collect()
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

pub type Change = fn(&mut Engine);

/// Items with what they hold.
#[derive(Debug, Default, PartialEq)]
pub struct Undrawn(pub Vec<(u32, String)>);

/// Rectangles in the window, and what is drawn there.
pub type Parts = Vec<([f32; 4], String)>;

/// Whether two pictures are the same, but for the last digits of the numbers. See `a_mark_that_is_very_long_can_round_to_another_pixel`.
pub fn same_parts(a: &Parts, b: &Parts) -> bool {
    let near = |(a, b): (&f32, &f32)| a.to_bits() == b.to_bits() || (a - b).abs() <= a.abs() * 1e-6;
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| a.1 == b.1 && a.0.iter().zip(&b.0).all(near))
}

pub struct Page {
    pub engine: Engine,
    pub log: Rc<RefCell<Log>>,
    /// What a listener does, and how many events come before.
    pub listener: Option<(usize, Change)>,
}

impl Page {
    /// Nodes are `(id, parent, tag, class, style)`; the first one is the root.
    pub fn new(nodes: &[(u32, u32, &str, &str, &str)]) -> Page {
        let log = Rc::new(RefCell::new(Log::default()));
        let mut engine = Engine::new(Box::new(Double { log: log.clone(), ..Double::default() }));
        engine.places.checked = true;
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
        Page { engine, log, listener: None }
    }
    pub fn flush(&mut self) {
        self.engine.update();
        self.engine.paint();
    }
    /// What shows in a window of this size.
    pub fn parts(&self, size: [f32; 2]) -> Parts {
        self.log.borrow().shown(size).into_iter().map(|(rect, what)| (rect, what.to_string())).collect()
    }
    /// What each item holds, by the public number of its box.
    pub fn contents(&self) -> Vec<(u32, String)> {
        let log = self.log.borrow();
        let boxes = self.engine.nodes.iter().filter_map(|n| Some((n.public, n.layout.as_deref()?)));
        let mut out: Vec<(u32, String)> = boxes
            .flat_map(|(id, l)| [(id, l.item), (id, l.front)])
            .filter(|(_, item)| *item != 0)
            .map(|(id, item)| (id, format!("{:?} {:?}", log.content.get(&item), log.boxes_in.get(&item))))
            .collect();
        out.sort();
        out
    }
    /// Draws what waits for the picture to be out. Returns what should not have waited: what changed in items that are not hidden.
    pub fn finish(&mut self) -> Undrawn {
        let look = |page: &Page| -> HashMap<u32, String> {
            let log = page.log.borrow();
            let hidden = |item: &u32| {
                let mut up = *item;
                while up != 0 && up != LOST {
                    if log.hidden.contains(&up) {
                        return true;
                    }
                    up = log.states.get(&up).map_or(0, |s| s.parent);
                }
                false
            };
            log.states.keys().filter(|item| !hidden(item)).map(|item| (*item, format!("{:?} {:?}", log.content.get(item), log.boxes_in.get(item)))).collect()
        };
        let before = look(self);
        self.engine.draw_late();
        let mut out: Vec<_> = look(self).into_iter().filter(|(item, after)| before.get(item) != Some(after)).collect();
        out.sort();
        Undrawn(out)
    }
    pub fn rect(&mut self, id: u32) -> [f32; 4] {
        self.flush();
        self.engine.rect(self.engine.node_of(id)).expect("a box")
    }
}

