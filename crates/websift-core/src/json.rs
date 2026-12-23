// SPDX-License-Identifier: MIT
//! Bounded JSON-LD reader; accepts trailing commas and literal controls in strings.
#[derive(Debug)]
pub enum Value {
    Object(Vec<(String, Value)>),
    Array(Vec<Value>),
    Text(String),
    Scalar(String),
}
impl Value {
    pub fn get(&self, key: &str) -> &Self {
        if let Self::Object(fields) = self {
            if let Some((_, v)) = fields.iter().rev().find(|(k, _)| k == key) { return v; }
        }
        static NULL: Value = Value::Scalar(String::new());
        &NULL
    }
    pub fn list(&self) -> &[Self] {
        match self { Self::Array(a) => a, _ => std::slice::from_ref(self) }
    }
    pub fn text(&self) -> &str {
        match self { Self::Text(s) => s, Self::Array(a) => a.first().map_or("", Self::text), _ => "" }
    }
}
struct Parser<'a>(&'a str);
impl Parser<'_> {
    fn take(&mut self, c: char) -> bool {
        self.0 = self.0.trim_start();
        if let Some(rest) = self.0.strip_prefix(c) { self.0 = rest; true } else { false }
    }
    fn next(&mut self) -> Option<char> {
        let c = self.0.chars().next()?;
        self.0 = &self.0[c.len_utf8()..];
        Some(c)
    }
    fn hex(&mut self) -> Option<u32> {
        let v = u32::from_str_radix(self.0.get(..4)?,16).ok()?;
        self.0 = &self.0[4..]; Some(v)
    }
    fn string(&mut self) -> Option<String> {
        self.take('"').then_some(())?;
        let mut s = String::new();
        loop {
            s.push(match self.next()? {
                '"' => return Some(s),
                '\\' => match self.next()? {
                    'n'=>'\n','r'=>'\r','t'=>'\t','b'=>'\x08','f'=>'\x0c',
                    'u'=> {
                        let mut v = self.hex()?;
                        if (0xd800..=0xdbff).contains(&v) {
                            self.0 = self.0.strip_prefix("\\u")?;
                            let low = self.hex()?;
                            if !(0xdc00..=0xdfff).contains(&low) { return None; }
                            v = 65536 + (v-0xd800)*1024 + low-0xdc00;
                        }
                        char::from_u32(v)?
                    }
                    c @ ('"'|'/'|'\\') => c, _ => return None,
                }, c=>c,
            });
        }
    }
    fn value(&mut self, depth: usize) -> Option<Value> {
        if depth > 64 { return None; }
        if self.take('{') {
            let mut fields = Vec::new();
            while !self.take('}') {
                let k = self.string()?;
                self.take(':').then_some(())?;
                fields.push((k,self.value(depth+1)?));
                if !self.take(',') { self.take('}').then_some(())?; break; }
            }
            return Some(Value::Object(fields));
        }
        if self.take('[') {
            let mut items = Vec::new();
            while !self.take(']') {
                items.push(self.value(depth+1)?);
                if !self.take(',') { self.take(']').then_some(())?; break; }
            }
            return Some(Value::Array(items));
        }
        if self.0.starts_with('"') { return self.string().map(Value::Text); }
        let n = self.0.find(|c:char| c.is_whitespace() || ",]}".contains(c)).unwrap_or(self.0.len());
        let (s,rest) = self.0.split_at(n);
        self.0 = rest;
        (matches!(s,"true"|"false"|"null") || s.parse::<f64>().is_ok()).then(|| Value::Scalar(s.into()))
    }
}
pub fn parse(s: &str) -> Option<Value> {
    let mut p = Parser(s);
    let v = p.value(0)?;
    p.0.trim().is_empty().then_some(v)
}
