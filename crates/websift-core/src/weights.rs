//! Fixed-order Tiny checkpoint. Trees are flat: left is the next node,
//! right is the first node after the complete left subtree.
use crate::Error::{self, InvalidCheckpoint, InvalidInput};

#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum Version {
    Stock,
    V10C,
    V10D,
    V10E,
}

#[derive(Debug, Copy, Clone)]
pub struct Limits {
    pub is_article: f32,
    pub body_block: f32,
    pub date_missing: f32,
    pub author: f32,
}

#[derive(Debug, Copy, Clone)]
#[repr(usize)]
pub enum Head {
    Article, Title, Date, Body, Author, Author2, Presence, Edge, Table, Brief,
}

// Preserve the Phase 1 binary slots and existing enum names.
#[allow(non_upper_case_globals)]
impl Head {
    pub const AuthorLink: Self = Self::Author2;
    pub const AuthorPresence: Self = Self::Presence;
}

pub const HEADS: [Head; 10] = [
    Head::Article, Head::Title, Head::Date, Head::Body, Head::Author,
    Head::Author2, Head::Presence, Head::Edge, Head::Table, Head::Brief,
];

#[derive(Debug)]
pub struct WeightsBundle {
    pub limits: Limits,
    pub version: Version,
    forests: [Forest; 10],
}

#[derive(Debug)]
pub struct Forest {
    bias: f32,
    roots: Vec<u16>,
    nodes: Vec<Node>,
    width: usize,
}

#[derive(Debug)]
struct Node {
    value: f32,
    feature: u16,
    right: u16, // zero only for leaves
}

struct Reader<'a>(&'a [u8]);
impl Reader<'_> {
    fn take<const N: usize>(&mut self) -> Result<[u8; N], Error> {
        let bytes = self.0.get(..N).ok_or(InvalidCheckpoint)?;
        self.0 = &self.0[N..];
        bytes.try_into().map_err(|_| InvalidCheckpoint)
    }

    fn word(&mut self) -> Result<u16, Error> {
        Ok(u16::from_le_bytes(self.take()?))
    }

    fn float(&mut self) -> Result<f32, Error> {
        let x = f32::from_le_bytes(self.take()?);
        x.is_finite().then_some(x).ok_or(InvalidCheckpoint)
    }

    fn forest(&mut self) -> Result<Forest, Error> {
        let bias = self.float()?;
        let count = self.word()? as usize;
        if count > self.0.len() / 2 {
            return Err(InvalidCheckpoint);
        }
        let mut roots = Vec::with_capacity(count);
        let mut nodes = Vec::new();
        let mut width = 0;
        // Pending parents still need the offset of their right child. A
        // leaf ends a left subtree, or the entire tree if none are pending.
        let mut pending = Vec::new();
        let index = |n: usize| u16::try_from(n).map_err(|_| InvalidCheckpoint);
        for _ in 0..count {
            roots.push(index(nodes.len())?);
            loop {
                let i = index(nodes.len())?;
                let f = self.word()?;
                if f < 32768 {
                    let bits = (((u32::from(f) >> 9) << 16) | u32::from(self.word()?)) << 10;
                    let value = f32::from_bits(bits);
                    if !value.is_finite() {
                        return Err(InvalidCheckpoint);
                    }
                    let feature = f & 511;
                    width = width.max(feature as usize + 1);
                    nodes.push(Node { value, feature, right: 0 });
                    pending.push(i);
                } else {
                    let value = (f as f32 - 49152.0) / 4096.0;
                    nodes.push(Node { value, feature: 0, right: 0 });
                    let Some(parent) = pending.pop() else { break };
                    let right = index(nodes.len())?;
                    nodes[parent as usize].right = right;
                }
            }
        }
        Ok(Forest { bias, roots, nodes, width })
    }
}

impl WeightsBundle {
    pub fn parse(bytes: &[u8]) -> Result<Self, Error> {
        let mut r = Reader(bytes);
        let limits = Limits {
            is_article: r.float()?, body_block: r.float()?,
            date_missing: r.float()?, author: r.float()?,
        };
        let mut models = Vec::with_capacity(HEADS.len());
        for _ in HEADS {
            models.push(r.forest()?);
        }
        let version = match r.0 {
            b"" => Version::Stock,
            b"V10C" => Version::V10C,
            b"V10D" => Version::V10D,
            b"V10E" => Version::V10E,
            _ => return Err(InvalidCheckpoint),
        };
        let forests = models.try_into().map_err(|_| InvalidCheckpoint)?;
        Ok(Self { limits, version, forests })
    }

    pub fn forest(&self, head: Head) -> &Forest {
        &self.forests[head as usize]
    }
}

pub fn sigmoid(x: f64) -> f64 {
    1.0 / (1.0 + (-x).exp())
}

/// Accumulate in JS Number precision, then round once as Float32Array does.
pub fn score_forest(forest: &Forest, row: &[f32]) -> Result<f32, Error> {
    if row.len() < forest.width || row.iter().any(|v| !v.is_finite()) {
        return Err(InvalidInput);
    }
    let mut sum = f64::from(forest.bias);
    for &root in &forest.roots {
        let mut i = root as usize;
        loop {
            let node = &forest.nodes[i];
            if node.right == 0 {
                sum += f64::from(node.value);
                break;
            }
            i = if row[node.feature as usize] <= node.value { i + 1 } else { node.right as usize };
        }
    }
    Ok(sigmoid(sum) as f32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_left_and_right_and_threshold_equality() {
        // f32 1.0 packed in the high six bits and the following word.
        let mut bytes = vec![0, 0, 0, 0, 1, 0];
        for f in [0x1e00u16, 0xe000, 1, 0, 49152, 53248, 2, 0, 45056, 57344] {
            bytes.extend(f.to_le_bytes());
        }
        let forest = Reader(&bytes).forest().unwrap();
        for (row, expected) in [([1.,0.,0.],0.), ([1.,1.,0.],1.), ([2.,0.,0.],-1.), ([2.,0.,1.],2.)] {
            assert_eq!(score_forest(&forest, &row), Ok(sigmoid(expected) as f32));
        }
        assert_eq!(score_forest(&forest, &[0.]), Err(InvalidInput));
        for x in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            assert_eq!(score_forest(&forest, &[x, 0., 0.]), Err(InvalidInput));
        }
        for n in 0..bytes.len() {
            assert!(Reader(&bytes[..n]).forest().is_err());
        }
    }

    #[test]
    fn rejects_nonfinite_and_overflow_without_recursive_descent() {
        let mut bytes = vec![0, 0, 0, 0, 1, 0];
        bytes.extend([0, 0x3e, 0, 0xe0]); // +infinity
        assert!(Reader(&bytes).forest().is_err());
        bytes.truncate(6);
        bytes.resize(6 + 4 * 65537, 0);
        assert!(Reader(&bytes).forest().is_err());
        assert!(WeightsBundle::parse(&f32::NAN.to_le_bytes()).is_err());
    }
}
