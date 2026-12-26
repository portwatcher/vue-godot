//! Where a box with an absolute position stands without `top` and `left`. All places are those of Chrome.

mod common;

use common::Page;

const BLOCK: &str = "display: block";
const INLINE: &str = "display: inline";

/// A box with 200 pixels and this content: `B` is a box of 60 by 40 in the line, `P` a block of 10, `<` and `>` begin and end an
/// inline element with a padding of 5, `U` is another absolute box, and `@` is the one with `kind`. A letter is 10 wide and a
/// line 20 tall.
fn page(content: &str, around: &str, kind: &str) -> Page {
    let mut page = Page::new(&[(1, 0, "div", "", "display: block"), (2, 1, "div", "", &format!("display: block; position: relative; width: 200px; box-sizing: border-box; font-size: 20px; line-height: 20px; {around}"))]);
    let (mut parent, mut text, mut id) = (2, String::new(), 10);
    for c in content.chars().chain(['\0']) {
        let own = match c {
            'B' => "display: inline-block; width: 60px; height: 40px; vertical-align: top",
            'P' => "display: block; height: 10px",
            'U' => "display: block; position: absolute; width: 7px; height: 7px",
            '<' => "display: inline; padding: 0 5px",
            '@' => &format!("position: absolute; width: 30px; height: 12px; {kind}"),
            '>' | '\0' => "",
            c => {
                text.push(c);
                continue;
            }
        };
        if !text.is_empty() {
            id += 1;
            page.engine.create_text(id, &std::mem::take(&mut text));
            page.engine.insert(id, parent, 0);
        }
        if !own.is_empty() {
            id += 1;
            let id = if c == '@' { 3 } else { id };
            page.engine.create_element(id, "div");
            page.engine.set_attribute(id, "style", Some(own));
            page.engine.insert(id, parent, 0);
        }
        parent = match c {
            '<' => id,
            '>' => 2,
            _ => parent,
        };
    }
    page
}

fn place(page: &mut Page) -> [f32; 2] {
    let (around, own) = (page.rect(2), page.rect(3));
    assert_eq!([own[2], own[3]], [30.0, 12.0]);
    [own[0] - around[0], own[1] - around[1]]
}

#[test]
fn an_absolute_box_stands_below_or_after_the_content_before_it() {
    // The top of a block, and the place of what is inline. Its left in the middle and at the end of a line.
    let cases = [
        ("@", 0.0, [0.0, 0.0], [100.0, 200.0]),
        ("  @", 0.0, [0.0, 0.0], [100.0, 200.0]),
        ("B@", 40.0, [60.0, 0.0], [130.0, 200.0]),
        ("@B", 0.0, [0.0, 0.0], [70.0, 140.0]),
        ("BB@", 40.0, [120.0, 0.0], [160.0, 200.0]),
        ("xxx@", 20.0, [30.0, 0.0], [115.0, 200.0]),
        ("xxx @", 20.0, [30.0, 0.0], [115.0, 200.0]),
        ("@xxx", 0.0, [0.0, 0.0], [85.0, 170.0]),
        ("xxx@yyy", 20.0, [30.0, 0.0], [100.0, 170.0]),
        ("xxx @ yyy", 20.0, [40.0, 0.0], [105.0, 170.0]),
        ("xxxxxxxxxx yyyyyyyyyyy zzz@", 40.0, [150.0, 20.0], [175.0, 200.0]),
        ("xxxxxxxxxx yyy@yyyyyyyy", 40.0, [30.0, 20.0], [75.0, 120.0]),
        ("xxxU@", 20.0, [30.0, 0.0], [115.0, 200.0]),
        ("U@", 0.0, [0.0, 0.0], [100.0, 200.0]),
        ("<@>", 20.0, [5.0, 0.0], [100.0, 195.0]),
        ("xx<yy@>zz", 20.0, [45.0, 0.0], [110.0, 175.0]),
        ("xx<yy>@", 20.0, [50.0, 0.0], [125.0, 200.0]),
        // Next to a block. The box does not end the line that it is in.
        ("P@", 10.0, [0.0, 10.0], [100.0, 200.0]),
        ("P@P", 10.0, [0.0, 10.0], [100.0, 200.0]),
        ("@xxxP", 0.0, [0.0, 0.0], [85.0, 170.0]),
        ("xxx@P", 20.0, [30.0, 0.0], [115.0, 200.0]),
        ("xxx@yyyP", 20.0, [30.0, 0.0], [100.0, 170.0]),
        ("xxx @ yyyP", 20.0, [40.0, 0.0], [105.0, 170.0]),
        ("Pxxx@", 30.0, [30.0, 10.0], [115.0, 200.0]),
        ("xxxP@yyy", 30.0, [0.0, 30.0], [85.0, 170.0]),
        ("BU@P", 40.0, [60.0, 0.0], [130.0, 200.0]),
    ];
    for (content, below, inline, [middle, end]) in cases {
        for (around, block, inline) in [
            ("", [0.0, below], Some(inline)),
            ("text-align: center", [0.0, below], Some([middle, inline[1]])),
            ("text-align: right", [0.0, below], Some([end, inline[1]])),
            ("padding: 7px 11px; border: 3px solid", [14.0, below + 10.0], Some([inline[0] + 14.0, inline[1] + 10.0])),
            // Lines do not begin on the right yet, so what comes after a text has another place there.
            ("direction: rtl", [170.0, below], (inline[0] == 0.0).then_some([170.0, inline[1]])),
        ] {
            assert_eq!(place(&mut page(content, around, BLOCK)), block, "a block in {content:?}, {around}");
            for kind in [INLINE, "display: inline-block", "display: inline-flex"].into_iter().filter(|_| inline.is_some()) {
                assert_eq!(Some(place(&mut page(content, around, kind))), inline, "{kind} in {content:?}, {around}");
            }
        }
    }
}

#[test]
fn each_side_that_is_set_counts_alone() {
    for (side, block, inline) in [("left: 5px", [5.0, 40.0], [5.0, 0.0]), ("right: 5px", [165.0, 40.0], [165.0, 0.0]), ("top: 5px", [0.0, 5.0], [60.0, 5.0]), ("margin: 4px 0 0 6px", [6.0, 44.0], [66.0, 4.0])] {
        assert_eq!(place(&mut page("B@", "", &format!("{BLOCK}; {side}"))), block, "a block with {side}");
        assert_eq!(place(&mut page("B@", "", &format!("{INLINE}; {side}"))), inline, "inline with {side}");
    }
}

#[test]
fn an_absolute_box_in_a_flex_or_grid_box_stays_at_its_start() {
    for around in ["display: flex", "display: flex; flex-direction: column", "display: grid"] {
        for kind in [BLOCK, INLINE] {
            for content in ["B@", "xxx@", "xxx@yyy"] {
                assert_eq!(place(&mut page(content, around, kind)), [0.0, 0.0], "{kind} in {content:?}, {around}");
            }
        }
    }
}

#[test]
fn an_absolute_box_follows_the_content_before_it() {
    for (content, below) in [("xxx@", 0.0), ("xxx@yyyP", 0.0), ("Pxxx@yyy", 10.0)] {
        let mut page = page(content, "", INLINE);
        assert_eq!(place(&mut page), [30.0, below], "{content:?}");
        page.engine.set_attribute(3, "style", Some("position: absolute; width: 30px; height: 12px; display: block"));
        assert_eq!(place(&mut page), [0.0, below + 20.0], "{content:?}");
        page.engine.set_attribute(3, "style", Some("position: absolute; width: 30px; height: 12px; display: inline"));
        page.engine.create_text(5, "zz ");
        page.engine.insert(5, 2, if below > 0.0 { 12 } else { 11 });
        assert_eq!(place(&mut page), [60.0, below], "{content:?}");
        page.engine.set_attribute(2, "style", Some("display: block; position: relative; width: 50px; font-size: 20px; line-height: 20px"));
        assert_eq!(place(&mut page), [30.0, below + 20.0], "{content:?}");
    }
    // Without content before it only the alignment of its empty line counts, also when that changes later.
    for content in ["@", "P@", "P@P"] {
        let mut page = page(content, "", INLINE);
        let below = if content == "@" { 0.0 } else { 10.0 };
        for (align, left) in [("left", 0.0), ("center", 100.0), ("left", 0.0), ("right", 200.0)] {
            page.engine.set_attribute(1, "style", Some(&format!("display: block; text-align: {align}")));
            assert_eq!(place(&mut page), [left, below], "{content:?} {align}");
        }
    }
}

#[test]
fn an_absolute_box_counts_the_lines_that_are_cut_and_the_line_breaks() {
    let clamp = "display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1; overflow: hidden";
    for (content, around, block, inline) in [
        ("xxxxxxxxxx yyyyyyyyyyy zzz@", clamp, [0.0, 40.0], [150.0, 20.0]),
        ("xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx@", "white-space: nowrap; overflow: hidden; text-overflow: ellipsis", [0.0, 20.0], [310.0, 0.0]),
        ("xxx\n@", "white-space: pre", [0.0, 20.0], [0.0, 20.0]),
        ("xxx  @", "white-space: pre-wrap", [0.0, 20.0], [50.0, 0.0]),
        ("xxx\n@", "", [0.0, 20.0], [30.0, 0.0]),
    ] {
        assert_eq!(place(&mut page(content, around, BLOCK)), block, "a block in {content:?}, {around}");
        assert_eq!(place(&mut page(content, around, INLINE)), inline, "inline in {content:?}, {around}");
    }
}
