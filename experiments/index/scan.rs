// Range index for the experiment only. XML is passed as UTF-8. Spans use UTF-16.
use std::cell::RefCell;

const XML: usize = 12 * 1024 * 1024;
const MAX_BYTES: usize = XML * 3;
const ELEMENTS: usize = 240_000;
const DEPTH: usize = 100;
const INVALID: i32 = -1;
type Span = [u32; 6];
type ResultOf<T> = Result<T, i32>;

struct State {
    input: Vec<u8>,
    output: Vec<Span>,
}

thread_local! {
    static STATE: RefCell<State> = const {
        RefCell::new(State { input: Vec::new(), output: Vec::new() })
    };
}

// The synchronous caller writes exactly len bytes, then calls scan.
// reserve and scan both invalidate any previously returned output.
#[no_mangle]
pub extern "C" fn reserve(len: u32) -> u32 {
    STATE.with(|cell| {
        let mut st = cell.borrow_mut();
        st.output.clear();
        let n = len as usize;
        let input = &mut st.input;
        if n > MAX_BYTES {
            input.clear();
            return 0;
        }
        if n > input.capacity() {
            let cap = n.next_power_of_two().min(MAX_BYTES);
            if input.try_reserve_exact(cap - input.len()).is_err() {
                input.clear();
                return 0;
            }
        }
        input.resize(n, 0);
        input.as_mut_ptr() as u32
    })
}

#[no_mangle]
pub extern "C" fn spans() -> u32 {
    STATE.with(|cell| {
        let st = cell.borrow();
        if st.output.is_empty() { 0 } else { st.output.as_ptr() as u32 }
    })
}

#[no_mangle]
pub extern "C" fn scan(len: u32, remaining: u32, depth: u32) -> i32 {
    STATE.with(|cell| {
        let mut st = cell.borrow_mut();
        let State { input, output } = &mut *st;
        output.clear();
        if input.len() != len as usize { return INVALID; }
        let Ok(text) = std::str::from_utf8(input) else { return INVALID };
        match index(text, (remaining as usize).min(ELEMENTS), (depth as usize).min(DEPTH), output) {
            Ok(()) => output.len() as i32,
            Err(code) => {
                output.clear();
                // Preserve the JS scanner's precedence for forbidden characters.
                if code != INVALID && text.chars().any(bad) { INVALID } else { code }
            }
        }
    })
}

#[inline]
fn bad(c: char) -> bool {
    matches!(c, '\0'..='\u{8}' | '\u{b}' | '\u{c}'
        | '\u{e}'..='\u{1f}' | '\u{fffe}' | '\u{ffff}')
}

// ECMAScript WhiteSpace + LineTerminator, excluding U+0085.
#[inline]
fn ws(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}'
        | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}'
        | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

fn escapes(mut s: &str) -> ResultOf<()> {
    while let Some(i) = s.find('&') {
        s = &s[i + 1..];
        if let Some(num) = s.strip_prefix('#') {
            let (digits, radix, max) = match num.strip_prefix('x') {
                Some(hex) => (hex, 16, 6),
                None => (num, 10, 8),
            };
            let n = digits.bytes().take(max + 1).position(|b| b == b';').ok_or(INVALID)?;
            if n == 0 || !digits.as_bytes()[..n].iter().all(|b| {
                if radix == 16 { b.is_ascii_hexdigit() } else { b.is_ascii_digit() }
            }) { return Err(INVALID); }
            let value = u32::from_str_radix(&digits[..n], radix).map_err(|_| INVALID)?;
            if bad(char::from_u32(value).ok_or(INVALID)?) { return Err(INVALID); }
            s = &digits[n + 1..];
        } else {
            s = ["lt;", "gt;", "amp;", "apos;", "quot;"]
                .into_iter().find_map(|name| s.strip_prefix(name)).ok_or(INVALID)?;
        }
    }
    Ok(())
}

fn word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn declaration(s: &str, at_first: bool) -> ResultOf<()> {
    let b = s.as_bytes();
    if b.len() < 6 || !b[2..5].eq_ignore_ascii_case(b"xml") { return Ok(()); }
    let next = s[5..].chars().next().ok_or(INVALID)?;
    if next != '?' && !ws(next) { return Ok(()); }
    if !at_first || !s.starts_with("<?xml") || !ws(next) { return Err(INVALID); }
    let mut found = false;
    for (i, part) in b.windows(8).enumerate() {
        if !part.eq_ignore_ascii_case(b"encoding") || (i > 0 && word(b[i - 1]))
            || b.get(i + 8).copied().is_some_and(word) { continue; }
        found = true;
        let Some(tail) = s[i + 8..].trim_start_matches(ws).strip_prefix('=') else { continue };
        let v = tail.trim_start_matches(ws).as_bytes();
        if v.len() >= 7 && matches!(v[0], b'\'' | b'"') && v[1..6].eq_ignore_ascii_case(b"utf-8")
            && matches!(v[6], b'\'' | b'"') { return Ok(()); }
    }
    if found { Err(-2) } else { Ok(()) }
}

struct Cursor<'a> {
    rest: &'a str,
    pos: u32,
}

impl<'a> Cursor<'a> {
    #[inline]
    fn ascii(&mut self, n: usize) {
        self.rest = &self.rest[n..];
        self.pos += n as u32;
    }

    #[inline]
    fn take(&mut self) -> ResultOf<char> {
        let c = self.rest.chars().next().ok_or(INVALID)?;
        if bad(c) { return Err(INVALID); }
        self.rest = &self.rest[c.len_utf8()..];
        self.pos += c.len_utf16() as u32;
        Ok(c)
    }

    #[inline]
    fn consumed(&self, before: &'a str) -> &'a str {
        &before[..before.len() - self.rest.len()]
    }
}

fn index<'a>(text: &'a str, remaining: usize, depth: usize, tags: &mut Vec<Span>) -> ResultOf<()> {
    let mut c = Cursor { rest: text, pos: 0 };
    if c.rest.starts_with('\u{feff}') { c.take()?; }
    let first = c.pos;
    let mut stack: Vec<(usize, &'a str)> = Vec::with_capacity(depth);
    while !c.rest.is_empty() {
        let start = c.pos;
        let before = c.rest;
        if !before.starts_with('<') {
            let mut amp = false;
            while !c.rest.is_empty() && !c.rest.starts_with('<') {
                if c.rest.starts_with("]]>") { return Err(INVALID); }
                let ch = c.take()?;
                if stack.is_empty() && !ws(ch) { return Err(INVALID); }
                amp |= ch == '&';
            }
            if amp { escapes(c.consumed(before))?; }
            continue;
        }
        let comment = before.starts_with("<!--");
        if comment || before.starts_with("<![CDATA[") {
            if !comment && stack.is_empty() { return Err(INVALID); }
            c.ascii(if comment { 4 } else { 9 });
            let body = c.rest;
            let close = if comment { "-->" } else { "]]>" };
            while !c.rest.starts_with(close) { c.take()?; }
            if comment && c.consumed(body).contains("--") { return Err(INVALID); }
            c.ascii(3);
            continue;
        }
        if before.starts_with("<?") {
            c.ascii(2);
            while !c.rest.starts_with("?>") {
                if c.pos - start >= 2048 { return Err(INVALID); }
                c.take()?;
            }
            if c.pos - start >= 2048 { return Err(INVALID); }
            c.ascii(2);
            declaration(c.consumed(before), start == first)?;
            continue;
        }
        if before.starts_with("<!") { return Err(-3); }

        c.ascii(1);
        let mut quote = '\0';
        let mut attrs = 0;
        let mut amp = false;
        loop {
            if c.pos - start > 65_536 { return Err(INVALID); }
            let ch = c.take()?;
            if ch == '<' { return Err(INVALID); }
            amp |= ch == '&';
            if quote != '\0' {
                if ch == quote { quote = '\0'; }
            } else if ch == '\'' || ch == '"' {
                quote = ch;
                attrs += 1;
                if attrs > 256 { return Err(-4); }
            } else if ch == '>' { break; }
        }
        let tag = c.consumed(before);
        if amp { escapes(tag)?; }
        let end = c.pos;
        if tag.starts_with("</") {
            let (id, name) = stack.pop().ok_or(INVALID)?;
            if tag[2..tag.len() - 1].trim_end_matches(ws) != name { return Err(INVALID); }
            tags[id][2] = start;
            tags[id][3] = end;
        } else {
            let name = tag[1..].split(|x| ws(x) || x == '/' || x == '>')
                .next().ok_or(INVALID)?;
            let units = name.encode_utf16().count();
            if units == 0 || units > 512 || (stack.is_empty() && !tags.is_empty()) {
                return Err(INVALID);
            }
            let id = tags.len();
            if id >= remaining || stack.len() >= depth { return Err(-5); }
            tags.push([start, end, end, end, attrs, units as u32]);
            if !tag.ends_with("/>") { stack.push((id, name)); }
        }
    }
    if !stack.is_empty() || tags.is_empty() || c.pos as usize > XML { return Err(INVALID); }
    Ok(())
}
