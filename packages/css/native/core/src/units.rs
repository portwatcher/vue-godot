//! Places in a text: the engine counts bytes, JavaScript counts UTF-16 units. And where its words are.

pub fn utf16(text: &str, byte: usize) -> u32 {
    text[..byte].encode_utf16().count() as u32
}

pub fn from_utf16(text: &str, units: u32) -> usize {
    let mut seen = 0;
    for (index, c) in text.char_indices() {
        if seen >= units {
            return index;
        }
        seen += c.len_utf16() as u32;
    }
    text.len()
}

/// Joins what Godot parts and Unicode keeps together: `don't`, `3.14`, `a_b`. The words are pairs of a start and an end.
pub fn join_words(text: &str, words: &[u32]) -> Vec<u32> {
    let letters: Vec<char> = text.chars().collect();
    let mut out: Vec<u32> = Vec::with_capacity(words.len());
    let mut add = |start: u32, end: u32| {
        if let Some(last) = out.last_mut() {
            let (before, after) = (letters[*last as usize - 1], letters[start as usize]);
            let joins = match start - *last {
                0 => before == '_' || after == '_',
                1 => is_in_word(letters[*last as usize], before, after),
                _ => false,
            };
            if joins {
                *last = end;
                return;
            }
        }
        out.extend([start, end]);
    };
    let mut seen = 0;
    for word in words.chunks_exact(2) {
        (seen..word[0]).filter(|at| letters[*at as usize] == '_').for_each(|at| add(at, at + 1));
        add(word[0], word[1]);
        seen = word[1];
    }
    (seen..letters.len() as u32).filter(|at| letters[*at as usize] == '_').for_each(|at| add(at, at + 1));
    out
}

/// Whether a mark between two letters or two digits belongs to their word. The rules of Unicode as Chrome has them: not the
/// dot of `example.com` and not the colon of `12:30`.
fn is_in_word(mark: char, before: char, after: char) -> bool {
    let both = |is: fn(char) -> bool| [before, after].into_iter().all(|c| is(c) && !matches!(c, '\u{2e80}'..='\u{a4cf}' | '\u{20000}'..));
    match mark {
        '\'' | '\u{2019}' => both(char::is_alphabetic) || both(char::is_numeric),
        '\u{b7}' => both(char::is_alphabetic),
        '.' | ',' | ';' => both(char::is_numeric),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::join_words;

    /// The words as Godot finds them: only letters and digits.
    fn joined(text: &str) -> Vec<String> {
        let letters: Vec<char> = text.chars().collect();
        let is_word = |at: usize| letters.get(at).is_some_and(|c| c.is_alphanumeric());
        let edges: Vec<u32> = (0..=letters.len()).filter(|at| is_word(*at) != (*at > 0 && is_word(at - 1))).map(|at| at as u32).collect();
        let words = join_words(text, &edges);
        words.chunks_exact(2).map(|w| letters[w[0] as usize..w[1] as usize].iter().collect()).collect()
    }

    #[test]
    fn words_are_those_of_chrome() {
        for (text, words) in [
            ("don't they", &["don't", "they"][..]),
            ("don\u{2019}t o' 'a'", &["don\u{2019}t", "o", "a"]),
            ("3.14 1,000 1;2 1.a a.1", &["3.14", "1,000", "1;2", "1", "a", "a", "1"]),
            ("a_b _c __ d_", &["a_b", "_c", "__", "d_"]),
            ("example.com 12:30 a''b x\u{b7}y", &["example", "com", "12", "30", "a", "b", "x\u{b7}y"]),
            ("\u{65e5}\u{b7}\u{672c}", &["\u{65e5}", "\u{672c}"]),
            ("", &[]),
        ] {
            assert_eq!(joined(text), words, "{text}");
        }
        // Two words side by side stay two.
        assert_eq!(join_words("\u{65e5}\u{672c}\u{8a9e}\u{3067}\u{3059}", &[0, 3, 3, 5]), [0, 3, 3, 5]);
    }
}
