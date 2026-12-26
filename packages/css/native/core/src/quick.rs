//! Maps with a quick hash, for numbers that the engine itself hands out. The hash of the standard library also withstands
//! keys that somebody chose to collide, and costs more than the rest of a lookup.

use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasherDefault, Hasher};

pub type QuickMap<K, V> = HashMap<K, V, BuildHasherDefault<Quick>>;
pub type QuickSet<K> = HashSet<K, BuildHasherDefault<Quick>>;

#[derive(Default)]
pub struct Quick(u64);

impl Quick {
    fn add(&mut self, word: u64) {
        // An odd number without a pattern. The product carries each bit into all higher ones, and the shift brings them back.
        let mixed = (self.0 ^ word).wrapping_add(1).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        self.0 = mixed ^ (mixed >> 32);
    }
}

impl Hasher for Quick {
    fn write(&mut self, bytes: &[u8]) {
        let mut words = bytes.chunks_exact(8);
        for word in &mut words {
            self.add(u64::from_le_bytes(word.try_into().unwrap()));
        }
        let mut last = [0; 8];
        let rest = words.remainder();
        if !rest.is_empty() {
            last[..rest.len()].copy_from_slice(rest);
            self.add(u64::from_le_bytes(last));
        }
    }
    fn write_u8(&mut self, n: u8) {
        self.add(u64::from(n));
    }
    fn write_u32(&mut self, n: u32) {
        self.add(u64::from(n));
    }
    fn write_u64(&mut self, n: u64) {
        self.add(n);
    }
    fn write_usize(&mut self, n: usize) {
        self.add(n as u64);
    }
    fn finish(&self) -> u64 {
        self.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::hash::{BuildHasher, Hash};

    /// The table takes a place by the low bits, and tells the keys there apart by the high ones.
    #[test]
    fn keys_with_small_numbers_spread() {
        let hash = |key: &[u32]| BuildHasherDefault::<Quick>::default().hash_one(key);
        let keys: Vec<u64> = (0..8000u32).map(|n| hash(&[n % 20, 0, n / 20 % 20, 7, n / 400])).collect();
        let count = |part: &dyn Fn(u64) -> u64| keys.iter().map(|h| part(*h)).collect::<HashSet<u64>>().len();
        // By chance 5,100 of the 8,192 low numbers are taken, and all 128 of the high ones.
        assert_eq!(count(&|h| h), 8000);
        assert!(count(&|h| h % 8192) > 4800, "{}", count(&|h| h % 8192));
        assert_eq!(count(&|h| h >> 57), 128);
        let mut both = Quick::default();
        (1u8, 2u64).hash(&mut both);
        assert_ne!(both.finish(), BuildHasherDefault::<Quick>::default().hash_one((2u8, 1u64)));
    }
}
