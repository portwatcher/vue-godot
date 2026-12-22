#![allow(dead_code)]
//! The engine with a test double instead of Godot: every character is half an em wide.

use std::cell::RefCell;
use std::rc::Rc;
use vuegodot_css_core::engine::{Engine, Env};
use vuegodot_css_core::host::{wrap, BoxPaint, Host, ItemState, Run, Seg, TextInput};
use vuegodot_css_core::value::Rgba;

#[derive(Default)]
pub struct Log {
    pub boxes: usize,
    pub live_items: i32,
    pub live_paragraphs: i32,
    pub texts: usize,
    /// Family and language of each font that the engine asked for.
    pub fonts: Vec<String>,
    /// Place and visible part of the last picture.
    pub picture: Option<([f32; 4], [f32; 4])>,
    pub triangles: usize,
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
    paragraphs: Vec<Vec<(char, u32, f32)>>,
    items: u32,
    /// Widths of the characters of each committed part.
    parts: Vec<Vec<f32>>,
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
        for (i, run) in runs.iter().enumerate() {
            if run.text.is_empty() {
                out.push(('\u{fffc}', i as u32, run.width));
            }
            out.extend(run.text.chars().map(|c| (c, i as u32, run.size * 0.5 + run.letter_spacing)));
        }
        let width = out.iter().map(|c| c.2).sum();
        self.paragraphs.push(out);
        self.log.borrow_mut().live_paragraphs += 1;
        (self.paragraphs.len() as u32, width)
    }
    fn wrap(&mut self, paragraph: u32, width: f32, flags: u32, out: &mut Vec<Seg>) {
        let text = &self.paragraphs[paragraph as usize - 1];
        let (mut line, mut x, mut start) = (0, 0.0, 0);
        while start < text.len() {
            let end = text[start..].iter().position(|c| c.0 == ' ').map_or(text.len(), |n| start + n + 1);
            let word: f32 = text[start..end].iter().filter(|c| c.0 != ' ').map(|c| c.2).sum();
            if x > 0.0 && x + word > width {
                line += 1;
                x = 0.0;
            }
            for (_, run, w) in &text[start..end] {
                let commit = flags & wrap::COMMIT != 0;
                match out.last_mut() {
                    Some(s) if s.line == line && s.run == *run => {
                        s.width += w;
                        s.end += 1;
                    }
                    last => {
                        let from = last.filter(|s| s.run == *run).map_or(0, |s| s.end);
                        if commit {
                            self.parts.push(Vec::new());
                        }
                        let handle = if commit { self.parts.len() as u32 } else { 0 };
                        out.push(Seg { line, run: *run, x, width: *w, handle, start: from, end: from + 1 });
                    }
                }
                if commit {
                    self.parts.last_mut().unwrap().push(*w);
                }
                x += w;
            }
            start = end;
        }
    }
    fn free_paragraph(&mut self, paragraph: u32) {
        // 0 is a paragraph that was never shaped.
        self.log.borrow_mut().live_paragraphs -= i32::from(paragraph != 0);
    }
    fn new_item(&mut self) -> u32 {
        self.log.borrow_mut().live_items += 1;
        self.items += 1;
        self.items
    }
    fn free_item(&mut self, _: u32) {
        self.log.borrow_mut().live_items -= 1;
    }
    fn update_item(&mut self, _: u32, _: &ItemState) {}
    fn clear_item(&mut self, _: u32) {}
    fn draw_box(&mut self, _: u32, _: &BoxPaint) {
        self.log.borrow_mut().boxes += 1;
    }
    fn draw_text(&mut self, _: u32, _: u32, _: f32, _: f32, _: Rgba) {
        self.log.borrow_mut().texts += 1;
    }
    fn draw_polygon(&mut self, _: u32, _: &[[f32; 2]], _: Rgba) {}
    fn draw_mesh(&mut self, _: u32, points: &[[f32; 2]], _: &[Rgba]) {
        self.log.borrow_mut().triangles += points.len() / 3;
    }
    fn draw_vector(&mut self, _: u32, markup: &str, rect: [f32; 4], tone: Option<Rgba>) {
        self.log.borrow_mut().vectors.push((markup.into(), rect, tone));
    }
    fn draw_rect(&mut self, _: u32, _: [f32; 4], _: Rgba) {}
    fn draw_picture(&mut self, _: u32, _: u32, rect: [f32; 4], part: [f32; 4], _: &[[f32; 2]; 4]) {
        self.log.borrow_mut().picture = Some((rect, part));
    }
    fn let_go(&mut self, node: u32) {
        self.log.borrow_mut().let_go.push(node);
    }
    fn caret_x(&mut self, seg: u32, character: u32) -> f32 {
        self.parts[seg as usize - 1].iter().take(character as usize).sum()
    }
    fn hit_char(&mut self, seg: u32, x: f32) -> u32 {
        let widths = &self.parts[seg as usize - 1];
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

