//! The engine with a test double instead of Godot: every character is half an em wide.

use std::cell::RefCell;
use std::rc::Rc;
use vuegodot_css_core::engine::{Engine, Env};
use vuegodot_css_core::host::{wrap, BoxPaint, Host, ItemState, Run, Seg, TextInput};
use vuegodot_css_core::table::{media_matches, MediaEnv};
use vuegodot_css_core::value::Rgba;

#[derive(Default)]
struct Log {
    boxes: usize,
    live_items: i32,
    live_paragraphs: i32,
    texts: usize,
    clipboard: String,
    /// Active, text, and the place of the caret.
    input: Option<(bool, String, [f32; 4])>,
}

#[derive(Default)]
struct Double {
    log: Rc<RefCell<Log>>,
    /// Characters with the run they belong to and their width.
    paragraphs: Vec<Vec<(char, u32, f32)>>,
    items: u32,
    /// Widths of the characters of each committed part.
    parts: Vec<Vec<f32>>,
}

impl Host for Double {
    fn font(&mut self, _: &str, _: u16, _: bool) -> u32 {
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
    fn draw_rect(&mut self, _: u32, _: [f32; 4], _: Rgba) {}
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

struct Page {
    engine: Engine,
    log: Rc<RefCell<Log>>,
}

impl Page {
    /// Nodes are `(id, parent, tag, class, style)`; the first one is the root.
    fn new(nodes: &[(u32, u32, &str, &str, &str)]) -> Page {
        let log = Rc::new(RefCell::new(Log::default()));
        let mut engine = Engine::new(Box::new(Double { log: log.clone(), ..Double::default() }));
        engine.load(include_bytes!("cascade.vgcss"), false).unwrap();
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
    fn flush(&mut self) {
        self.engine.update();
        self.engine.paint();
    }
    fn rect(&mut self, id: u32) -> [f32; 4] {
        self.flush();
        self.engine.rect(self.engine.node_of(id)).expect("a box")
    }
}

#[test]
fn a_later_layer_wins_over_specificity_and_order() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "w-20", "")]);
    assert_eq!(page.rect(2)[2], 20.0);
}

#[test]
fn important_wins_and_inline_style_wins_over_rules() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "late w-20", "width: 33px; height: 50px")]);
    assert_eq!(page.rect(2)[2..], [33.0, 7.0]);
}

#[test]
fn custom_properties_inherit_and_registered_ones_have_an_initial_value() {
    let mut page = Page::new(&[
        (1, 0, "div", "scope", ""),
        (2, 1, "div", "themed", ""),
        (3, 1, "div", "card", ""),
        (4, 3, "div", "w-20", ""),
        (5, 3, "div", "grow", ""),
    ]);
    assert_eq!(page.rect(2)[2], 42.0);
    assert_eq!(page.rect(5)[0], 23.0);
    assert_eq!(page.rect(5)[2], 177.0);
}

#[test]
fn has_and_state_changes_restyle() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "card", ""), (3, 2, "div", "on", "")]);
    assert_eq!(page.rect(3)[0], 0.0);
    page.engine.set_attribute(3, "class", Some("on mark"));
    assert_eq!(page.rect(3)[0], 10.0);
    page.engine.set_state(3, 1, true);
    assert_eq!(page.rect(3)[2], 77.0);
}

#[test]
fn media_queries_follow_the_viewport() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "wide", "")]);
    assert_eq!(page.rect(2)[2], 400.0);
    page.engine.set_env(Env { width: 600.0, height: 800.0, dark: false, reduced_motion: false, hover: true });
    assert_eq!(page.rect(2)[2], 500.0);
}

#[test]
fn media_conditions() {
    let env = MediaEnv { width: 700.0, height: 800.0, dark: true, reduced_motion: false, hover: false };
    let yes = [
        "", "screen", "(width>=40rem)", "(40rem<=width<60rem)", "(min-width:700px) and (hover:none)", "(width<3px) or (width>3px)",
        "print,(prefers-color-scheme:dark)", "not all and (width<3px)", "not (width<3px)", "(width>=1px) and (not (hover:hover))",
        "print,(width>1px)&&(height>1px)", "not (forced-colors:active)",
    ];
    let no = [
        "print", "(width>=60rem)", "(40rem<=width<43rem)", "not all", "(width>1px) and (hover:hover)", "print,(width>1px)&&(height<1px)",
        "(forced-colors:active)", "((width<1px) or (height<1px))",
    ];
    for query in yes {
        assert!(media_matches(query, &env), "{query}");
    }
    for query in no {
        assert!(!media_matches(query, &env), "{query}");
    }
}

#[test]
fn text_wraps_and_a_text_change_moves_what_follows() {
    let mut page = Page::new(&[(1, 0, "div", "", "font-size: 20px; line-height: 30px"), (2, 1, "div", "", "width: 50px"), (3, 1, "div", "", "height: 5px")]);
    page.engine.create_text(4, "aaa");
    page.engine.insert(4, 2, 0);
    assert_eq!(page.rect(3)[1], 30.0);
    page.engine.set_text(4, "aaa bbb ccc");
    assert_eq!(page.rect(3)[1], 90.0);
}

#[test]
fn grid_absolute_and_transform() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "display: grid; grid-template-columns: 1fr 2fr; width: 300px; position: relative; height: 40px"),
        (3, 2, "div", "", ""),
        (4, 2, "div", "", ""),
        (5, 2, "div", "", "position: absolute; left: 50%; width: 20px; height: 20px; transform: translate(-50%, 0) scale(2)"),
    ]);
    assert_eq!(page.rect(4), [100.0, 0.0, 200.0, 40.0]);
    assert_eq!(page.rect(5), [130.0, -10.0, 40.0, 40.0]);
}

#[test]
fn insert_moves_a_node_and_remove_frees_everything() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "height: 10px"),
        (3, 1, "div", "", "height: 20px"),
        (4, 3, "div", "", "height: 5px"),
    ]);
    page.engine.create_text(5, "text");
    page.engine.insert(5, 4, 0);
    page.flush();
    page.engine.insert(3, 1, 2);
    assert_eq!(page.rect(2)[1], 20.0);
    page.engine.remove(3);
    assert_eq!(page.rect(2)[1], 0.0);
    assert_eq!(page.log.borrow().live_items, 2);
    assert_eq!(page.log.borrow().live_paragraphs, 0);
}

#[test]
fn an_insert_into_its_own_subtree_does_nothing() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", ""), (3, 2, "div", "", "height: 4px")]);
    page.engine.insert(2, 3, 0);
    page.engine.insert(2, 2, 0);
    page.engine.insert(77, 1, 0);
    assert_eq!(page.rect(2)[3], 4.0);
}

#[test]
fn detach_keeps_a_subtree_and_remove_forgets_its_ids() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "height: 10px"), (3, 2, "div", "", "height: 4px")]);
    page.flush();
    page.engine.take_out(2);
    page.flush();
    assert_eq!(page.log.borrow().live_items, 1);
    page.engine.insert(2, 1, 0);
    assert_eq!(page.rect(3)[3], 4.0);
    page.engine.remove(2);
    page.engine.create_element(9, "div");
    page.engine.insert(9, 1, 0);
    page.engine.set_attribute(3, "style", Some("height: 50px"));
    assert_eq!(page.rect(9)[3], 0.0);
}

/// Random changes must give the same boxes as a fresh page with the final tree.
#[test]
fn incremental_updates_equal_a_fresh_build() {
    const STYLES: [&str; 9] = [
        "", "display: flex; gap: 3px", "display: inline-block; padding: 2px", "display: none", "position: absolute; width: 9px; height: 8px",
        "display: inline", "height: 12px; margin: 5px", "display: grid; grid-template-columns: 1fr 1fr", "position: relative; font-size: 12px",
    ];
    const CLASSES: [&str; 5] = ["", "card", "mark", "grow", "scope"];
    let mut seed = 7u32;
    let mut random = |n: usize| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (seed >> 16) as usize % n
    };
    for round in 0..4000 {
        // `tree[id]` is the parent, the children in order and the content. Even ids are elements.
        let mut children: Vec<Vec<u32>> = vec![Vec::new(); 2];
        let mut looks: Vec<(usize, usize)> = vec![(0, 0); 2];
        let mut page = Page::new(&[(1, 0, "div", "", "")]);
        for step in 0..60 {
            let mut live = vec![1u32];
            let mut at = 0;
            while at < live.len() {
                live.extend(&children[live[at] as usize]);
                at += 1;
            }
            let elements: Vec<u32> = live.iter().copied().filter(|id| *id == 1 || id % 2 == 0).collect();
            let picked = live[random(live.len())];
            match random(6) {
                0..=2 => {
                    let id = children.len() as u32;
                    children.push(Vec::new());
                    looks.push((random(STYLES.len()), random(CLASSES.len())));
                    if id % 2 == 0 {
                        page.engine.create_element(id, "div");
                        page.engine.set_attribute(id, "style", Some(STYLES[looks[id as usize].0]));
                        page.engine.set_attribute(id, "class", Some(CLASSES[looks[id as usize].1]));
                    } else {
                        page.engine.create_text(id, &"word ".repeat(looks[id as usize].0));
                    }
                    let parent = elements[random(elements.len())];
                    let siblings = &mut children[parent as usize];
                    let place = random(siblings.len() + 1);
                    page.engine.insert(id, parent, siblings.get(place).copied().unwrap_or(0));
                    siblings.insert(place, id);
                }
                3 if picked != 1 => {
                    for list in &mut children {
                        list.retain(|id| *id != picked);
                    }
                    if random(2) == 0 {
                        page.engine.remove(picked);
                    } else {
                        page.engine.take_out(picked);
                    }
                }
                _ if picked != 1 && picked % 2 == 0 => {
                    looks[picked as usize] = (random(STYLES.len()), random(CLASSES.len()));
                    page.engine.set_attribute(picked, "style", Some(STYLES[looks[picked as usize].0]));
                    page.engine.set_attribute(picked, "class", Some(CLASSES[looks[picked as usize].1]));
                }
                _ => {}
            }
            if random(3) == 0 {
                page.flush();
            }
            let _ = step;
        }
        page.flush();
        let mut fresh = Page::new(&[(1, 0, "div", "", "")]);
        let mut order = vec![1u32];
        let mut at = 0;
        while at < order.len() {
            let parent = order[at];
            for &id in &children[parent as usize] {
                let (style, class) = looks[id as usize];
                if id % 2 == 0 {
                    fresh.engine.create_element(id, "div");
                    fresh.engine.set_attribute(id, "style", Some(STYLES[style]));
                    fresh.engine.set_attribute(id, "class", Some(CLASSES[class]));
                } else {
                    fresh.engine.create_text(id, &"word ".repeat(style));
                }
                fresh.engine.insert(id, parent, 0);
                order.push(id);
            }
            at += 1;
        }
        fresh.flush();
        for id in order {
            let boxes = [&page, &fresh].map(|p| p.engine.rect(p.engine.node_of(id)));
            assert_eq!(boxes[0], boxes[1], "round {round}, node {id}");
        }
        let count = |p: &Page| (p.log.borrow().live_items, p.log.borrow().live_paragraphs);
        assert_eq!(count(&page), count(&fresh), "round {round}: boxes or paragraphs leak");
    }
}

#[test]
fn a_colour_change_repaints_one_box_and_does_not_lay_out() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "background: red; height: 9px"), (3, 1, "div", "", "background: red; height: 9px")]);
    page.flush();
    page.log.borrow_mut().boxes = 0;
    page.engine.stats = Default::default();
    page.engine.set_attribute(2, "style", Some("background: blue; height: 9px"));
    page.flush();
    assert_eq!(page.log.borrow().boxes, 1);
    assert_eq!((page.engine.stats.painted, page.engine.stats.measured, page.engine.stats.boxes_built), (1, 0, 0));
}

#[test]
fn a_broken_table_is_refused() {
    let mut page = Page::new(&[(1, 0, "div", "", "")]);
    assert!(page.engine.load(b"nope", false).is_err());
    let table = include_bytes!("cascade.vgcss");
    assert!(page.engine.load(&table[..table.len() / 2], false).is_err());
}
