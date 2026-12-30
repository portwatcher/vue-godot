//! Component values: tokens, `var()` substitution, lengths, `calc()` and colours.
//!
//! A declaration is tokenised once, when the table loads. `var()` splices token
//! lists, so the cascade never builds or parses a string.

use std::collections::hash_map::DefaultHasher;
use std::hash::Hasher;
use std::rc::Rc;

#[derive(Debug, Clone, PartialEq)]
pub enum Tok {
    Ident(Rc<str>),
    Str(Rc<str>),
    Hash(Rc<str>),
    Num(f32),
    Pct(f32),
    Dim(f32, Unit),
    Func(Rc<str>, Rc<[Tok]>),
    /// A bare `(…)` group.
    Paren(Rc<[Tok]>),
    Comma,
    Slash,
    Delim(char),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unit {
    Px, Em, Rem, Ex, Ch, Lh, Vw, Vh, Vmin, Vmax, Cqw, Cqh, Deg, Rad, Turn, S, Ms, Fr, Unknown,
}

fn unit(name: &str) -> (Unit, f32) {
    match name {
        "px" => (Unit::Px, 1.0),
        "em" => (Unit::Em, 1.0),
        "rem" => (Unit::Rem, 1.0),
        "ex" => (Unit::Ex, 1.0),
        "ch" => (Unit::Ch, 1.0),
        "lh" => (Unit::Lh, 1.0),
        "vw" | "dvw" | "svw" | "lvw" | "vi" => (Unit::Vw, 1.0),
        "vh" | "dvh" | "svh" | "lvh" | "vb" => (Unit::Vh, 1.0),
        "vmin" => (Unit::Vmin, 1.0),
        "vmax" => (Unit::Vmax, 1.0),
        "cqw" | "cqi" => (Unit::Cqw, 1.0),
        "cqh" | "cqb" => (Unit::Cqh, 1.0),
        "pt" => (Unit::Px, 96.0 / 72.0),
        "in" => (Unit::Px, 96.0),
        "cm" => (Unit::Px, 96.0 / 2.54),
        "mm" => (Unit::Px, 96.0 / 25.4),
        "deg" => (Unit::Deg, 1.0),
        "rad" => (Unit::Rad, 1.0),
        "turn" => (Unit::Turn, 1.0),
        "s" => (Unit::S, 1.0),
        "ms" => (Unit::Ms, 1.0),
        "fr" => (Unit::Fr, 1.0),
        _ => (Unit::Unknown, 1.0),
    }
}

pub type Toks = Rc<[Tok]>;

pub fn tokenize(text: &str) -> Toks {
    let mut parser = Lexer { src: text.as_bytes(), text, pos: 0, depth: 0 };
    parser.list().into()
}

struct Lexer<'a> {
    src: &'a [u8],
    text: &'a str,
    pos: usize,
    depth: usize,
}

/// Brackets inside brackets, and tokens in one value. More than this is no real style, and it would use up the stack or
/// the memory.
const DEEPEST: usize = 64;
const LONGEST: usize = 1 << 16;

impl Lexer<'_> {
    fn peek(&self, ahead: usize) -> u8 {
        self.src.get(self.pos + ahead).copied().unwrap_or(0)
    }

    fn inner(&mut self) -> Vec<Tok> {
        if self.depth == DEEPEST {
            self.pos = self.src.len();
            return Vec::new();
        }
        self.depth += 1;
        let list = self.list();
        self.depth -= 1;
        list
    }

    fn list(&mut self) -> Vec<Tok> {
        let mut out = Vec::new();
        while self.pos < self.src.len() {
            let c = self.peek(0);
            match c {
                b')' => {
                    self.pos += 1;
                    break;
                }
                b' ' | b'\n' | b'\t' | b'\r' => self.pos += 1,
                b',' => {
                    self.pos += 1;
                    out.push(Tok::Comma);
                }
                b'/' => {
                    self.pos += 1;
                    out.push(Tok::Slash);
                }
                b'(' => {
                    self.pos += 1;
                    out.push(Tok::Paren(self.inner().into()));
                }
                b'"' | b'\'' => out.push(self.string(c)),
                b'#' => {
                    self.pos += 1;
                    out.push(Tok::Hash(self.name().into()));
                }
                _ if self.number_start() => out.push(self.number()),
                _ if is_name(c) || c == b'\\' => {
                    let name = self.name();
                    if self.peek(0) != b'(' {
                        out.push(Tok::Ident(name.into()));
                    } else if name.eq_ignore_ascii_case("url") {
                        self.pos += 1;
                        out.push(self.url());
                    } else {
                        self.pos += 1;
                        let args = self.inner();
                        out.push(Tok::Func(name.to_ascii_lowercase().into(), args.into()));
                    }
                }
                _ => {
                    let ch = self.text[self.pos..].chars().next().unwrap_or(' ');
                    self.pos += ch.len_utf8();
                    out.push(Tok::Delim(ch));
                }
            }
        }
        out
    }

    fn number_start(&self) -> bool {
        let digit = |c: u8| c.is_ascii_digit();
        let at = usize::from(matches!(self.peek(0), b'+' | b'-'));
        digit(self.peek(at)) || (self.peek(at) == b'.' && digit(self.peek(at + 1)))
    }

    fn number(&mut self) -> Tok {
        let start = self.pos;
        if matches!(self.peek(0), b'+' | b'-') {
            self.pos += 1;
        }
        while self.peek(0).is_ascii_digit() || (self.peek(0) == b'.' && self.peek(1).is_ascii_digit()) {
            self.pos += 1;
        }
        if matches!(self.peek(0), b'e' | b'E') {
            let sign = usize::from(matches!(self.peek(1), b'+' | b'-'));
            if self.peek(1 + sign).is_ascii_digit() {
                self.pos += 1 + sign;
                while self.peek(0).is_ascii_digit() {
                    self.pos += 1;
                }
            }
        }
        let value = plain(self.text[start..self.pos].parse().unwrap_or(0.0));
        if self.peek(0) == b'%' {
            self.pos += 1;
            return Tok::Pct(value);
        }
        if self.peek(0).is_ascii_alphabetic() {
            let name = self.name().to_ascii_lowercase();
            let (unit, scale) = unit(&name);
            return Tok::Dim(value * scale, unit);
        }
        Tok::Num(value)
    }

    fn name(&mut self) -> String {
        let mut out = String::new();
        while self.pos < self.src.len() {
            let c = self.peek(0);
            if c == b'\\' {
                self.pos += 1;
                self.escape(&mut out);
            } else if is_name(c) {
                let ch = self.text[self.pos..].chars().next().unwrap_or(' ');
                self.pos += ch.len_utf8();
                out.push(ch);
            } else {
                break;
            }
        }
        out
    }

    fn escape(&mut self, out: &mut String) {
        let start = self.pos;
        while self.pos - start < 6 && self.peek(0).is_ascii_hexdigit() {
            self.pos += 1;
        }
        if self.pos > start {
            let code = u32::from_str_radix(&self.text[start..self.pos], 16).unwrap_or(0xfffd);
            out.push(char::from_u32(code).unwrap_or('\u{fffd}'));
            if self.peek(0) == b' ' {
                self.pos += 1;
            }
        } else if let Some(ch) = self.text[self.pos..].chars().next() {
            self.pos += ch.len_utf8();
            out.push(ch);
        }
    }

    fn string(&mut self, quote: u8) -> Tok {
        self.pos += 1;
        let mut out = String::new();
        while self.pos < self.src.len() && self.peek(0) != quote {
            if self.peek(0) == b'\\' {
                self.pos += 1;
                self.escape(&mut out);
            } else {
                let ch = self.text[self.pos..].chars().next().unwrap_or(' ');
                self.pos += ch.len_utf8();
                out.push(ch);
            }
        }
        self.pos += 1;
        Tok::Str(out.into())
    }

    fn url(&mut self) -> Tok {
        while self.peek(0) == b' ' {
            self.pos += 1;
        }
        let c = self.peek(0);
        let inner = if c == b'"' || c == b'\'' {
            let inner = self.string(c);
            while self.pos < self.src.len() && self.peek(0) != b')' {
                self.pos += 1;
            }
            inner
        } else {
            let start = self.pos;
            while self.pos < self.src.len() && self.peek(0) != b')' {
                self.pos += 1;
            }
            Tok::Str(self.text[start..self.pos].trim().into())
        };
        self.pos += 1;
        Tok::Func("url".into(), vec![inner].into())
    }
}

fn is_name(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'-' || c == b'_' || c >= 0x80
}

pub fn has_var(toks: &[Tok]) -> bool {
    toks.iter().any(|tok| match tok {
        Tok::Func(name, args) => matches!(&**name, "var" | "env" | "attr") || has_var(args),
        Tok::Paren(args) => has_var(args),
        _ => false,
    })
}

/// Splices `var()`, `env()` and `attr()`. `None` means invalid at computed-value time.
pub fn substitute(toks: &[Tok], lookup: &mut dyn FnMut(&str, &str) -> Option<Toks>) -> Option<Vec<Tok>> {
    let mut out = Vec::with_capacity(toks.len() + 4);
    for tok in toks {
        match tok {
            Tok::Func(name, args) if matches!(&**name, "var" | "env" | "attr") => {
                let Some(Tok::Ident(key)) = args.first() else { return None };
                if let Some(value) = lookup(name, key) {
                    out.extend(value.iter().cloned());
                } else {
                    let comma = args.iter().position(|t| *t == Tok::Comma)?;
                    out.extend(substitute(&args[comma + 1..], lookup)?);
                }
            }
            Tok::Func(name, args) if has_var(args) => {
                out.push(Tok::Func(name.clone(), substitute(args, lookup)?.into()));
            }
            Tok::Paren(args) if has_var(args) => out.push(Tok::Paren(substitute(args, lookup)?.into())),
            _ => out.push(tok.clone()),
        }
        // Variables that repeat each other double with every step.
        if out.len() > LONGEST {
            return None;
        }
    }
    Some(out)
}

/// What relative units resolve against.
#[derive(Debug, Clone, Copy)]
pub struct Units {
    pub em: f32,
    pub rem: f32,
    pub lh: f32,
    pub vw: f32,
    pub vh: f32,
    /// Size of the container of the element.
    pub cw: f32,
    pub ch: f32,
}

/// A length that may still hold a percentage.
#[derive(Debug, Clone, PartialEq)]
pub enum Calc {
    Lin { px: f32, pct: f32 },
    Sum(Vec<Calc>),
    Scale(Box<Calc>, f32),
    Min(Vec<Calc>),
    Max(Vec<Calc>),
}

impl Calc {
    pub fn hash(&self) -> u64 {
        fn add(calc: &Calc, state: &mut impl Hasher) {
            let (kind, numbers, inner): (u8, [f32; 2], &[Calc]) = match calc {
                Calc::Lin { px, pct } => (0, [*px, *pct], &[]),
                Calc::Sum(list) => (1, [0.0; 2], list),
                Calc::Scale(inner, k) => (2, [*k, 0.0], std::slice::from_ref(inner)),
                Calc::Min(list) => (3, [0.0; 2], list),
                Calc::Max(list) => (4, [0.0; 2], list),
            };
            state.write_u8(kind);
            state.write_usize(inner.len());
            // 0 and -0 are equal.
            numbers.iter().for_each(|n| state.write_u32((n + 0.0).to_bits()));
            inner.iter().for_each(|c| add(c, state));
        }
        let mut state = DefaultHasher::new();
        add(self, &mut state);
        state.finish()
    }

    /// The number of its parts.
    pub fn size(&self) -> usize {
        match self {
            Calc::Lin { .. } => 1,
            Calc::Scale(inner, _) => 1 + inner.size(),
            Calc::Sum(list) | Calc::Min(list) | Calc::Max(list) => 1 + list.iter().map(Calc::size).sum::<usize>(),
        }
    }

    pub fn resolve(&self, basis: f32) -> f32 {
        match self {
            Calc::Lin { px, pct } => px + pct * 0.01 * basis,
            Calc::Sum(list) => list.iter().map(|c| c.resolve(basis)).sum(),
            Calc::Scale(inner, k) => inner.resolve(basis) * k,
            Calc::Min(list) => list.iter().map(|c| c.resolve(basis)).fold(f32::INFINITY, f32::min),
            Calc::Max(list) => list.iter().map(|c| c.resolve(basis)).fold(f32::NEG_INFINITY, f32::max),
        }
    }
}

/// A calc term: a plain number, or a length/percentage.
#[derive(Debug, Clone)]
pub enum Term {
    Num(f32),
    Len(Calc),
}

const HUGE: f32 = 3.0e7;

fn finite(value: f32) -> f32 {
    if value.is_nan() { 0.0 } else { value.clamp(-HUGE, HUGE) }
}

/// A number that later steps can multiply without leaving what `f32` holds.
fn plain(value: f32) -> f32 {
    if value.is_nan() { 0.0 } else { value.clamp(-1.0e9, 1.0e9) }
}

pub fn dim_px(value: f32, unit: Unit, u: &Units) -> Option<f32> {
    let px = match unit {
        Unit::Px => value,
        Unit::Em => value * u.em,
        Unit::Rem => value * u.rem,
        Unit::Ex | Unit::Ch => value * u.em * 0.5,
        Unit::Lh => value * u.lh,
        Unit::Vw => value * 0.01 * u.vw,
        Unit::Cqw => value * 0.01 * u.cw,
        Unit::Cqh => value * 0.01 * u.ch,
        Unit::Vh => value * 0.01 * u.vh,
        Unit::Vmin => value * 0.01 * u.vw.min(u.vh),
        Unit::Vmax => value * 0.01 * u.vw.max(u.vh),
        _ => return None,
    };
    Some(finite(px))
}

/// Evaluates one token as a number, length, percentage, angle (degrees) or time (seconds).
pub fn term(tok: &Tok, u: &Units) -> Option<Term> {
    Some(match tok {
        Tok::Num(n) => Term::Num(*n),
        Tok::Pct(p) => Term::Len(Calc::Lin { px: 0.0, pct: *p }),
        Tok::Dim(v, Unit::Deg) => Term::Num(*v),
        Tok::Dim(v, Unit::Rad) => Term::Num(v.to_degrees()),
        Tok::Dim(v, Unit::Turn) => Term::Num(v * 360.0),
        Tok::Dim(v, Unit::S) => Term::Num(*v),
        Tok::Dim(v, Unit::Ms) => Term::Num(v * 0.001),
        Tok::Dim(v, unit) => Term::Len(Calc::Lin { px: dim_px(*v, *unit, u)?, pct: 0.0 }),
        Tok::Ident(name) => match &**name {
            "infinity" => Term::Num(f32::INFINITY),
            "-infinity" => Term::Num(f32::NEG_INFINITY),
            "pi" => Term::Num(std::f32::consts::PI),
            _ => return None,
        },
        Tok::Paren(args) => sum(args, u)?,
        Tok::Func(name, args) => match &**name {
            "calc" => sum(args, u)?,
            "min" | "max" => {
                let terms = split_commas(args).map(|part| sum(part, u)).collect::<Option<Vec<_>>>()?;
                min_max(terms, &**name == "min")?
            }
            "clamp" => {
                let mut parts = split_commas(args).map(|part| sum(part, u));
                let (low, value, high) = (parts.next()??, parts.next()??, parts.next()??);
                min_max(vec![low, min_max(vec![value, high], true)?], false)?
            }
            "abs" | "sign" | "round" | "mod" | "rem" | "sin" | "cos" | "tan" | "sqrt" | "pow" => {
                math_function(name, args, u)?
            }
            _ => return None,
        },
        _ => return None,
    })
}

fn math_function(name: &str, args: &[Tok], u: &Units) -> Option<Term> {
    let mut mode = "nearest";
    let mut values = Vec::new();
    let mut length = false;
    for part in split_commas(args) {
        if let [Tok::Ident(word)] = part {
            if matches!(&**word, "up" | "down" | "nearest" | "to-zero") {
                mode = word;
                continue;
            }
        }
        values.push(match sum(part, u)? {
            Term::Num(n) => n,
            Term::Len(Calc::Lin { px, pct }) if pct == 0.0 => {
                length = true;
                px
            }
            _ => return None,
        });
    }
    let a = *values.first()?;
    let b = values.get(1).copied().unwrap_or(1.0);
    let result = match name {
        "abs" => a.abs(),
        "sign" => return Some(Term::Num(if a == 0.0 { 0.0 } else { a.signum() })),
        "round" => match mode {
            "up" => (a / b).ceil() * b,
            "down" => (a / b).floor() * b,
            "to-zero" => (a / b).trunc() * b,
            _ => (a / b).round() * b,
        },
        "mod" => a - b * (a / b).floor(),
        "rem" => a % b,
        "sin" => a.to_radians().sin(),
        "cos" => a.to_radians().cos(),
        "tan" => a.to_radians().tan(),
        "sqrt" => a.sqrt(),
        _ => a.powf(b),
    };
    Some(if length { Term::Len(Calc::Lin { px: finite(result), pct: 0.0 }) } else { Term::Num(result) })
}

pub fn split_commas(toks: &[Tok]) -> impl Iterator<Item = &[Tok]> {
    toks.split(|tok| *tok == Tok::Comma)
}

fn min_max(terms: Vec<Term>, min: bool) -> Option<Term> {
    let pick = |a: f32, b: f32| if min { a.min(b) } else { a.max(b) };
    if terms.iter().all(|t| matches!(t, Term::Num(_))) {
        return terms.into_iter().filter_map(|t| if let Term::Num(n) = t { Some(n) } else { None }).reduce(pick).map(Term::Num);
    }
    let list = terms
        .into_iter()
        .map(|t| match t {
            Term::Len(calc) => Some(calc),
            Term::Num(n) if n == 0.0 => Some(Calc::Lin { px: 0.0, pct: 0.0 }),
            Term::Num(_) => None,
        })
        .collect::<Option<Vec<_>>>()?;
    let mut folded: Option<f32> = None;
    for calc in &list {
        match calc {
            Calc::Lin { px, pct } if *pct == 0.0 => folded = Some(folded.map_or(*px, |f| pick(f, *px))),
            _ => return Some(Term::Len(if min { Calc::Min(list) } else { Calc::Max(list) })),
        }
    }
    folded.map(|px| Term::Len(Calc::Lin { px, pct: 0.0 }))
}

fn scale(term: Term, k: f32) -> Term {
    match term {
        Term::Num(n) => Term::Num(n * k),
        Term::Len(Calc::Lin { px, pct }) => Term::Len(Calc::Lin { px: finite(px * k), pct: finite(pct * k) }),
        Term::Len(other) => Term::Len(Calc::Scale(Box::new(other), finite(k))),
    }
}

fn plus(left: Term, right: Term) -> Option<Term> {
    Some(match (left, right) {
        (Term::Num(a), Term::Num(b)) => Term::Num(a + b),
        (Term::Len(a), Term::Len(b)) => Term::Len(match (a, b) {
            (Calc::Lin { px: ax, pct: ap }, Calc::Lin { px: bx, pct: bp }) => Calc::Lin { px: finite(ax + bx), pct: finite(ap + bp) },
            (a, b) => Calc::Sum(vec![a, b]),
        }),
        (Term::Len(a), Term::Num(n)) | (Term::Num(n), Term::Len(a)) if n == 0.0 => Term::Len(a),
        _ => return None,
    })
}

fn sum(toks: &[Tok], u: &Units) -> Option<Term> {
    let mut index = 0;
    let mut total = product(toks, &mut index, u)?;
    while index < toks.len() {
        let sign = match &toks[index] {
            Tok::Delim('+') => 1.0,
            Tok::Delim('-') => -1.0,
            Tok::Ident(name) if &**name == "-" => -1.0,
            _ => return None,
        };
        index += 1;
        let right = product(toks, &mut index, u)?;
        total = plus(total, scale(right, sign))?;
    }
    Some(total)
}

fn product(toks: &[Tok], index: &mut usize, u: &Units) -> Option<Term> {
    let mut left = term(toks.get(*index)?, u)?;
    *index += 1;
    loop {
        match toks.get(*index) {
            Some(Tok::Delim('*')) => {
                let right = term(toks.get(*index + 1)?, u)?;
                *index += 2;
                left = match (left, right) {
                    (Term::Num(k), other) | (other, Term::Num(k)) => scale(other, k),
                    _ => return None,
                };
            }
            Some(Tok::Slash) => {
                let right = term(toks.get(*index + 1)?, u)?;
                *index += 2;
                let Term::Num(k) = right else { return None };
                left = scale(left, 1.0 / k);
            }
            _ => return Some(left),
        }
    }
}

pub fn number(tok: &Tok, u: &Units) -> Option<f32> {
    match term(tok, u)? {
        Term::Num(n) => Some(plain(n)),
        _ => None,
    }
}

/// A number where a percentage counts as a fraction (opacity, scale, alpha).
pub fn fraction(tok: &Tok, u: &Units) -> Option<f32> {
    match term(tok, u)? {
        Term::Num(n) => Some(plain(n)),
        Term::Len(Calc::Lin { px, pct }) if px == 0.0 => Some(pct * 0.01),
        _ => None,
    }
}

pub fn length(tok: &Tok, u: &Units) -> Option<Calc> {
    match term(tok, u)? {
        Term::Len(calc) => Some(calc),
        Term::Num(n) if n == 0.0 => Some(Calc::Lin { px: 0.0, pct: 0.0 }),
        Term::Num(_) => None,
    }
}

pub fn px(tok: &Tok, u: &Units) -> Option<f32> {
    match length(tok, u)? {
        Calc::Lin { px, pct } if pct == 0.0 => Some(px),
        _ => None,
    }
}

// ---------------------------------------------------------------- colours

/// Gamma-encoded sRGB, not premultiplied. Channels may leave 0..1 until paint.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
#[repr(C)]
pub struct Rgba {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

impl Rgba {
    pub const TRANSPARENT: Rgba = Rgba { r: 0.0, g: 0.0, b: 0.0, a: 0.0 };
    pub const BLACK: Rgba = Rgba { r: 0.0, g: 0.0, b: 0.0, a: 1.0 };
    pub const WHITE: Rgba = Rgba { r: 1.0, g: 1.0, b: 1.0, a: 1.0 };
    pub fn clamped(self) -> Rgba {
        // Whole steps of 8 bits, so that the renderer does not round a second time.
        let c = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() / 255.0;
        Rgba { r: c(self.r), g: c(self.g), b: c(self.b), a: self.a.clamp(0.0, 1.0) }
    }
}

/// A colour between two others, mixed in Oklab with premultiplied alpha.
pub fn mix_colors(a: Rgba, b: Rgba, t: f32) -> Rgba {
    if a == b || t <= 0.0 {
        return a;
    }
    if t >= 1.0 {
        return b;
    }
    let alpha = a.a + (b.a - a.a) * t;
    let (p, q) = (oklab_from(a), oklab_from(b));
    let one = |i: usize| if alpha > 0.0 { (p[i] * a.a * (1.0 - t) + q[i] * b.a * t) / alpha } else { 0.0 };
    oklab_to([one(0), one(1), one(2)], alpha)
}

fn to_linear(v: f32) -> f32 {
    let a = v.abs();
    if a <= 0.04045 { v / 12.92 } else { v.signum() * ((a + 0.055) / 1.055).powf(2.4) }
}

fn to_gamma(v: f32) -> f32 {
    let a = v.abs();
    if a <= 0.0031308 { v * 12.92 } else { v.signum() * (1.055 * a.powf(1.0 / 2.4) - 0.055) }
}

fn oklab_from(c: Rgba) -> [f32; 3] {
    let (r, g, b) = (to_linear(c.r), to_linear(c.g), to_linear(c.b));
    let l = (0.412_221_46 * r + 0.536_332_55 * g + 0.051_445_995 * b).cbrt();
    let m = (0.211_903_5 * r + 0.680_699_5 * g + 0.107_396_96 * b).cbrt();
    let s = (0.088_302_46 * r + 0.281_718_85 * g + 0.629_978_7 * b).cbrt();
    [
        0.210_454_26 * l + 0.793_617_8 * m - 0.004_072_047 * s,
        1.977_998_5 * l - 2.428_592_2 * m + 0.450_593_7 * s,
        0.025_904_037 * l + 0.782_771_77 * m - 0.808_675_77 * s,
    ]
}

fn oklab_to([l, a, b]: [f32; 3], alpha: f32) -> Rgba {
    let l_ = (l + 0.396_337_78 * a + 0.215_803_76 * b).powi(3);
    let m_ = (l - 0.105_561_346 * a - 0.063_854_17 * b).powi(3);
    let s_ = (l - 0.089_484_18 * a - 1.291_485_5 * b).powi(3);
    Rgba {
        r: to_gamma(4.076_741_7 * l_ - 3.307_711_6 * m_ + 0.230_969_94 * s_),
        g: to_gamma(-1.268_438 * l_ + 2.609_757_4 * m_ - 0.341_319_4 * s_),
        b: to_gamma(-0.004_196_086 * l_ - 0.703_418_6 * m_ + 1.707_614_7 * s_),
        a: alpha,
    }
}

fn lch(lab: [f32; 3]) -> [f32; 3] {
    let hue = lab[2].atan2(lab[1]).to_degrees();
    [lab[0], lab[1].hypot(lab[2]), if hue < 0.0 { hue + 360.0 } else { hue }]
}

fn unlch(l: f32, c: f32, h: f32) -> [f32; 3] {
    let h = h.to_radians();
    [l, c * h.cos(), c * h.sin()]
}

fn hsl_to(h: f32, s: f32, l: f32, a: f32) -> Rgba {
    let f = |n: f32| {
        let k = (n + h.rem_euclid(360.0) / 30.0) % 12.0;
        l - s * l.min(1.0 - l) * (k - 3.0).min(9.0 - k).clamp(-1.0, 1.0)
    };
    Rgba { r: f(0.0), g: f(8.0), b: f(4.0), a }
}

fn hex(text: &str) -> Option<Rgba> {
    let digits: Vec<u32> = text.chars().map(|c| c.to_digit(16)).collect::<Option<_>>()?;
    let at = |i: usize| match digits.len() {
        3 | 4 => digits.get(i).map(|d| (d * 17) as f32 / 255.0),
        6 | 8 => digits.get(i * 2).map(|d| (d * 16 + digits[i * 2 + 1]) as f32 / 255.0),
        _ => None,
    };
    Some(Rgba { r: at(0)?, g: at(1)?, b: at(2)?, a: at(3).unwrap_or(1.0) })
}

/// Below this chroma a colour has no hue of its own.
const GREY: f32 = 4e-4;

/// Lightness, chroma, hue and alpha of a colour that is written or mixed in Oklch. NaN is `none`.
type Written = [f32; 4];

/// The Oklch parts of any colour. Only one that is written in Oklch can be grey and have a hue.
fn oklch_of((color, written): (Rgba, Option<Written>)) -> Written {
    written.unwrap_or_else(|| {
        let [l, c, h] = lch(oklab_from(color));
        [l, c, if c < GREY { f32::NAN } else { h }, color.a]
    })
}

fn from_oklch(parts: Written) -> (Rgba, Option<Written>) {
    let [l, c, h, a] = parts.map(|v| if v.is_nan() { 0.0 } else { v });
    (oklab_to(unlch(l, c, h), a), Some(parts))
}

/// Parses a colour. `currentcolor` resolves to `current`.
pub fn color(tok: &Tok, current: Rgba, u: &Units) -> Option<Rgba> {
    read_color(tok, current, u).map(|(color, _)| color)
}

fn read_color(tok: &Tok, current: Rgba, u: &Units) -> Option<(Rgba, Option<Written>)> {
    let plain = |color: Rgba| (color, None);
    match tok {
        Tok::Hash(text) => hex(text).map(plain),
        Tok::Ident(name) => match name.to_ascii_lowercase().as_str() {
            "transparent" => Some(plain(Rgba::TRANSPARENT)),
            "currentcolor" => Some(plain(current)),
            other => named(other).map(plain),
        },
        Tok::Func(name, args) if &**name == "color-mix" => color_mix(args, current, u),
        Tok::Func(name, args) if &**name == "light-dark" => read_color(split_commas(args).next()?.first()?, current, u),
        Tok::Func(name, args) => color_function(name, args, current, u),
        _ => None,
    }
}

fn color_function(name: &str, args: &[Tok], current: Rgba, u: &Units) -> Option<(Rgba, Option<Written>)> {
    let mut args = args;
    let mut origin: Option<([f32; 3], f32)> = None;
    if matches!(args.first(), Some(Tok::Ident(word)) if &**word == "from") {
        let read = read_color(args.get(1)?, current, u)?;
        let base = read.0;
        let channels = match name {
            "oklch" => {
                let [l, c, h, _] = oklch_of(read);
                [l, c, h]
            }
            "oklab" => oklab_from(base),
            "rgb" | "rgba" => [base.r * 255.0, base.g * 255.0, base.b * 255.0],
            _ => return None,
        };
        origin = Some((channels, base.a));
        args = &args[2..];
    }
    let names = match name {
        "oklch" => ["l", "c", "h"],
        "oklab" => ["l", "a", "b"],
        "rgb" | "rgba" => ["r", "g", "b"],
        _ => ["h", "s", "l"],
    };
    // Relative colours: channel keywords become numbers before `calc()`.
    let bound: Vec<Tok>;
    let args = if let Some((channels, alpha)) = origin {
        let mut bind = |tok: &Tok| bind_channels(tok, &names, &channels, alpha);
        bound = args.iter().map(&mut bind).collect();
        &bound[..]
    } else {
        args
    };
    let full: [f32; 4] = match name {
        "oklch" => [1.0, 0.4, 360.0, 1.0],
        "oklab" => [1.0, 0.4, 0.4, 1.0],
        "rgb" | "rgba" => [255.0, 255.0, 255.0, 1.0],
        "hsl" | "hsla" => [360.0, 1.0, 1.0, 1.0],
        _ => return None,
    };
    let mut channels = [0.0, 0.0, 0.0, origin.map_or(1.0, |(_, a)| a)];
    let mut index = 0;
    for tok in args {
        match tok {
            Tok::Comma => continue,
            Tok::Slash => {
                index = 3;
                continue;
            }
            Tok::Ident(word) if &**word == "none" => *channels.get_mut(index)? = f32::NAN,
            _ => {
                let whole = full.get(index)?;
                channels[index] = match term(tok, u)? {
                    Term::Num(n) => plain(n),
                    Term::Len(Calc::Lin { px, pct }) if px == 0.0 => pct * 0.01 * whole,
                    _ => return None,
                };
            }
        }
        index += 1;
    }
    if name == "oklch" {
        // `c.max(0.0)` would make a number of `none`.
        let [l, c, h, a] = channels;
        return Some(from_oklch([l, if c < 0.0 { 0.0 } else { c }, h, a.clamp(0.0, 1.0)]));
    }
    let [a, b, c, alpha] = channels.map(|v| if v.is_nan() { 0.0 } else { v });
    let alpha = alpha.clamp(0.0, 1.0);
    let color = match name {
        "oklab" => oklab_to([a, b, c], alpha),
        "rgb" | "rgba" => Rgba { r: a / 255.0, g: b / 255.0, b: c / 255.0, a: alpha },
        _ => hsl_to(a, b, c, alpha),
    };
    Some((color, None))
}

/// A channel that is `none` stays so on its own, and counts as 0 in a calculation.
fn bind_channels(tok: &Tok, names: &[&str; 3], channels: &[f32; 3], alpha: f32) -> Tok {
    if let Tok::Ident(word) = tok {
        if names.iter().zip(channels).any(|(name, v)| *name == &**word && v.is_nan()) {
            return Tok::Ident("none".into());
        }
    }
    let channels = &channels.map(|v| if v.is_nan() { 0.0 } else { v });
    match tok {
        Tok::Ident(word) if &**word == "alpha" => Tok::Num(alpha),
        Tok::Ident(word) => match names.iter().position(|n| *n == &**word) {
            Some(i) => Tok::Num(channels[i]),
            None => tok.clone(),
        },
        Tok::Func(name, args) => {
            Tok::Func(name.clone(), args.iter().map(|t| bind_channels(t, names, channels, alpha)).collect())
        }
        Tok::Paren(args) => Tok::Paren(args.iter().map(|t| bind_channels(t, names, channels, alpha)).collect()),
        _ => tok.clone(),
    }
}

fn color_mix(args: &[Tok], current: Rgba, u: &Units) -> Option<(Rgba, Option<Written>)> {
    let mut parts = split_commas(args);
    let space = parts.next()?.iter().find_map(|t| match t {
        Tok::Ident(word) if &**word != "in" => Some(word.clone()),
        _ => None,
    })?;
    let side = |part: &[Tok]| -> Option<((Rgba, Option<Written>), Option<f32>)> {
        let mut value = None;
        let mut share = None;
        for tok in part {
            if let Some(c) = read_color(tok, current, u) {
                value = Some(c);
            } else {
                share = Some(fraction(tok, u)?.clamp(0.0, 1.0));
            }
        }
        Some((value?, share))
    };
    let (a, pa) = side(parts.next()?)?;
    let (b, pb) = side(parts.next()?)?;
    let (pa, pb) = match (pa, pb) {
        (None, None) => (0.5, 0.5),
        (Some(p), None) => (p, 1.0 - p),
        (None, Some(p)) => (1.0 - p, p),
        (Some(p), Some(q)) => (p, q),
    };
    let total = pa + pb;
    if total <= 0.0 {
        return None;
    }
    let strength = total.min(1.0);
    let (wa, wb) = (pa / total, pb / total);
    if &*space == "oklch" {
        return Some(mix_oklch(oklch_of(a), oklch_of(b), wb, strength));
    }
    let (a, b) = (a.0, b.0);
    let alpha = a.a * wa + b.a * wb;
    if alpha <= 0.0 {
        return Some((Rgba::TRANSPARENT, None));
    }
    // Premultiplied interpolation; a transparent side gives no colour.
    let mix = |x: f32, y: f32| (x * a.a * wa + y * b.a * wb) / alpha;
    let out_alpha = alpha * strength;
    let color = match &*space {
        "srgb" => Rgba { r: mix(a.r, b.r), g: mix(a.g, b.g), b: mix(a.b, b.b), a: out_alpha },
        _ => {
            let (p, q) = (oklab_from(a), oklab_from(b));
            oklab_to([mix(p[0], q[0]), mix(p[1], q[1]), mix(p[2], q[2])], out_alpha)
        }
    };
    Some((color, None))
}

/// `t` is the share of `q`. A part that is `none` is the same as on the other side.
fn mix_oklch(mut p: Written, mut q: Written, t: f32, strength: f32) -> (Rgba, Option<Written>) {
    for i in 0..4 {
        if p[i].is_nan() { p[i] = q[i] }
        if q[i].is_nan() { q[i] = p[i] }
    }
    let number = |v: f32| if v.is_nan() { 0.0 } else { v };
    let alpha = number(p[3] + (q[3] - p[3]) * t);
    // Premultiplied, but for the hue. Without any alpha the colours count as they are.
    let (from, to) = if alpha > 0.0 { (p[3] * (1.0 - t) / alpha, q[3] * t / alpha) } else { (1.0 - t, t) };
    let mix = |i: usize| p[i] * from + q[i] * to;
    let turn = (q[2] - p[2] + 180.0).rem_euclid(360.0) - 180.0;
    from_oklch([mix(0), mix(1), (p[2] + turn * t).rem_euclid(360.0), alpha * strength])
}

/// The named colours of CSS Color 4, sorted by name.
const NAMED: [(&str, u32); 148] = [
    ("aliceblue", 0xf0f8ff), ("antiquewhite", 0xfaebd7), ("aqua", 0x00ffff), ("aquamarine", 0x7fffd4), ("azure", 0xf0ffff),
    ("beige", 0xf5f5dc), ("bisque", 0xffe4c4), ("black", 0x000000), ("blanchedalmond", 0xffebcd), ("blue", 0x0000ff),
    ("blueviolet", 0x8a2be2), ("brown", 0xa52a2a), ("burlywood", 0xdeb887), ("cadetblue", 0x5f9ea0), ("chartreuse", 0x7fff00),
    ("chocolate", 0xd2691e), ("coral", 0xff7f50), ("cornflowerblue", 0x6495ed), ("cornsilk", 0xfff8dc), ("crimson", 0xdc143c),
    ("cyan", 0x00ffff), ("darkblue", 0x00008b), ("darkcyan", 0x008b8b), ("darkgoldenrod", 0xb8860b), ("darkgray", 0xa9a9a9),
    ("darkgreen", 0x006400), ("darkgrey", 0xa9a9a9), ("darkkhaki", 0xbdb76b), ("darkmagenta", 0x8b008b),
    ("darkolivegreen", 0x556b2f), ("darkorange", 0xff8c00), ("darkorchid", 0x9932cc), ("darkred", 0x8b0000),
    ("darksalmon", 0xe9967a), ("darkseagreen", 0x8fbc8f), ("darkslateblue", 0x483d8b), ("darkslategray", 0x2f4f4f),
    ("darkslategrey", 0x2f4f4f), ("darkturquoise", 0x00ced1), ("darkviolet", 0x9400d3), ("deeppink", 0xff1493),
    ("deepskyblue", 0x00bfff), ("dimgray", 0x696969), ("dimgrey", 0x696969), ("dodgerblue", 0x1e90ff), ("firebrick", 0xb22222),
    ("floralwhite", 0xfffaf0), ("forestgreen", 0x228b22), ("fuchsia", 0xff00ff), ("gainsboro", 0xdcdcdc), ("ghostwhite", 0xf8f8ff),
    ("gold", 0xffd700), ("goldenrod", 0xdaa520), ("gray", 0x808080), ("green", 0x008000), ("greenyellow", 0xadff2f),
    ("grey", 0x808080), ("honeydew", 0xf0fff0), ("hotpink", 0xff69b4), ("indianred", 0xcd5c5c), ("indigo", 0x4b0082),
    ("ivory", 0xfffff0), ("khaki", 0xf0e68c), ("lavender", 0xe6e6fa), ("lavenderblush", 0xfff0f5), ("lawngreen", 0x7cfc00),
    ("lemonchiffon", 0xfffacd), ("lightblue", 0xadd8e6), ("lightcoral", 0xf08080), ("lightcyan", 0xe0ffff),
    ("lightgoldenrodyellow", 0xfafad2), ("lightgray", 0xd3d3d3), ("lightgreen", 0x90ee90), ("lightgrey", 0xd3d3d3),
    ("lightpink", 0xffb6c1), ("lightsalmon", 0xffa07a), ("lightseagreen", 0x20b2aa), ("lightskyblue", 0x87cefa),
    ("lightslategray", 0x778899), ("lightslategrey", 0x778899), ("lightsteelblue", 0xb0c4de), ("lightyellow", 0xffffe0),
    ("lime", 0x00ff00), ("limegreen", 0x32cd32), ("linen", 0xfaf0e6), ("magenta", 0xff00ff), ("maroon", 0x800000),
    ("mediumaquamarine", 0x66cdaa), ("mediumblue", 0x0000cd), ("mediumorchid", 0xba55d3), ("mediumpurple", 0x9370db),
    ("mediumseagreen", 0x3cb371), ("mediumslateblue", 0x7b68ee), ("mediumspringgreen", 0x00fa9a), ("mediumturquoise", 0x48d1cc),
    ("mediumvioletred", 0xc71585), ("midnightblue", 0x191970), ("mintcream", 0xf5fffa), ("mistyrose", 0xffe4e1),
    ("moccasin", 0xffe4b5), ("navajowhite", 0xffdead), ("navy", 0x000080), ("oldlace", 0xfdf5e6), ("olive", 0x808000),
    ("olivedrab", 0x6b8e23), ("orange", 0xffa500), ("orangered", 0xff4500), ("orchid", 0xda70d6), ("palegoldenrod", 0xeee8aa),
    ("palegreen", 0x98fb98), ("paleturquoise", 0xafeeee), ("palevioletred", 0xdb7093), ("papayawhip", 0xffefd5),
    ("peachpuff", 0xffdab9), ("peru", 0xcd853f), ("pink", 0xffc0cb), ("plum", 0xdda0dd), ("powderblue", 0xb0e0e6),
    ("purple", 0x800080), ("rebeccapurple", 0x663399), ("red", 0xff0000), ("rosybrown", 0xbc8f8f), ("royalblue", 0x4169e1),
    ("saddlebrown", 0x8b4513), ("salmon", 0xfa8072), ("sandybrown", 0xf4a460), ("seagreen", 0x2e8b57), ("seashell", 0xfff5ee),
    ("sienna", 0xa0522d), ("silver", 0xc0c0c0), ("skyblue", 0x87ceeb), ("slateblue", 0x6a5acd), ("slategray", 0x708090),
    ("slategrey", 0x708090), ("snow", 0xfffafa), ("springgreen", 0x00ff7f), ("steelblue", 0x4682b4), ("tan", 0xd2b48c),
    ("teal", 0x008080), ("thistle", 0xd8bfd8), ("tomato", 0xff6347), ("turquoise", 0x40e0d0), ("violet", 0xee82ee),
    ("wheat", 0xf5deb3), ("white", 0xffffff), ("whitesmoke", 0xf5f5f5), ("yellow", 0xffff00), ("yellowgreen", 0x9acd32),
];

fn named(name: &str) -> Option<Rgba> {
    let rgb: u32 = match name {
        "canvas" => 0xffffff,
        "canvastext" | "buttontext" | "fieldtext" => 0x000000,
        _ => NAMED[NAMED.binary_search_by_key(&name, |(n, _)| n).ok()?].1,
    };
    Some(Rgba {
        r: (rgb >> 16) as f32 / 255.0,
        g: ((rgb >> 8) & 255) as f32 / 255.0,
        b: (rgb & 255) as f32 / 255.0,
        a: 1.0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A mix and its red, green, blue and alpha in Chrome 159.
    const MIXES: [(&str, [u8; 4]); 26] = [
        ("in oklch, oklch(0.6 0.2 260) 10%, oklch(100% 0 0 / .88)", [253, 234, 242, 227]),
        ("in oklch, oklch(0.6 0.2 260) 10%, oklch(1 0 0)", [253, 237, 244, 255]),
        ("in oklch, oklch(0.6 0.2 260) 10%, oklch(1 0 none)", [234, 242, 255, 255]),
        ("in oklch, oklch(0.6 0.2 260) 10%, white", [234, 242, 255, 255]),
        ("in oklch, oklch(0.6 0.2 260) 10%, #fff", [234, 242, 255, 255]),
        ("in oklch, oklch(0.6 0.2 260) 10%, oklab(1 0 0)", [234, 242, 255, 255]),
        ("in oklch, oklch(0.6 0.2 260) 10%, transparent", [46, 121, 245, 26]),
        ("in oklch, oklch(0.6 0.2 260) 50%, oklch(0.5 0 90)", [17, 132, 110, 255]),
        ("in oklch, oklch(0.6 0.2 260) 50%, rgb(128 128 128)", [92, 128, 188, 255]),
        ("in oklch, oklch(0.6 0.2 260) 50%, hsl(120 0% 50%)", [92, 128, 188, 255]),
        ("in oklch, oklch(none 0.2 260) 50%, oklch(0.5 0.1 90)", [0, 125, 94, 255]),
        ("in oklch, oklch(0.6 none 260) 50%, oklch(0.5 0.1 90)", [17, 132, 110, 255]),
        ("in oklch, oklch(0.6 0.2 none) 50%, oklch(0.5 0.1 90)", [147, 107, 0, 255]),
        ("in oklch, oklch(0.6 0.2 260 / none) 50%, oklch(0.5 0.1 90 / .5)", [0, 140, 108, 128]),
        ("in oklch, color-mix(in oklch, oklch(0.6 0.2 260), oklch(1 0 0)), oklch(1 0 90)", [254, 210, 208, 255]),
        ("in oklch, oklch(from oklch(0.6 0.2 260) l 0 h), red", [170, 103, 175, 255]),
        ("in oklch, oklch(from white l c h), red", [255, 161, 145, 255]),
        ("in oklch, color-mix(in oklab, black, white), red", [181, 84, 71, 255]),
        ("in oklch, color-mix(in oklch, black, oklch(1 0 90)), red", [171, 96, 12, 255]),
        ("in oklch, currentcolor, red", [193, 95, 82, 255]),
        ("in oklch, oklch(0.6 0.2 260), oklch(0.5 0.1 440)", [0, 140, 100, 255]),
        ("in oklch, oklch(0.6 0.2 -100), oklch(0.5 0.1 700)", [128, 89, 187, 255]),
        ("in oklch, oklch(0.6 0.00001 260), oklch(0.5 0.1 90)", [82, 123, 112, 255]),
        ("in oklch, oklab(0.6 0.0001 0), oklch(0.5 0.1 90)", [125, 113, 80, 255]),
        ("in oklch, oklch(0.6 0.2 260) 10%, oklch(1 0 0 / 0)", [209, 61, 145, 26]),
        ("in oklab, oklch(0.6 0.2 260) 10%, oklch(1 0 0 / .88)", [232, 241, 255, 227]),
    ];

    #[test]
    fn mixed_colours_are_those_of_chrome() {
        let units = Units { em: 16.0, rem: 16.0, lh: 19.2, vw: 400.0, vh: 800.0, cw: 400.0, ch: 800.0 };
        let grey = Rgba { r: 120.0 / 255.0, g: 120.0 / 255.0, b: 120.0 / 255.0, a: 1.0 };
        for (mix, wanted) in MIXES {
            let tokens = tokenize(&format!("color-mix({mix})"));
            let found = color(&tokens[0], grey, &units).expect(mix).clamped();
            for (mine, chrome) in [found.r, found.g, found.b, found.a].into_iter().zip(wanted) {
                assert!((mine * 255.0 - f32::from(chrome)).abs() <= 1.5, "{mix}: {found:?} {wanted:?}");
            }
        }
    }
}
