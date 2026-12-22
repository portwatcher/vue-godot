//! Interned strings. Atom 0 is the empty string.

use std::collections::HashMap;
use std::rc::Rc;

pub type Atom = u32;

pub struct Atoms {
    map: HashMap<Rc<str>, Atom>,
    names: Vec<Rc<str>>,
}

impl Default for Atoms {
    fn default() -> Self {
        let mut atoms = Atoms { map: HashMap::new(), names: Vec::new() };
        atoms.intern("");
        atoms
    }
}

impl Atoms {
    pub fn intern(&mut self, text: &str) -> Atom {
        if let Some(&atom) = self.map.get(text) {
            return atom;
        }
        let name: Rc<str> = text.into();
        let atom = self.names.len() as Atom;
        self.names.push(name.clone());
        self.map.insert(name, atom);
        atom
    }

    pub fn get(&self, text: &str) -> Option<Atom> {
        self.map.get(text).copied()
    }

    pub fn name(&self, atom: Atom) -> &Rc<str> {
        &self.names[atom as usize]
    }
}
