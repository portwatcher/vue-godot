//! The text of the page that the mouse selects.

mod common;

use common::{same_parts, Change, Page};
use vuegodot_css_core::engine::Env;
use vuegodot_css_core::input::{Modifiers, PointerInput, PointerKind, TopKind, EVENTS};
use vuegodot_css_core::keys::Key;

const APPLE: bool = cfg!(target_vendor = "apple");
const SHIFT: Modifiers = Modifiers { alt: false, ctrl: false, meta: false, shift: true };

/// A letter is 8 pixels wide and a line 20 high.
const TEXT: &str = "font-size: 16px; line-height: 20px";

fn primary() -> Modifiers {
    Modifiers { meta: APPLE, ctrl: !APPLE, ..Modifiers::default() }
}

/// What stands in an element: another element, or a text.
enum Is<'a> {
    Box(&'a str, &'a str),
    Text(&'a str),
}
use Is::{Box as El, Text};

/// Nodes are `(id, parent, what)`. The root is 1.
fn page(nodes: &[(u32, u32, Is)]) -> Page {
    let mut page = Page::new(&[(1, 0, "div", "", TEXT)]);
    page.engine.load(include_bytes!("ua.vgcss"), true).unwrap();
    for (id, parent, what) in nodes {
        match what {
            El(tag, style) => {
                page.engine.create_element(*id, tag);
                page.engine.set_attribute(*id, "style", Some(style));
            }
            Text(text) => page.engine.create_text(*id, text),
        }
        page.engine.insert(*id, *parent, 0);
    }
    page.flush();
    page
}

impl Page {
    /// Nobody prevents an event. One of the listeners can change the page.
    fn settle(&mut self) {
        while self.engine.next_event().is_some() {
            match &mut self.listener {
                Some((0, change)) => {
                    change(&mut self.engine);
                    self.listener = None;
                }
                Some((events, _)) => *events -= 1,
                None => {}
            }
            self.engine.answer(false);
        }
    }
    fn mouse(&mut self, phase: u32, [x, y]: [f32; 2], button: i32, modifiers: Modifiers) {
        let held = [1, 4, 2][button as usize];
        let input = PointerInput { id: 1, kind: PointerKind::Mouse, at: [x, y], button: if phase == 1 { -1 } else { button }, buttons: if phase == 2 { 0 } else { held }, modifiers };
        match phase {
            0 => self.engine.pointer_down(input),
            1 => self.engine.pointer_move(input),
            _ => self.engine.pointer_up(input),
        }
        self.settle();
    }
    fn down(&mut self, x: f32, y: f32) {
        self.mouse(0, [x, y], 0, Modifiers::default());
    }
    fn go(&mut self, x: f32, y: f32) {
        self.mouse(1, [x, y], 0, Modifiers::default());
    }
    fn up(&mut self, x: f32, y: f32) {
        self.mouse(2, [x, y], 0, Modifiers::default());
    }
    fn drag(&mut self, from: [f32; 2], to: [f32; 2]) {
        self.later();
        self.down(from[0], from[1]);
        self.go(to[0], to[1]);
        self.up(to[0], to[1]);
    }
    fn click(&mut self, x: f32, y: f32, modifiers: Modifiers) {
        self.mouse(0, [x, y], 0, modifiers);
        self.mouse(2, [x, y], 0, modifiers);
    }
    /// So much later that the next press is the first of a new click.
    fn later(&mut self) {
        self.engine.input.now += 5000.0;
    }
    fn picked(&self) -> [u32; 4] {
        self.engine.selection().expect("a selection")
    }
    fn copied(&mut self) -> String {
        self.engine.selected_text()
    }
    fn key(&mut self, letter: char, modifiers: Modifiers) {
        self.engine.key(Key::new(letter.to_ascii_uppercase() as u32, 0, letter as u32, false, modifiers), true);
        self.settle();
    }
    /// The marks on the screen: x, y, width and height, from the top.
    fn marks(&mut self) -> Vec<[f32; 4]> {
        self.flush();
        let mut out: Vec<[f32; 4]> = self.log.borrow().shown([400.0, 800.0]).iter().filter(|(_, what)| what.contains("a: 0.6")).map(|(rect, _)| *rect).collect();
        out.sort_by(|a, b| (a[1], a[0]).partial_cmp(&(b[1], b[0])).unwrap());
        out
    }
}

#[test]
fn a_drag_selects_letters_and_marks_the_whole_line() {
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("one two three"))]);
    page.drag([33.0, 10.0], [55.0, 10.0]);
    assert_eq!((page.picked(), page.copied()), ([3, 4, 3, 7], "two".into()));
    assert_eq!(page.marks(), [[32.0, 0.0, 24.0, 20.0]]);
    // To the left the start is where it was.
    page.drag([55.0, 10.0], [33.0, 10.0]);
    assert_eq!((page.picked(), page.copied()), ([3, 7, 3, 4], "two".into()));
    // Behind the end of the line, and then away.
    page.drag([33.0, 10.0], [300.0, 10.0]);
    assert_eq!(page.copied(), "two three");
    page.later();
    page.click(8.0, 10.0, Modifiers::default());
    assert_eq!((page.picked(), page.marks().len(), page.engine.has_selection()), ([3, 1, 3, 1], 0, false));
}

#[test]
fn a_finger_selects_nothing() {
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("one two three"))]);
    for (phase, x) in [(0, 33.0), (1, 40.0), (1, 80.0), (2, 80.0)] {
        let input = PointerInput { id: 5, kind: PointerKind::Touch, at: [x, 10.0], button: 0, buttons: u32::from(phase != 2), modifiers: Modifiers::default() };
        match phase {
            0 => page.engine.pointer_down(input),
            1 => page.engine.pointer_move(input),
            _ => page.engine.pointer_up(input),
        }
        while page.engine.next_event().is_some() {
            page.engine.answer(false);
        }
    }
    assert_eq!(page.engine.selection(), None);
}

#[test]
fn white_space_that_does_not_show_has_no_place_of_its_own() {
    // As in Chrome: behind a space that shows is right behind the first of the raw ones.
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("\n   one   two\n "))]);
    let places: Vec<u32> = (0..=8).map(|letter| {
        page.later();
        page.click(letter as f32 * 8.0 + 1.0, 10.0, Modifiers::default());
        page.picked()[1]
    }).collect();
    assert_eq!(places, [4, 5, 6, 7, 8, 11, 12, 13, 13]);
    page.drag([1.0, 10.0], [300.0, 10.0]);
    assert_eq!(page.copied(), "one two");
}

#[test]
fn letters_of_another_case_know_where_they_come_from() {
    let mut page = page(&[(2, 1, El("div", "text-transform: uppercase")), (3, 2, Text("straße"))]);
    page.drag([33.0, 10.0], [300.0, 10.0]);
    // The two S come from one letter, which is one UTF-16 unit.
    assert_eq!((page.picked(), page.copied()), ([3, 4, 3, 6], "SSE".into()));
    page.drag([1.0, 10.0], [41.0, 10.0]);
    assert_eq!(page.picked(), [3, 0, 3, 5]);
}

#[test]
fn lines_and_blocks_are_one_text() {
    let mut page = page(&[
        (2, 1, El("p", "margin: 0; width: 60px")), (3, 2, Text("one two three")),
        (4, 1, El("div", "")), (5, 4, Text("four ")), (6, 4, El("b", "")), (7, 6, Text("five")), (8, 4, El("br", "")), (9, 4, Text("six")),
    ]);
    page.drag([9.0, 10.0], [17.0, 70.0]);
    assert_eq!(page.picked(), [3, 1, 9, 2]);
    assert_eq!(page.copied(), "ne two three\n\nfour five\nsi");
    // Behind the end of a line a space is marked, but not where the selection ends. (Here a space at the end of a line has a width too.)
    assert_eq!(page.marks(), [
        [8.0, 0.0, 64.0, 20.0], [0.0, 20.0, 48.0, 20.0], [0.0, 40.0, 40.0, 20.0], [40.0, 40.0, 40.0, 20.0], [0.0, 60.0, 16.0, 20.0],
    ]);
}

#[test]
fn a_double_click_takes_a_word_and_a_third_the_paragraph() {
    let mut page = page(&[
        (2, 1, El("div", "")), (3, 2, Text("one t")), (4, 2, El("b", "")), (5, 4, Text("w")), (6, 2, Text("o three")),
        (7, 1, El("div", "")), (8, 7, Text("next line")),
    ]);
    page.click(42.0, 10.0, Modifiers::default());
    page.click(42.0, 10.0, Modifiers::default());
    assert_eq!((page.picked(), page.copied()), ([3, 4, 6, 1], "two".into()));
    page.click(42.0, 10.0, Modifiers::default());
    assert_eq!((page.picked(), page.copied()), ([3, 0, 8, 0], "one two three\n".into()));
    // With the button down the selection grows by words, and the first word stays.
    page.later();
    page.click(42.0, 10.0, Modifiers::default());
    page.down(42.0, 10.0);
    page.go(66.0, 10.0);
    assert_eq!(page.copied(), "two three");
    page.go(10.0, 10.0);
    assert_eq!((page.copied(), page.picked()), ("one two".into(), [6, 1, 3, 0]));
    page.go(10.0, 30.0);
    assert_eq!(page.copied(), "two three\nnext");
    page.up(10.0, 30.0);
}

#[test]
fn a_break_ends_a_paragraph() {
    let mut page = page(&[(2, 1, El("div", "white-space: pre")), (3, 2, Text("one two\nthree four\nfive")), (4, 1, El("div", "")), (5, 4, Text("a b")), (6, 4, El("br", "")), (7, 4, Text("c d"))]);
    let mut triple = |x: f32, y: f32| {
        page.later();
        (0..3).for_each(|_| page.click(x, y, Modifiers::default()));
        page.copied()
    };
    assert_eq!(triple(10.0, 30.0), "three four\n");
    assert_eq!(triple(10.0, 10.0), "one two\n");
    assert_eq!(triple(2.0, 70.0), "a b\n");
    assert_eq!(triple(2.0, 90.0), "c d");
}

/// A page with `body` in a paragraph, and one more paragraph behind it. A press at `x` in its first line, `count` times.
fn press_in(body: &[(u32, u32, Is)], x: f32, count: u32) -> ([u32; 4], String) {
    let mut page = page(&[(2, 1, El("p", "margin: 0"))]);
    for (id, parent, what) in body {
        match what {
            El(tag, style) => {
                page.engine.create_element(*id, tag);
                page.engine.set_attribute(*id, "style", Some(style));
            }
            Text(text) => page.engine.create_text(*id, text),
        }
        page.engine.insert(*id, *parent, 0);
    }
    page.engine.create_element(30, "p");
    page.engine.insert(30, 1, 0);
    page.engine.create_text(31, "next");
    page.engine.insert(31, 30, 0);
    page.flush();
    (0..count).for_each(|_| page.click(x, 10.0, Modifiers::default()));
    (page.picked(), page.copied())
}

#[test]
fn a_paragraph_goes_on_around_an_inline_block() {
    // All of it as in Chrome. The box has 20 pixels at each side of its five letters.
    for style in ["display: inline-block; padding: 0 20px", "display: inline-flex; padding: 0 20px"] {
        let middle = [(3, 2, Text("with ")), (4, 2, El("span", style)), (5, 4, Text("a box")), (6, 2, Text(" too"))];
        assert_eq!(press_in(&middle, 45.0, 2), ([5, 0, 5, 1], "a".into()));
        assert_eq!(press_in(&middle, 115.0, 2), ([5, 2, 5, 5], "box".into()), "behind the text of the box");
        for x in [2.0, 45.0, 115.0, 135.0] {
            assert_eq!(press_in(&middle, x, 3), ([3, 0, 31, 0], "with a box too\n\n".into()), "at {x}");
        }
        let last = [(3, 2, Text("with ")), (4, 2, El("span", style)), (5, 4, Text("a box"))];
        assert_eq!(press_in(&last, 115.0, 2), ([5, 5, 31, 0], "\n".into()));
        for x in [2.0, 45.0, 115.0] {
            assert_eq!(press_in(&last, x, 3), ([3, 0, 31, 0], "with a box\n\n".into()), "at {x}");
        }
        let first = [(4, 2, El("span", style)), (5, 4, Text("a box")), (6, 2, Text(" too"))];
        for x in [2.0, 75.0, 95.0] {
            assert_eq!(press_in(&first, x, 3), ([5, 0, 31, 0], "a box too\n\n".into()), "at {x}");
        }
    }
    // In front of a picture it is the picture, in front of a field the space.
    let picture = [(3, 2, Text("with ")), (4, 2, El("img", "width: 30px; height: 20px")), (6, 2, Text(" too"))];
    assert_eq!(press_in(&picture, 39.0, 2), ([2, 1, 2, 2], "".into()));
    let field = [(3, 2, Text("with ")), (4, 2, El("input", "width: 30px; height: 20px")), (6, 2, Text(" too"))];
    assert_eq!(press_in(&field, 39.0, 2), ([3, 4, 3, 5], " ".into()));
    // Up to the line break and not further, whatever follows it.
    let breaks = [(3, 2, Text("one")), (4, 2, El("br", "")), (5, 2, El("br", "")), (6, 2, Text("two"))];
    assert_eq!(press_in(&breaks, 2.0, 3), ([3, 0, 2, 2], "one\n".into()));
    let picture = [(3, 2, Text("one")), (4, 2, El("br", "")), (5, 2, El("img", "width: 30px")), (6, 2, Text(" two"))];
    assert_eq!(press_in(&picture, 2.0, 3), ([3, 0, 2, 2], "one\n".into()));
    let text = [(3, 2, El("b", "")), (4, 3, Text("one")), (5, 3, El("br", "")), (6, 2, Text("two"))];
    assert_eq!(press_in(&text, 2.0, 3), ([4, 0, 6, 0], "one\n".into()));
    let last = [(3, 2, Text("one")), (4, 2, El("br", ""))];
    assert_eq!(press_in(&last, 2.0, 3), ([3, 0, 31, 0], "one\n\n".into()));
    // Blocks in the box are paragraphs of their own.
    let blocks = [(3, 2, Text("with ")), (4, 2, El("span", "display: inline-block")), (5, 4, El("div", "")), (6, 5, Text("a box")), (7, 4, El("div", "")), (8, 7, Text("b"))];
    assert_eq!(press_in(&blocks, 45.0, 3), ([6, 0, 8, 0], "a box\n".into()));
}

#[test]
fn marks_in_a_word_belong_to_it() {
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("don't 3.14 a_b x.y"))]);
    let mut word = |letter: u32| {
        page.later();
        (0..2).for_each(|_| page.click(letter as f32 * 8.0 + 2.0, 10.0, Modifiers::default()));
        page.copied()
    };
    assert_eq!([1, 3, 4].map(&mut word), ["don't"; 3]);
    assert_eq!([6, 7, 9].map(&mut word), ["3.14"; 3]);
    assert_eq!([11, 12, 13].map(&mut word), ["a_b"; 3]);
    assert_eq!([15, 16, 17].map(&mut word), ["x", ".", "y"]);
    // Behind the last word of the page, where no line break follows.
    assert_eq!(word(30), "y");
}

#[test]
fn the_middle_button_only_sets_the_place() {
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("one two three"))]);
    let at = |x: f32| [x, 10.0];
    page.drag(at(1.0), at(60.0));
    for start in [81.0, 41.0] {
        page.later();
        page.mouse(0, at(start), 1, Modifiers::default());
        page.mouse(1, at(17.0), 1, Modifiers::default());
        page.mouse(2, at(17.0), 1, Modifiers::default());
        let place = (start / 8.0) as u32;
        assert_eq!((page.picked(), page.copied()), ([3, place, 3, place], String::new()));
        page.drag(at(1.0), at(60.0));
    }
}

#[test]
fn a_block_without_a_text_to_copy_adds_one_line_break_at_the_start() {
    let hidden = |id: u32| [(id, 1, El("p", "margin: 0; user-select: none")), (id + 1, id, Text("x"))];
    let mut nodes = vec![(2, 1, El("div", "")), (3, 2, Text("a"))];
    nodes.extend(hidden(4));
    nodes.extend(hidden(6));
    nodes.extend([(8, 1, El("p", "margin: 0")), (9, 8, Text("b"))]);
    let mut page = page(&nodes);
    page.engine.set_page_selection([3, 0, 9, 1]);
    assert_eq!(page.copied(), "a\n\n\nb");
    page.engine.set_page_selection([3, 1, 9, 1]);
    assert_eq!(page.copied(), "\nb");
}

#[test]
fn an_empty_line_is_the_start_of_the_next_one() {
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("one two")), (4, 2, El("br", "")), (5, 2, El("br", "")), (6, 2, Text("three")), (7, 2, El("br", "")), (8, 2, Text("four"))]);
    page.drag([41.0, 30.0], [17.0, 50.0]);
    assert_eq!((page.picked(), page.copied()), ([6, 0, 6, 2], "th".into()));
    page.drag([41.0, 30.0], [33.0, 10.0]);
    assert_eq!((page.picked(), page.copied()), ([6, 0, 3, 4], "two\n\n".into()));
    // Between lines without a gap nothing changes.
    page.drag([33.0, 60.0], [33.0, 59.9]);
    assert_eq!(page.picked(), [8, 4, 6, 4]);
}

#[test]
fn shift_and_a_click_move_an_end() {
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("one two three four"))]);
    page.click(33.0, 10.0, Modifiers::default());
    page.later();
    page.click(65.0, 10.0, SHIFT);
    assert_eq!(page.picked(), [3, 4, 3, 8]);
    page.later();
    page.click(105.0, 10.0, SHIFT);
    assert_eq!(page.picked(), [3, 4, 3, 13]);
    page.later();
    // Closer to the start: macOS moves that end.
    page.click(41.0, 10.0, SHIFT);
    assert_eq!(page.picked(), if APPLE { [3, 13, 3, 5] } else { [3, 4, 3, 5] });
}

#[test]
fn some_things_start_no_selection() {
    let mut page = page(&[
        (2, 1, El("div", "")), (3, 2, Text("one two")),
        (4, 1, El("a", "display: block")), (5, 4, Text("a link")),
        (6, 1, El("div", "user-select: none")), (7, 6, Text("no text")), (8, 6, El("div", "user-select: text")), (9, 8, Text("but this")),
        (10, 1, El("img", "display: block; width: 100px; height: 20px")),
        (11, 1, El("div", "")), (12, 11, Text("movable")),
        (13, 1, El("canvas", "display: block; width: 100px; height: 20px")),
    ]);
    page.engine.set_attribute(4, "href", Some("#"));
    page.engine.set_attribute(11, "draggable", Some("true"));
    page.flush();
    for y in [30.0, 50.0, 90.0, 110.0, 130.0] {
        page.drag([4.0, y], [30.0, y]);
        assert_eq!(page.engine.selection(), None, "{y}");
    }
    page.drag([4.0, 70.0], [300.0, 70.0]);
    assert_eq!(page.copied(), "ut this");
    // They keep what is selected, and a drag from elsewhere goes over them.
    page.later();
    page.click(10.0, 30.0, Modifiers::default());
    assert_eq!(page.copied(), "ut this");
    page.drag([33.0, 10.0], [17.0, 70.0]);
    assert_eq!(page.copied(), "two\na link\nbu");
    assert_eq!(page.marks().iter().map(|m| m[1]).collect::<Vec<_>>(), [0.0, 20.0, 60.0]);
}

#[test]
fn a_press_on_the_selection_waits_for_the_release() {
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("one two three"))]);
    page.drag([33.0, 10.0], [55.0, 10.0]);
    page.later();
    page.down(45.0, 10.0);
    assert_eq!(page.copied(), "two");
    page.up(45.0, 10.0);
    assert_eq!(page.engine.selection(), None);
    // With a drag it selects anew.
    page.drag([33.0, 10.0], [55.0, 10.0]);
    page.drag([41.0, 10.0], [97.0, 10.0]);
    assert_eq!(page.copied(), "wo thre");
}

#[test]
fn the_right_button_keeps_what_is_selected() {
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("one two three"))]);
    page.drag([33.0, 10.0], [55.0, 10.0]);
    let mut right = |x: f32, y: f32| {
        page.later();
        page.mouse(0, [x, y], 2, Modifiers::default());
        page.mouse(2, [x, y], 2, Modifiers::default());
        page.copied()
    };
    assert_eq!(right(45.0, 10.0), "two");
    assert_eq!(right(10.0, 10.0), if APPLE { "one" } else { "" });
    assert_eq!(right(10.0, 300.0), "");
}

#[test]
fn the_right_button_on_a_link() {
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("see ")), (4, 2, El("a", "")), (5, 4, Text("the whole link")), (6, 2, Text(" here"))]);
    page.engine.set_attribute(4, "href", Some("#"));
    page.mouse(0, [70.0, 10.0], 2, Modifiers::default());
    page.mouse(2, [70.0, 10.0], 2, Modifiers::default());
    assert_eq!(page.copied(), if APPLE { "the whole link" } else { "" });
}

#[test]
fn an_ellipsis_hides_text_that_a_copy_has() {
    let mut page = page(&[(2, 1, El("div", "width: 64px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis")), (3, 2, Text("one two three four"))]);
    page.drag([33.0, 10.0], [300.0, 10.0]);
    assert_eq!((page.picked(), page.copied()), ([3, 4, 3, 18], "two three four".into()));
    // The mark covers the letters that show, and not the ellipsis.
    let marks = page.marks();
    assert_eq!((marks.len(), marks[0][0]), (1, 32.0));
    assert!(marks[0][0] + marks[0][2] <= 64.0);
    page.drag([33.0, 10.0], [62.0, 10.0]);
    assert_eq!(page.copied(), "two ");
}

#[test]
fn the_text_around_a_table_a_list_and_a_picture() {
    let mut page = page(&[
        (2, 1, El("table", "display: table")), (3, 2, El("tr", "display: table-row")),
        (4, 3, El("td", "display: table-cell")), (5, 4, Text("a")), (6, 3, El("td", "display: table-cell")), (7, 6, Text("b")),
        (8, 2, El("tr", "display: table-row")), (9, 8, El("td", "display: table-cell")), (10, 9, Text("c")),
        (11, 1, El("p", "margin: 0")), (12, 11, Text("d")), (13, 1, El("p", "margin: 0")), (14, 13, El("img", "")), (15, 1, El("p", "margin: 0")), (16, 15, Text("e")),
    ]);
    page.key('a', primary());
    assert_eq!(page.copied(), "a\tb\nc\nd\n\n\n\ne");
}

#[test]
fn a_closed_details_has_only_its_summary_to_select() {
    let mut page = page(&[
        (2, 1, El("p", "")), (3, 2, Text("before")), (4, 1, El("details", "")), (5, 4, Text("loose")), (6, 4, El("summary", "")), (7, 6, Text("head")),
        (8, 4, El("p", "")), (9, 8, Text("block")), (10, 4, El("summary", "")), (11, 10, Text("second")), (12, 4, Text("tail")), (13, 1, El("p", "")), (14, 13, Text("after")),
    ]);
    // As in Chrome.
    page.key('a', primary());
    assert_eq!(page.copied(), "before\n\nhead\nafter");
    page.engine.set_attribute(4, "open", Some(""));
    page.flush();
    page.key('a', primary());
    assert_eq!(page.copied(), "before\n\nloose\nhead\nblock\n\nsecond\ntail\nafter");
    // It closes around an end of a selection.
    for (from, to, open, closed) in [([5, 2], [12, 2], "ose\nhead\nblock\n\nsecond\nta", "head\n"), ([5, 2], [14, 2], "ose\nhead\nblock\n\nsecond\ntail\naf", "head\naf"), ([7, 2], [12, 2], "ad\nblock\n\nsecond\nta", "ad\n")] {
        page.engine.set_attribute(4, "open", Some(""));
        page.flush();
        page.engine.set_page_selection([from[0], from[1], to[0], to[1]]);
        assert_eq!(page.copied(), open);
        page.engine.set_attribute(4, "open", None);
        page.flush();
        assert_eq!(page.copied(), closed);
    }
}

#[test]
fn keys_select_and_copy_the_page_or_the_dialog() {
    let mut page = page(&[
        (2, 1, El("div", "")), (3, 2, Text("one two")), (4, 1, El("div", "display: none")), (5, 4, Text("away")),
        (6, 1, El("input", "height: 20px; width: 80px")), (7, 1, El("div", "user-select: none")), (8, 7, Text("no")), (9, 1, El("div", "")), (10, 9, Text("three")),
    ]);
    page.key('c', primary());
    assert_eq!(page.log.borrow().clipboard, "");
    page.key('a', primary());
    page.key('c', primary());
    assert_eq!((page.log.borrow().clipboard.clone(), page.picked()), ("one two\n\nthree".into(), [3, 0, 10, 5]));
    // In a control the keys are for its own text, and the page forgets its selection.
    page.engine.set_text_state(page.engine.node_of(6), Some("typed"), None);
    page.engine.focus(page.engine.node_of(6), false, true);
    assert_eq!(page.engine.selection(), None);
    page.key('a', primary());
    page.key('c', primary());
    assert_eq!((page.log.borrow().clipboard.clone(), page.engine.selection()), ("typed".into(), None));
    page.engine.blur();
    page.engine.show_top_layer(9, TopKind::Modal);
    page.flush();
    page.key('a', primary());
    assert_eq!(page.copied(), "three");
}

#[test]
fn selectstart_goes_to_what_is_below_the_mouse() {
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("one")), (4, 1, El("div", "height: 20px")), (5, 1, El("p", "")), (6, 5, El("b", "")), (7, 6, Text("bold"))]);
    page.engine.listen(1, "selectstart", true);
    let mut target = |x: f32, y: f32| {
        page.later();
        let input = |buttons| PointerInput { id: 1, kind: PointerKind::Mouse, at: [x, y], button: 0, buttons, modifiers: Modifiers::default() };
        page.engine.pointer_down(input(1));
        let found = page.engine.next_event();
        page.engine.answer(false);
        page.engine.pointer_up(input(0));
        found.and_then(|json| json.split("\"target\":").nth(1)?.trim_end_matches('}').parse::<u32>().ok())
    };
    // The text, the box beside it, an empty one, a text further inside, and nothing.
    assert_eq!([target(5.0, 10.0), target(200.0, 10.0), target(5.0, 30.0), target(5.0, 65.0), target(5.0, 300.0)], [Some(3), Some(2), Some(4), Some(7), Some(1)]);
}

#[test]
fn a_listener_can_prevent_it() {
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("one two three"))]);
    page.drag([33.0, 10.0], [55.0, 10.0]);
    page.engine.frame(1e6);
    for kind in ["selectstart", "copy", "selectionchange"] {
        page.engine.listen(2, kind, true);
        page.engine.listen(1, kind, true);
    }
    let events = |page: &mut Page, prevented: bool| {
        let mut out = Vec::new();
        while let Some(json) = page.engine.next_event() {
            out.push(json);
            page.engine.answer(prevented);
        }
        out
    };
    events(&mut page, false);
    let press = |page: &mut Page, phase: u32, x: f32| {
        let input = PointerInput { id: 1, kind: PointerKind::Mouse, at: [x, 10.0], button: 0, buttons: u32::from(phase != 2), modifiers: Modifiers::default() };
        match phase {
            0 => page.engine.pointer_down(input),
            1 => page.engine.pointer_move(input),
            _ => page.engine.pointer_up(input),
        }
    };
    page.engine.key(Key::new('C' as u32, 0, 'c' as u32, false, primary()), true);
    assert_eq!(events(&mut page, true), ["{\"type\":\"copy\",\"target\":2}"]);
    assert_eq!(page.log.borrow().clipboard, "");
    page.later();
    press(&mut page, 0, 10.0);
    assert_eq!(events(&mut page, true), ["{\"type\":\"selectstart\",\"target\":3}"]);
    press(&mut page, 1, 90.0);
    press(&mut page, 2, 90.0);
    assert_eq!((events(&mut page, false).len(), page.copied()), (0, "two".into()));
    // A drag that begins in the selection asks when the mouse moves, and once. Prevented, the selection stays, also after the release.
    let drag = |page: &mut Page, prevented: bool| {
        page.later();
        press(page, 0, 45.0);
        press(page, 1, 46.0);
        assert_eq!(events(page, false).len(), 0);
        press(page, 1, 70.0);
        press(page, 1, 75.0);
        assert_eq!(events(page, prevented), ["{\"type\":\"selectstart\",\"target\":3}"]);
        let first = page.copied();
        press(page, 1, 90.0);
        press(page, 2, 90.0);
        assert_eq!(events(page, prevented).len(), 0);
        [first, page.copied()]
    };
    assert_eq!(drag(&mut page, true), ["two", "two"]);
    // Otherwise the new selection has the place where the mouse is by now.
    let [first, last] = drag(&mut page, false);
    assert_eq!([first.is_empty(), last.starts_with(&first), last.len() > first.len(), last == "two"], [false, true, true, false]);
    // Many changes are one event in the next frame.
    page.later();
    press(&mut page, 0, 10.0);
    assert_eq!(events(&mut page, false).len(), 1);
    press(&mut page, 1, 50.0);
    press(&mut page, 1, 90.0);
    page.engine.frame(2e6);
    let list = events(&mut page, false);
    assert!(list.len() == 1 && list[0].starts_with("{\"type\":\"selectionchange\",\"target\":1"), "{list:?}");
    page.engine.frame(2e6 + 16.0);
    assert_eq!(events(&mut page, false).len(), 0);
}

#[test]
fn places_follow_the_document() {
    let nodes = [(2, 1, El("div", "")), (3, 2, Text("one")), (4, 1, El("div", "")), (5, 4, Text("two")), (6, 1, El("div", "")), (7, 6, Text("three"))];
    let mut page = page(&nodes);
    page.engine.set_page_selection([3, 1, 7, 2]);
    assert_eq!(page.copied(), "ne\ntwo\nth");
    // What is between the ends can go, and other things can come.
    page.engine.remove(4);
    assert_eq!((page.copied(), page.marks().len()), ("ne\nth".into(), 2));
    page.engine.create_element(8, "div");
    page.engine.create_text(9, "new");
    page.engine.insert(9, 8, 0);
    page.engine.insert(8, 1, 6);
    assert_eq!((page.copied(), page.marks().len()), ("ne\nnew\nth".into(), 3));
    // Another text begins at its start, and an end that goes away stays where its node was.
    page.engine.set_text(7, "other");
    assert_eq!((page.picked(), page.copied()), ([3, 1, 7, 0], "ne\nnew\n".into()));
    page.engine.remove(6);
    assert_eq!(page.picked(), [3, 1, 1, 2]);
    page.engine.insert(2, 1, 0);
    assert!(page.engine.selection().is_some());
    page.engine.remove(1);
    page.flush();
    assert_eq!(page.engine.selection(), None);
}

#[test]
fn a_selection_that_a_script_made() {
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("a😀b")), (4, 1, El("div", "")), (5, 4, Text("two"))]);
    page.engine.set_page_selection([3, 3, 5, 2]);
    assert_eq!((page.picked(), page.copied()), ([3, 3, 5, 2], "b\ntw".into()));
    // Too far is the end, and what is not in the document takes the selection away.
    page.engine.set_page_selection([3, 0, 5, 99]);
    assert_eq!(page.picked(), [3, 0, 5, 3]);
    page.engine.create_text(9, "nowhere");
    page.engine.set_page_selection([9, 0, 5, 1]);
    assert_eq!(page.engine.selection(), None);
    assert_eq!(page.engine.text_rects([3, 1, 5, 1]), [[8.0, 2.0, 16.0, 16.0], [0.0, 22.0, 8.0, 16.0]]);
}

#[test]
fn marks_move_with_their_letters() {
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("one two"))]);
    page.engine.set_page_selection([3, 4, 3, 7]);
    assert_eq!(page.marks(), [[32.0, 0.0, 24.0, 20.0]]);
    page.engine.create_element(4, "b");
    page.engine.create_text(5, "new ");
    page.engine.insert(5, 4, 0);
    page.engine.insert(4, 2, 3);
    assert_eq!(page.marks(), [[64.0, 0.0, 24.0, 20.0]]);
    page.engine.set_attribute(2, "style", Some("user-select: none"));
    assert_eq!((page.marks().len(), page.copied()), (0, String::new()));
}

#[test]
fn places_in_elements_and_the_line_breaks_between_them() {
    let mut page = page(&[
        (2, 1, El("div", "")), (3, 2, Text("one")), (4, 1, El("div", "")), (5, 4, Text("two")), (6, 1, El("p", "")), (7, 6, Text("three")),
        (8, 1, El("p", "")), (9, 8, Text("four ")), (10, 8, El("b", "")), (11, 10, Text("bold")), (12, 8, Text(" x")), (13, 1, El("div", "")),
    ]);
    // All of it is what Chrome gives for the same page.
    for (ends, text) in [
        ([1, 0, 1, 1], "one\n"), ([1, 0, 1, 2], "one\ntwo\n"), ([1, 2, 1, 3], "three\n\n"), ([1, 0, 1, 5], "one\ntwo\nthree\n\nfour bold x"),
        ([3, 0, 2, 1], "one"), ([3, 0, 4, 0], "one\n"), ([3, 0, 5, 0], "one\n"), ([7, 1, 6, 1], "hree"), ([7, 1, 1, 3], "hree\n\n"),
        ([8, 0, 8, 1], "four "), ([8, 1, 8, 2], "bold"), ([9, 0, 10, 1], "four bold"), ([7, 5, 9, 0], "\n"), ([7, 5, 9, 1], "\nf"),
    ] {
        page.engine.set_page_selection(ends);
        assert_eq!((page.picked(), page.copied()), (ends, text.into()));
        page.engine.set_page_selection([ends[2], ends[3], ends[0], ends[1]]);
        assert_eq!(page.copied(), text, "backwards");
    }
}

#[test]
fn the_mouse_at_the_edge_scrolls_and_selects() {
    let mut nodes = vec![(2, 1, El("div", "height: 100px; overflow-y: auto"))];
    let texts: Vec<String> = (0..50).map(|i| format!("row {i}")).collect();
    for (i, text) in texts.iter().enumerate() {
        nodes.push((10 + i as u32 * 2, 2, El("div", "")));
        nodes.push((11 + i as u32 * 2, 10 + i as u32 * 2, Text(text)));
    }
    let mut page = page(&nodes);
    let scroll = |page: &Page| page.engine.scroll_of(page.engine.node_of(2))[1];
    let mut now = 1e6;
    let mut frames = |page: &mut Page, count: usize| for _ in 0..count {
        now += 1000.0 / 60.0;
        page.engine.input.now = now;
        page.engine.frame(now);
        page.flush();
    };
    frames(&mut page, 1);
    page.down(1.0, 90.0);
    // Not before the mouse moved.
    frames(&mut page, 5);
    assert_eq!(scroll(&page), 0.0);
    // Right of the texts: below the last line, only macOS goes to its end from any column.
    page.go(100.0, 109.0);
    frames(&mut page, 1);
    // 9 pixels outside of the box are 29 from where it begins.
    let first = scroll(&page);
    frames(&mut page, 10);
    assert!((scroll(&page) - first - 300.0).abs() < 1.0, "{}", scroll(&page) - first);
    let [_, _, end, _] = page.picked();
    assert!(end > 11 + 2 * 15, "{end}");
    frames(&mut page, 100);
    assert_eq!(scroll(&page), 900.0);
    assert!(page.copied().ends_with("row 49"));
    // Back inside it stands still.
    page.go(100.0, 50.0);
    frames(&mut page, 5);
    assert_eq!(scroll(&page), 900.0);
    page.up(100.0, 50.0);
}

#[test]
fn rows_that_are_not_drawn_yet_are_marked_when_they_are() {
    let mut nodes = vec![(2, 1, El("div", "height: 100px; overflow-y: auto"))];
    let texts: Vec<String> = (0..300).map(|i| format!("row {i}")).collect();
    for (i, text) in texts.iter().enumerate() {
        nodes.push((10 + i as u32 * 2, 2, El("div", "")));
        nodes.push((11 + i as u32 * 2, 10 + i as u32 * 2, Text(text)));
    }
    let mut page = page(&nodes);
    page.engine.set_page_selection([11, 0, 11 + 2 * 299, 3]);
    let before = page.marks().len();
    assert!(before >= 5);
    let scroller = page.engine.node_of(2);
    page.engine.scroll_to(scroller, [0.0, 1e6]);
    let marks = page.marks();
    assert_eq!(marks.iter().filter(|m| m[1] >= 0.0 && m[1] < 100.0).count(), 5);
    assert!(page.copied().ends_with("row 298\nrow"));
    // The marks also go while nobody sees the row.
    page.engine.scroll_to(scroller, [0.0, 0.0]);
    page.flush();
    page.engine.set_page_selection([0; 4]);
    page.flush();
    page.engine.scroll_to(scroller, [0.0, 1e6]);
    assert_eq!(page.marks().len(), 0);
}

#[test]
fn moved_and_scaled_boxes_and_other_windows() {
    let mut page = page(&[(2, 1, El("div", "width: 200px; transform: translate(100px, 50px) scale(2)")), (3, 2, Text("one two three"))]);
    page.drag([65.0, 60.0], [109.0, 60.0]);
    assert_eq!((page.copied(), page.marks()), ("two".into(), vec![[64.0, 40.0, 48.0, 40.0]]));
    page.engine.set_env(Env { width: 300.0, height: 800.0, dark: false, reduced_motion: false, hover: true });
    page.flush();
    assert_eq!(page.copied(), "two");
}

#[test]
fn the_mouse_over_text_shows_it() {
    let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("one two")), (4, 1, El("div", "user-select: none")), (5, 4, Text("no")), (6, 1, El("div", "cursor: help")), (7, 6, Text("what"))]);
    let mut at = |x: f32, y: f32| {
        page.engine.pointer_move(PointerInput { id: 1, kind: PointerKind::Mouse, at: [x, y], button: -1, buttons: 0, modifiers: Modifiers::default() });
        page.engine.cursor()
    };
    assert_eq!([at(10.0, 10.0), at(200.0, 10.0), at(10.0, 30.0), at(10.0, 50.0)], [1, 0, 0, 16]);
}

#[test]
fn a_listener_changes_the_page_in_a_press() {
    let changes: [(&str, Change); 8] = [
        ("the root is hidden", |e| e.set_attribute(1, "style", Some("display: none"))),
        ("the root is no root", |e| e.set_root(0)),
        ("the root goes", |e| e.remove(1)),
        ("the block goes", |e| e.remove(2)),
        ("the block is hidden", |e| e.set_attribute(2, "style", Some("display: none"))),
        ("the text goes", |e| e.remove(3)),
        ("the text is empty", |e| e.set_text(3, "")),
        ("nothing", |_| {}),
    ];
    let ([x, y], end, shift, none) = ([33.0, 10.0], [90.0, 30.0], SHIFT, Modifiers::default());
    type Way<'a> = (&'a str, &'a dyn Fn(&mut Page));
    let ways: [Way; 7] = [
        ("drag", &|page| {
            page.down(x, y);
            page.go(end[0], end[1]);
            page.go(200.0, 900.0);
            page.engine.frame(page.engine.input.now + 16.0);
            page.up(end[0], end[1]);
        }),
        ("three clicks", &|page| (0..3).for_each(|_| page.click(x, y, none))),
        ("a click and one with Shift", &|page| [none, shift].iter().for_each(|m| page.click(x, y, *m))),
        ("the right button", &|page| [0, 2].iter().for_each(|phase| page.mouse(*phase, [x, y], 2, none))),
        ("the middle button", &|page| [0, 2].iter().for_each(|phase| page.mouse(*phase, [x, y], 1, none))),
        ("select all and copy", &|page| "ac".chars().for_each(|letter| page.key(letter, primary()))),
        ("a drag of what is selected", &|page| {
            page.key('a', primary());
            page.drag([x, y], end);
        }),
    ];
    /// Says which case it was that panics.
    struct Case(String);
    impl Drop for Case {
        fn drop(&mut self) {
            if std::thread::panicking() {
                eprintln!("{}", self.0);
            }
        }
    }
    for (change, act) in changes {
        for (way, go) in &ways {
            for event in 0..14 {
                let _case = Case(format!("{way}: {change} at event {event}"));
                let mut page = page(&[(2, 1, El("div", "")), (3, 2, Text("one two three")), (4, 1, El("div", "")), (5, 4, Text("four five six"))]);
                for kind in EVENTS.iter().filter(|kind| !kind.is_empty()) {
                    page.engine.listen(1, kind, true);
                }
                page.listener = Some((event, act));
                page.later();
                go(&mut page);
                page.copied();
                page.engine.set_page_selection([3, 0, 5, 3]);
                page.engine.text_rects([3, 0, 5, 3]);
                page.flush();
                page.engine.frame(1e6);
                page.settle();
                page.click(x, y, none);
            }
        }
    }
}

#[test]
fn a_text_as_the_root_has_no_place() {
    let mut page = page(&[(2, 1, El("div", ""))]);
    page.engine.create_text(3, "one");
    page.engine.set_root(3);
    page.flush();
    page.drag([4.0, 10.0], [20.0, 10.0]);
    assert_eq!(page.engine.selection(), None);
}

/// A box that moves by whole pixels keeps its drawings, and the ends of a mark are on whole pixels of the document. In a letter
/// of 10,000,000 px the next number that a 32-bit float can hold is a whole pixel away, so an end can round to another pixel at the
/// new place: the next paint of the box makes the mark 1 px longer or shorter. The random test found it.
#[test]
fn a_mark_that_is_very_long_can_round_to_another_pixel() {
    // The height is fixed: a box with another size is drawn again.
    let mut page = page(&[(2, 1, El("div", "height: 0.5px")), (3, 1, El("p", "margin: 0; height: 20px; font-size: 1e7px; line-height: 1")), (4, 3, Text("a"))]);
    page.engine.set_page_selection([4, 0, 4, 1]);
    page.flush();
    let mut others = 0;
    for height in 1..9 {
        page.engine.set_attribute(2, "style", Some(&format!("height: {height}.5px")));
        page.flush();
        let moved = page.parts([3000.0, 800.0]);
        assert!(moved.iter().any(|(_, what)| what.contains("a: 0.6 }")), "no mark in {moved:?}");
        page.engine.refresh_selection();
        page.engine.repaint();
        page.flush();
        let again = page.parts([3000.0, 800.0]);
        assert!(same_parts(&moved, &again), "{height}: {moved:?}, and in a new paint {again:?}");
        others += u32::from(moved != again);
    }
    assert!(others > 0, "every mark had the same length in a new paint: `same_parts` has no reason any more");
}
