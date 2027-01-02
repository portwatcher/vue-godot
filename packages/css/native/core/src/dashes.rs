//! Dashed and dotted borders.

use crate::style::LineLook;
use std::f32::consts::FRAC_PI_2;

/// One dash or dot: a plain rectangle, a round dot, or a bent strip along a corner.
#[derive(Debug, PartialEq)]
pub enum Mark {
    /// x, y, width and height.
    Rect([f32; 4]),
    /// Centre and diameter.
    Dot([f32; 2], f32),
    /// Points on the middle of the line.
    Strip(Vec<[f32; 2]>),
}

/// More marks than this look like a line.
const MOST: f32 = 4000.0;

/// The gap that lets a line end with a whole dash, as near as possible to the wanted one.
fn best_gap(length: f32, dash: f32, gap: f32, closed: bool) -> f32 {
    let room = if closed { length } else { length + gap };
    let few = (room / (dash + gap)).floor().max(1.0);
    let gap_for = |count: f32| {
        let gaps = if closed { count } else { count - 1.0 };
        if gaps <= 0.0 { 0.0 } else { (length - count * dash) / gaps }
    };
    let (wide, narrow) = (gap_for(few), gap_for(few + 1.0));
    if narrow <= 0.0 || (wide - gap).abs() < (narrow - gap).abs() { wide } else { narrow }
}

/// The marks of a line through these points. Nothing when the line is too short or too long for a pattern.
fn marks(path: &[[f32; 2]], width: f32, look: LineLook, closed: bool) -> Option<Vec<Mark>> {
    let mut at = vec![0.0f32];
    for pair in path.windows(2) {
        at.push(at.last()? + (pair[1][0] - pair[0][0]).hypot(pair[1][1] - pair[0][1]));
    }
    let length = *at.last()?;
    let round = look == LineLook::Dotted && width >= 3.0;
    let dash = match look {
        LineLook::Dotted => width,
        _ if width >= 3.0 => 2.0 * width,
        _ => 3.0 * width,
    };
    let gap = if look == LineLook::Dashed && width < 3.0 { 2.0 * width } else { width };
    if !length.is_finite() || dash <= 0.0 || length <= dash || length / dash > MOST {
        return None;
    }
    let pitch = dash + best_gap(length, dash, gap, closed);
    let point = |s: f32| {
        let i = at.partition_point(|v| *v <= s).clamp(1, path.len() - 1);
        let t = ((s - at[i - 1]) / (at[i] - at[i - 1]).max(1.0e-6)).clamp(0.0, 1.0);
        [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * t, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * t]
    };
    let mut out = Vec::new();
    let mut index = 0.0;
    loop {
        let from = index * pitch;
        // A closed line ends where it began.
        if from + if closed { dash * 0.5 } else { dash - 0.01 } > length || index > MOST {
            break;
        }
        index += 1.0;
        if round {
            out.push(Mark::Dot(point(from + dash / 2.0), width));
            continue;
        }
        let to = (from + dash).min(length);
        let mut line = vec![point(from)];
        line.extend(path.iter().zip(&at).filter(|(_, s)| **s > from + 0.01 && **s < to - 0.01).map(|(p, _)| *p));
        line.push(point(to));
        let flat = |axis: usize| line.iter().all(|p| (p[axis] - line[0][axis]).abs() < 0.01);
        let (first, last) = (line[0], line[line.len() - 1]);
        out.push(if flat(1) {
            Mark::Rect([first[0].min(last[0]), first[1] - width / 2.0, (first[0] - last[0]).abs(), width])
        } else if flat(0) {
            Mark::Rect([first[0] - width / 2.0, first[1].min(last[1]), width, (first[1] - last[1]).abs()])
        } else {
            Mark::Strip(line)
        });
    }
    Some(out)
}

/// The marks of a border with the same width and look on all sides, in a box at 0, 0.
pub fn ring(size: [f32; 2], radius: &[[f32; 2]; 4], width: f32, look: LineLook) -> Option<Vec<Mark>> {
    let half = width / 2.0;
    let r = radius.map(|c| c.map(|v| (v - half).max(0.0)));
    if radius.iter().flatten().all(|v| *v == 0.0) {
        let mut out = Vec::new();
        for side in 0..4 {
            out.extend(edge(size, [width; 4], side, look)?);
        }
        return Some(out);
    }
    let (left, top, right, bottom) = (half, half, size[0] - half, size[1] - half);
    let mut path = Vec::new();
    // Clockwise from the end of the top left corner.
    let corners = [([right - r[1][0], top + r[1][1]], r[1], -1.0), ([right - r[2][0], bottom - r[2][1]], r[2], 0.0), ([left + r[3][0], bottom - r[3][1]], r[3], 1.0), ([left + r[0][0], top + r[0][1]], r[0], 2.0)];
    path.push([left + r[0][0], top]);
    for (centre, r, turn) in corners {
        let steps = ((r[0].max(r[1]) / 2.0).ceil() as usize).clamp(1, 24);
        for step in 0..=steps {
            let angle = (turn + step as f32 / steps as f32) * FRAC_PI_2;
            path.push([centre[0] + r[0] * angle.cos(), centre[1] + r[1] * angle.sin()]);
        }
    }
    marks(&path, width, look, true)
}

/// The marks of one side: top, right, bottom, left.
pub fn edge(size: [f32; 2], border: [f32; 4], side: usize, look: LineLook) -> Option<Vec<Mark>> {
    let half = border[side] / 2.0;
    let path = match side {
        0 => [[0.0, half], [size[0], half]],
        1 => [[size[0] - half, 0.0], [size[0] - half, size[1]]],
        2 => [[0.0, size[1] - half], [size[0], size[1] - half]],
        _ => [[half, 0.0], [half, size[1]]],
    };
    marks(&path, border[side], look, false)
}

/// Triangles with their alpha: the strip fades out over `soft` pixels at its sides and its ends. Its corners are sharp.
pub fn strip(line: &[[f32; 2]], width: f32, soft: f32) -> Vec<([f32; 2], f32)> {
    let along: Vec<[f32; 2]> = line
        .windows(2)
        .map(|pair| {
            let (dx, dy) = (pair[1][0] - pair[0][0], pair[1][1] - pair[0][1]);
            let length = dx.hypot(dy).max(1.0e-6);
            [dx / length, dy / length]
        })
        .collect();
    let (Some(first), Some(last)) = (along.first(), along.last()) else { return Vec::new() };
    // Points with the way across the strip there, and the alpha.
    let mut spine = Vec::with_capacity(line.len() + 2);
    let end = |p: [f32; 2], d: &[f32; 2], by: f32| [p[0] + d[0] * by, p[1] + d[1] * by];
    let half = soft / 2.0;
    spine.extend([(end(line[0], first, -half), [-first[1], first[0]], 0.0), (end(line[0], first, half), [-first[1], first[0]], 1.0)]);
    for (i, pair) in along.windows(2).enumerate() {
        let sum = [-pair[0][1] - pair[1][1], pair[0][0] + pair[1][0]];
        // The corner is further out than the sides. That of a very sharp one is cut short.
        let scale = 2.0 / (sum[0] * sum[0] + sum[1] * sum[1]).max(0.125);
        spine.push((line[i + 1], [sum[0] * scale, sum[1] * scale], 1.0));
    }
    let tail = line[line.len() - 1];
    spine.extend([(end(tail, last, -half), [-last[1], last[0]], 1.0), (end(tail, last, half), [-last[1], last[0]], 0.0)]);
    let (inner, outer) = ((width / 2.0 - half).max(0.0), width / 2.0 + half);
    let rows = [(-outer, 0.0), (-inner, 1.0), (inner, 1.0), (outer, 0.0)];
    let mut out = Vec::with_capacity((spine.len() - 1) * 18);
    for step in spine.windows(2) {
        for pair in rows.windows(2) {
            let at = |(p, across, fade): ([f32; 2], [f32; 2], f32), (d, alpha): (f32, f32)| ([p[0] + across[0] * d, p[1] + across[1] * d], alpha * fade);
            let (a, b, c, d) = (at(step[0], pair[0]), at(step[1], pair[0]), at(step[1], pair[1]), at(step[0], pair[1]));
            out.extend([a, b, c, a, c, d]);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_begins_and_ends_with_a_dash() {
        let Some(list) = edge([100.0, 40.0], [2.0; 4], 0, LineLook::Dashed) else { panic!("no dashes") };
        assert_eq!(list[0], Mark::Rect([0.0, 0.0, 6.0, 2.0]));
        let Some(Mark::Rect([x, _, w, _])) = list.last() else { panic!("a rectangle") };
        assert!((x + w - 100.0).abs() < 0.1, "{x} {w}");
        assert_eq!(edge([3.0, 3.0], [2.0; 4], 0, LineLook::Dashed), None);
        assert_eq!(edge([1.0e9, 3.0], [2.0; 4], 0, LineLook::Dotted), None);
        let Some(list) = ring([200.0, 40.0], &[[12.0; 2]; 4], 4.0, LineLook::Dotted) else { panic!("no dots") };
        assert!(list.iter().all(|m| matches!(m, Mark::Dot([x, y], _) if (1.9..198.1).contains(x) && (1.9..38.1).contains(y))));
    }
}
