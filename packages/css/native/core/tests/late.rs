//! Rows far from the screen are drawn when they come near. What shows then is the same as in a page that never drew
//! anything else.

mod common;

use common::Page;
use vuegodot_css_core::engine::hosted;

const SIZE: [f32; 2] = [400.0, 800.0];
const PORT: &str = "height: 700px; overflow-y: auto; position: relative";

impl Page {
    fn picture(&self) -> Vec<String> {
        self.log.borrow().picture(SIZE)
    }
    fn go(&mut self, id: u32, y: f32) {
        self.engine.scroll_to(self.engine.node_of(id), [0.0, y]);
    }
    fn at(&self, id: u32) -> [f32; 2] {
        self.engine.scroll_of(self.engine.node_of(id))
    }
    fn is_drawn(&self, id: u32) -> bool {
        self.engine.item_of(self.engine.node_of(id)) != 0
    }
    fn is_hidden(&self, id: u32) -> bool {
        self.engine.nodes[self.engine.node_of(id) as usize].layout.as_deref().is_some_and(|l| l.hidden)
    }
}

/// A list with 200 rows of 100 px, with the numbers from 10 on.
fn list(more: &[(u32, u32, &'static str, &'static str, &'static str)]) -> Page {
    let mut nodes = vec![(1, 0, "div", "", ""), (2, 1, "div", "", PORT), (3, 2, "div", "", "padding: 10px")];
    nodes.extend((10..210).map(|id| (id, 3, "div", "", "height: 100px; background: red; position: relative")));
    nodes.extend(more);
    Page::new(&nodes)
}

#[test]
fn a_row_is_drawn_when_it_comes_near() {
    let mut page = list(&[(300, 100, "div", "", "height: 20px; background: blue")]);
    page.flush();
    // 200 px more than the box shows.
    let drawn: Vec<u32> = (10..210).filter(|id| page.is_drawn(*id)).collect();
    assert_eq!(drawn, (10..19).collect::<Vec<_>>());
    assert_eq!(page.engine.stats.painted, 12);
    assert!(!page.is_drawn(300) && page.is_hidden(100));
    // The row counts as one that shows at once, and the paint of the same frame draws it.
    page.go(2, 9000.0);
    assert!(!page.is_hidden(100));
    page.flush();
    assert!(page.is_drawn(300));
    assert_eq!(page.picture().iter().filter(|line| line.contains("w: 380.0, h: 100.0")).count(), 8);
    // Nothing is drawn a second time.
    let painted = page.engine.stats.painted;
    page.go(2, 0.0);
    page.flush();
    page.go(2, 9000.0);
    page.flush();
    assert_eq!(page.engine.stats.painted, painted);
}

#[test]
fn a_change_far_from_the_screen_waits_too() {
    let mut page = list(&[]);
    page.flush();
    page.go(2, 9000.0);
    page.flush();
    page.go(2, 0.0);
    page.flush();
    let painted = page.engine.stats.painted;
    page.engine.set_attribute(100, "style", Some("height: 100px; background: lime"));
    page.flush();
    assert_eq!(page.engine.stats.painted, painted);
    page.go(2, 9000.0);
    page.flush();
    assert_eq!(page.engine.stats.painted, painted + 1);
}

#[test]
fn what_reaches_the_screen_is_drawn_however_far_its_row_is() {
    let cases = [
        (300, 100, "div", "", "position: absolute; margin-top: -9000px; height: 10px; width: 10px; background: blue"),
        (300, 100, "div", "", "height: 10px; width: 10px; background: blue; transform: translateY(-9000px)"),
        (300, 100, "div", "", "height: 10px; width: 10px; background: blue; box-shadow: 0 -9000px 0 5px lime"),
        (300, 100, "div", "", "height: 10px; width: 10px; background: blue; position: sticky; top: 0"),
        (300, 100, "div", "", "height: 10px; width: 10px; background: blue; position: fixed; top: 0"),
        (300, 100, "div", "", "height: 10px; width: 10px; background: blue; position: absolute; top: -9000px; z-index: 3"),
    ];
    for case in cases {
        let mut page = list(&[case]);
        page.flush();
        assert!(page.is_drawn(300), "{}", case.4);
        assert!(!page.is_drawn(101), "{}", case.4);
    }
    // What the row cuts off cannot show.
    let mut page = list(&[(300, 100, "div", "", "overflow: hidden; height: 50px"), (301, 300, "div", "", "height: 10px; transform: translateY(-9000px)")]);
    page.flush();
    assert!(!page.is_drawn(300));
}

#[test]
fn a_row_that_moves_by_itself_is_drawn_on_the_way() {
    let still = "height: 10px; width: 10px; background: blue; transition: transform 100ms linear, opacity 100ms linear";
    let mut page = list(&[(300, 100, "div", "", still)]);
    page.flush();
    page.engine.frame(0.0);
    let mut move_it = |more: &str, from: f64| {
        page.engine.set_attribute(300, "style", Some(&format!("{still}; {more}")));
        page.flush();
        for frame in 1..=10 {
            page.engine.frame(from + f64::from(frame) * 16.0);
            page.flush();
        }
        page.is_drawn(300)
    };
    assert!(!move_it("opacity: 0.5", 0.0), "an opacity moves nothing");
    assert!(move_it("transform: translateY(-9000px)", 200.0));
    let blue = page.picture().iter().filter(|line| line.contains("w: 10.0, h: 10.0")).count();
    assert_eq!(blue, 1);
}

#[test]
fn a_list_that_moves_by_itself_shows_what_comes_near() {
    let look = |up: u32, more: &str| format!("padding: 10px{more}; transform: translateY(-{up}px)");
    for (from, to) in [(0, 9000), (9000, 0), (9000, 3000)] {
        let mut page = list(&[]);
        page.engine.set_attribute(3, "style", Some(&look(from, "")));
        page.flush();
        page.engine.frame(0.0);
        // `none` has no translation.
        let last = if to == 0 { "padding: 10px; transition: transform 100ms linear".into() } else { look(to, "; transition: transform 100ms linear") };
        page.engine.set_attribute(3, "style", Some(&last));
        page.flush();
        for frame in 0..=10 {
            page.engine.frame(f64::from(frame) * 16.0);
            page.flush();
            let up = from as f32 + (to as f32 - from as f32) * (frame as f32 * 0.16).min(1.0);
            let mut new = list(&[]);
            new.engine.set_attribute(3, "style", Some(&format!("padding: 10px; transform: translateY({}px)", -up)));
            new.flush();
            let places = |page: &Page| page.picture().iter().map(|line| line.split_once(']').expect("a place").0.to_string()).collect::<Vec<_>>();
            assert_eq!(places(&page).len(), places(&new).len(), "from {from} to {to}, frame {frame}");
        }
    }
}

#[test]
fn a_control_of_godot_always_has_its_item() {
    let mut page = list(&[(300, 100, "div", "", "height: 10px")]);
    page.flush();
    assert!(page.engine.slot(300).is_none());
    page.engine.set_hosted(300, hosted::CONTROL, true);
    page.flush();
    assert!(page.engine.slot(300).is_some());
    assert!(page.is_hidden(100));
}

struct Random(u64);

impl Random {
    fn below(&mut self, limit: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 20) % limit as u64) as usize
    }
}

const ROWS: [&str; 14] = [
    "background: red", "background: lime; position: relative", "box-shadow: 0 300px 20px 5px blue", "transform: translateY(-400px); background: red",
    "position: sticky; top: 0; background: gold", "position: relative; z-index: 2; background: teal", "overflow: hidden; border-radius: 12px; background: navy",
    "margin-top: -250px; background: pink", "opacity: 0.5; background: red", "display: none", "position: absolute; top: 40px; background: olive",
    "transition: transform 60ms linear; transform: translateX(20px); background: red", "transition: transform 60ms linear; transform: translateY(900px); background: red",
    "position: relative; z-index: -1; background: gray",
];
const PARTS: [&str; 7] = [
    "", "position: absolute; top: -900px; height: 20px; width: 20px; background: blue", "position: absolute; z-index: 4; height: 9px; width: 9px; background: blue",
    "transform: rotate(30deg); width: 40px; background: blue", "overflow-y: auto; height: 60px; background: silver", "font-size: 30px; box-shadow: 0 0 9px red",
    "position: absolute; bottom: -1500px; height: 9px; width: 9px; background: blue",
];
const WRAPS: [&str; 5] = ["", "padding: 30px", "border-radius: 20px; overflow: hidden", "display: grid; grid-template-columns: 1fr 1fr", "position: relative; z-index: 1"];
const TEXTS: [&str; 4] = ["one", "some more words than fit into one line of a narrow column of text", "", "row"];

#[derive(Clone)]
struct Line {
    id: u32,
    row: usize,
    part: usize,
    text: usize,
    /// Boxes in the inner box.
    inner: u32,
}

/// Of `random_lists_show_the_same_as_new_ones`, which takes about a second for three of them: `VGCSS_LATE_SEEDS=2000`.
const SEEDS: u64 = 20;

/// Each row has the numbers up to 30 after its own: its inner box, a text in it, and the boxes in it.
impl Line {
    fn build(&self, page: &mut Page) {
        let engine = &mut page.engine;
        engine.create_element(self.id, "div");
        engine.create_element(self.id + 1, "div");
        engine.create_text(self.id + 2, TEXTS[self.text]);
        engine.insert(self.id + 2, self.id + 1, 0);
        for box_ in 0..self.inner {
            engine.create_element(self.id + 3 + box_, "div");
            engine.set_attribute(self.id + 3 + box_, "style", Some("height: 40px; border: 1px solid black"));
            engine.insert(self.id + 3 + box_, self.id + 1, 0);
        }
        engine.insert(self.id + 1, self.id, 0);
        self.dress(page);
    }
    fn dress(&self, page: &mut Page) {
        page.engine.set_attribute(self.id, "style", Some(&format!("min-height: 60px; {}", ROWS[self.row])));
        page.engine.set_attribute(self.id + 1, "style", Some(PARTS[self.part]));
        page.engine.set_text(self.id + 2, TEXTS[self.text]);
    }
}

/// The last box goes from one row to another, and out of the list.
const GUEST: u32 = 5;

fn open(wrap: usize) -> Page {
    let guest = "height: 30px; background: orange";
    Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", PORT), (3, 2, "div", "", WRAPS[wrap]), (GUEST, 1, "div", "", guest), (6, GUEST, "div", "", guest)])
}

#[test]
fn random_lists_show_the_same_as_new_ones() {
    let seeds = std::env::var("VGCSS_LATE_SEEDS").map_or(SEEDS, |v| v.parse().expect("a number"));
    let mut late = 0;
    for seed in 1..=seeds {
        let mut random = Random(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let (mut wrap, mut now, mut next) = (random.below(WRAPS.len()), 0.0, 100);
        let mut page = open(wrap);
        let mut host = 1;
        let mut lines: Vec<Line> = Vec::new();
        for step in 0..60 {
            for _ in 0..=random.below(3) {
                match random.below(if lines.len() < 30 { 4 } else { 13 }) {
                    0..=3 => {
                        for _ in 0..=random.below(12) {
                            let line = Line { id: next, row: random.below(ROWS.len()), part: random.below(PARTS.len()), text: random.below(TEXTS.len()), inner: [0, 0, 2, 12][random.below(4)] };
                            next += 30;
                            let at = random.below(lines.len() + 1);
                            line.build(&mut page);
                            page.engine.insert(line.id, 3, lines.get(at).map_or(0, |l| l.id));
                            lines.insert(at, line);
                        }
                    }
                    4 => {
                        let gone = lines.remove(random.below(lines.len()));
                        if host == gone.id {
                            host = 1;
                            page.engine.insert(GUEST, host, 0);
                        }
                        page.engine.remove(gone.id);
                    }
                    5 => {
                        let line = lines.remove(random.below(lines.len()));
                        let at = random.below(lines.len() + 1);
                        page.engine.insert(line.id, 3, lines.get(at).map_or(0, |l| l.id));
                        lines.insert(at, line);
                    }
                    6 | 7 => {
                        let at = random.below(lines.len());
                        let line = &mut lines[at];
                        (line.row, line.part, line.text) = (random.below(ROWS.len()), random.below(PARTS.len()), random.below(TEXTS.len()));
                        line.dress(&mut page);
                    }
                    8 if random.below(4) == 0 => {
                        wrap = random.below(WRAPS.len());
                        page.engine.set_attribute(3, "style", Some(WRAPS[wrap]));
                    }
                    8 if random.below(4) == 0 => page.engine.repaint(),
                    9 => {
                        host = if random.below(3) == 0 { 1 } else { lines[random.below(lines.len())].id };
                        page.engine.insert(GUEST, host, 0);
                    }
                    10 => {
                        let line = &lines[random.below(lines.len())];
                        page.go(line.id + 1, random.below(400) as f32);
                        // A paint decides about round corners, and looks at the scroll position for it.
                        page.engine.repaint();
                    }
                    _ => {
                        let far = [150, 900, 9000][random.below(3)];
                        let to = page.at(2)[1] + random.below(2 * far) as f32 - far as f32;
                        page.go(2, to);
                    }
                }
            }
            // To the end of every movement.
            for _ in 0..6 {
                now += 16.0;
                page.engine.frame(now);
                page.flush();
            }
            late += lines.iter().filter(|l| !page.is_drawn(l.id)).count();
            let mut new = open(wrap);
            for line in &lines {
                line.build(&mut new);
                new.engine.insert(line.id, 3, 0);
            }
            new.engine.insert(GUEST, host, 0);
            new.engine.update();
            for id in lines.iter().map(|l| l.id + 1).chain([2]) {
                let at = page.at(id);
                new.engine.scroll_to(new.engine.node_of(id), at);
            }
            new.flush();
            assert_eq!(page.at(2), new.at(2), "seed {seed}, step {step}");
            let (old, new) = (page.picture(), new.picture());
            let missing: Vec<&String> = new.iter().filter(|l| !old.contains(l)).take(4).collect();
            let more: Vec<&String> = old.iter().filter(|l| !new.contains(l)).take(4).collect();
            assert!(old == new, "seed {seed}, step {step}, wrap {wrap}, {} rows\nmissing {missing:#?}\nmore {more:#?}", lines.len());
        }
    }
    assert!(late > 100 * seeds as usize, "only {late} rows waited");
}

#[test]
fn a_box_is_not_lost_when_a_row_gets_the_number_of_its_old_item() {
    let page = |out: &'static str| {
        let mut page = list(&[(300, 100, "div", "", out), (301, 300, "div", "", "height: 30px; background: blue")]);
        page.engine.set_attribute(3, "style", Some("position: relative"));
        page.engine.set_attribute(100, "style", Some("height: 100px; background: red"));
        page.flush();
        page
    };
    // The box in the row is near although the row is not, so only the box has an item. It goes, and the row gets its number.
    let mut old = page("position: absolute; top: 50px; width: 400px");
    assert!(old.is_drawn(301) && !old.is_drawn(100));
    old.engine.set_attribute(300, "style", Some("display: contents"));
    old.flush();
    let mut new = page("display: contents");
    for page in [&mut old, &mut new] {
        page.go(2, 9000.0);
        page.flush();
    }
    assert_eq!(old.picture(), new.picture());
}
