//! Shapes with straight sides and soft edges: the border of an empty box, and `clip-path: polygon()`.

type Point = [f32; 2];

/// How far a sharp corner can reach out, in widths of the soft edge.
const LONGEST: f32 = 4.0;

/// The sides of a border with nothing inside: top, right, bottom, left. They meet at slanted lines, and pages make triangles
/// of them. None for a box with room for a content.
pub fn sides([w, h]: [f32; 2], [top, right, bottom, left]: [f32; 4]) -> Option<[[Point; 4]; 4]> {
    if (w - left - right).min(h - top - bottom) > 0.01 {
        return None;
    }
    let outer = [[0.0, 0.0], [w, 0.0], [w, h], [0.0, h]];
    let inner = [[left, top], [w - right, top], [w - right, h - bottom], [left, h - bottom]];
    Some(std::array::from_fn(|i| {
        let next = (i + 1) % 4;
        [outer[i], outer[next], inner[next], inner[i]]
    }))
}

/// Triangles of a convex shape with their alpha. It fades out over `soft` pixels at its edge. None for another shape.
pub fn convex(corners: &[Point], soft: f32) -> Option<Vec<(Point, f32)>> {
    let far = |a: &Point, b: &Point| (a[0] - b[0]).abs().max((a[1] - b[1]).abs()) > 0.01;
    let mut shape: Vec<Point> = Vec::with_capacity(corners.len());
    for corner in corners {
        if shape.last().is_none_or(|last| far(last, corner)) {
            shape.push(*corner);
        }
    }
    while shape.len() > 1 && !far(&shape[0], &shape[shape.len() - 1]) {
        shape.pop();
    }
    let count = shape.len();
    if count < 3 {
        return None;
    }
    // The direction of each side.
    let along: Vec<Point> = (0..count)
        .map(|i| {
            let (a, b) = (shape[i], shape[(i + 1) % count]);
            let length = (b[0] - a[0]).hypot(b[1] - a[1]);
            [(b[0] - a[0]) / length, (b[1] - a[1]) / length]
        })
        .collect();
    let turns: Vec<f32> = (0..count)
        .map(|i| {
            let (a, b) = (along[(i + count - 1) % count], along[i]);
            a[0] * b[1] - a[1] * b[0]
        })
        .collect();
    // All corners on one line.
    if turns.iter().all(|turn| turn.abs() < 1.0e-3) {
        return None;
    }
    let way = turns.iter().sum::<f32>().signum();
    // A star turns the same way at each corner too, but more than once around.
    let around: f32 = (0..count).map(|i| (turns[i] * way).atan2(along[(i + count - 1) % count][0] * along[i][0] + along[(i + count - 1) % count][1] * along[i][1])).sum();
    if turns.iter().any(|turn| turn * way < -1.0e-3) || around > std::f32::consts::TAU + 0.1 {
        return None;
    }
    let rings: Vec<[Point; 2]> = (0..count)
        .map(|i| {
            let (a, b) = (along[(i + count - 1) % count], along[i]);
            // Out of the shape: a quarter turn of both sides, and the point where the moved sides meet.
            let (x, y) = ((a[1] + b[1]) * way, -(a[0] + b[0]) * way);
            let reach = (1.0 + a[0] * b[0] + a[1] * b[1]).max(2.0 / (LONGEST * LONGEST));
            let (x, y) = (x / reach * soft / 2.0, y / reach * soft / 2.0);
            [[shape[i][0] - x, shape[i][1] - y], [shape[i][0] + x, shape[i][1] + y]]
        })
        .collect();
    let mut out = Vec::with_capacity(count * 9);
    for i in 0..count {
        let ([a, b], [d, c]) = (rings[i], rings[(i + 1) % count]);
        if i > 0 && i + 1 < count {
            out.extend([(rings[0][0], 1.0), (a, 1.0), (d, 1.0)]);
        }
        out.extend([(a, 1.0), (b, 0.0), (c, 0.0), (a, 1.0), (c, 0.0), (d, 1.0)]);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(mesh: &[(Point, f32)]) -> f32 {
        mesh.chunks(3)
            .map(|t| {
                let [a, b, c] = [t[0].0, t[1].0, t[2].0];
                let size = ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs() / 2.0;
                size * t.iter().map(|(_, alpha)| alpha).sum::<f32>() / 3.0
            })
            .sum()
    }

    #[test]
    fn the_sides_of_an_empty_box_are_triangles() {
        let Some([top, right, bottom, left]) = sides([7.0, 9.0], [4.5, 0.0, 4.5, 7.0]) else { panic!("no sides") };
        assert_eq!(left, [[0.0, 9.0], [0.0, 0.0], [7.0, 4.5], [7.0, 4.5]]);
        assert_eq!(top, [[0.0, 0.0], [7.0, 0.0], [7.0, 4.5], [7.0, 4.5]]);
        assert_eq!(bottom[2..], [[7.0, 4.5], [7.0, 4.5]]);
        assert!(convex(&right, 1.0).is_none(), "a side without a width");
        assert_eq!(sides([20.0, 9.0], [1.0; 4]), None);
    }

    #[test]
    fn a_soft_edge_keeps_the_size() {
        for corners in [vec![[0.0, 40.0], [0.0, 0.0], [30.0, 20.0], [30.0, 20.0]], vec![[30.0, 20.0], [0.0, 0.0], [0.0, 40.0]]] {
            let Some(mesh) = convex(&corners, 1.0) else { panic!("no triangles") };
            assert!((area(&mesh) - 600.0).abs() < 2.0, "{}", area(&mesh));
        }
    }

    #[test]
    fn other_shapes_are_not_convex() {
        assert!(convex(&[[0.0, 0.0], [10.0, 0.0], [5.0, 3.0], [10.0, 10.0], [0.0, 10.0]], 1.0).is_none());
        let star: Vec<Point> = (0..5).map(|i| (i as f32 * 2.0 * std::f32::consts::TAU / 5.0).sin_cos()).map(|(x, y)| [x * 9.0, y * 9.0]).collect();
        assert!(convex(&star, 1.0).is_none());
        assert!(convex(&[[0.0, 0.0], [5.0, 5.0]], 1.0).is_none());
    }
}
