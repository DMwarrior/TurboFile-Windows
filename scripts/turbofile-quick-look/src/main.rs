// Copyright (c) Microsoft Corporation. Licensed under the MIT License.
// Build from the repository root with the x64 MSVC toolchain:
// $env:RUSTFLAGS = "-C target-feature=+crt-static -C link-arg=/Brepro"
// cargo build --locked --release --manifest-path scripts/turbofile-quick-look/Cargo.toml
// Copy the release executable to resources/turbofile/quickLook-x64.exe.
// Read-only, short-lived Windows document decoder. Only bytes cross stdin, never paths.
// Output: little-endian page count followed by JPEG (PDF) or JSON (Office/ZIP).
use quick_xml::{
    Reader,
    events::{BytesStart, Event},
};
use serde_json::{Value, json};
use std::io::{self, Cursor, Read, Write};
use windows::{
    Data::Pdf::{PdfDocument, PdfPageRenderOptions},
    Storage::Streams::{DataReader, DataWriter, InMemoryRandomAccessStream},
    Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize},
};
use zip::ZipArchive;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;

fn pdf(input: &[u8], index: u32) -> Result<(u32, Vec<u8>)> {
    // SAFETY: the helper has one MTA thread and exits immediately after rendering.
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(input)?;
    writer.StoreAsync()?.join()?;
    writer.DetachStream()?;
    stream.Seek(0)?;
    let document = PdfDocument::LoadFromStreamAsync(&stream)?.join()?;
    let page = document.GetPage(index)?;
    let size = page.Size()?;
    let scale = 1600. / size.Width.max(size.Height);
    let options = PdfPageRenderOptions::new()?;
    options.SetBitmapEncoderId(windows::Graphics::Imaging::BitmapEncoder::JpegEncoderId()?)?;
    options.SetDestinationWidth((size.Width * scale).clamp(1., 1600.) as u32)?;
    options.SetDestinationHeight((size.Height * scale).clamp(1., 1600.) as u32)?;
    let output = InMemoryRandomAccessStream::new()?;
    page.RenderWithOptionsToStreamAsync(&output, &options)?
        .join()?;
    output.Seek(0)?;
    let len = output.Size()?;
    if len == 0 || len > 20 * 1024 * 1024 {
        return Err("invalid page".into());
    }
    let reader = DataReader::CreateDataReader(&output)?;
    if reader.LoadAsync(len as u32)?.join()? != len as u32 {
        return Err("short page".into());
    }
    let mut bytes = vec![0; len as usize];
    reader.ReadBytes(&mut bytes)?;
    Ok((document.PageCount()?, bytes))
}

fn xml(zip: &mut Archive<'_>, name: &str) -> Result<String> {
    let mut text = String::new();
    let limit = 16 * 1024 * 1024;
    let entry = zip.by_name(name)?;
    if entry.size() > limit {
        return Err("XML too large".into());
    }
    entry.take(limit + 1).read_to_string(&mut text)?;
    if text.len() > limit as usize {
        return Err("XML too large".into());
    }
    Ok(text)
}

fn attr(e: &BytesStart<'_>, name: &[u8]) -> String {
    e.attributes()
        .flatten()
        .find(|a| a.key.as_ref() == name)
        .and_then(|a| a.unescape_value().ok().map(|v| v.into_owned()))
        .unwrap_or_default()
}

// Only read text runs. Never resolve external relationships, embedded objects or DTDs.
fn runs(data: &str, shared: bool) -> Result<Vec<String>> {
    let mut reader = Reader::from_str(data);
    let mut lines = vec![];
    let mut line = String::new();
    let mut text = false;
    let mut in_row = false;
    let mut length = 0;
    while lines.len() < 50000 && length < 2_000_000 {
        match reader.read_event()? {
            Event::Start(e) => match e.local_name().as_ref() {
                b"t" => text = true,
                b"tr" => in_row = true,
                _ => {}
            },
            Event::Text(t) if text => line.push_str(&t.decode()?),
            Event::CData(t) if text => line.push_str(&t.decode()?),
            Event::GeneralRef(r) if text => {
                if let Some(c) = r.resolve_char_ref()? {
                    line.push(c)
                } else if let Some(s) = quick_xml::escape::resolve_predefined_entity(&r.decode()?) {
                    line.push_str(s)
                }
            }
            Event::Empty(e) => match e.local_name().as_ref() {
                b"br" => line.push('\n'),
                b"tab" => line.push('\t'),
                b"si" if shared => lines.push(String::new()),
                _ => {}
            },
            Event::End(e) => match e.local_name().as_ref() {
                b"t" => text = false,
                b"tc" => line.push('\t'),
                b"tr" | b"p" | b"si"
                    if (shared && e.local_name().as_ref() == b"si")
                        || (!shared && (!in_row || e.local_name().as_ref() == b"tr")) =>
                {
                    in_row = false;
                    length += line.len();
                    lines.push(std::mem::take(&mut line));
                }
                _ => {}
            },
            Event::DocType(_) => return Err("DTD".into()),
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(lines)
}

// Keep the Word structure for Quick Look. Only emit inert text and a fixed set of
// formatting properties. Never open external relationships or embedded objects.
fn word_attr(e: &BytesStart<'_>, key: &[u8]) -> String {
    e.attributes()
        .flatten()
        .find(|a| a.key.local_name().as_ref() == key)
        .and_then(|a| a.unescape_value().ok().map(|s| s.into_owned()))
        .unwrap_or_default()
}

fn heading_level(name: &str) -> Option<u8> {
    let normalized = name.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "title" | "标题" => Some(1),
        _ => normalized
            .strip_prefix("heading")
            .or_else(|| normalized.strip_prefix("标题"))
            .and_then(|n| n.trim().parse::<u8>().ok())
            .filter(|n| (1..=9).contains(n)),
    }
}

fn word_headings(styles: &str) -> Result<std::collections::HashMap<String, u8>> {
    let mut reader = Reader::from_str(styles);
    let mut levels = std::collections::HashMap::new();
    let mut id = String::new();
    loop {
        match reader.read_event()? {
            Event::Start(e) if e.local_name().as_ref() == b"style" => {
                id = word_attr(&e, b"styleId");
            }
            Event::Empty(e) | Event::Start(e) if !id.is_empty() => {
                let value = word_attr(&e, b"val");
                let level = match e.local_name().as_ref() {
                    b"name" => heading_level(&value),
                    b"outlineLvl" => value.parse::<u8>().ok().filter(|n| *n < 9).map(|n| n + 1),
                    _ => None,
                };
                if let Some(level) = level {
                    levels.insert(id.clone(), level);
                }
            }
            Event::End(e) if e.local_name().as_ref() == b"style" => id.clear(),
            Event::DocType(_) => return Err("DTD".into()),
            Event::Eof => return Ok(levels),
            _ => {}
        }
    }
}

fn word_document(data: &str, styles: &str) -> Result<Value> {
    let headings = word_headings(styles)?;
    let mut reader = Reader::from_str(data);
    reader.config_mut().expand_empty_elements = true;
    let mut blocks = Vec::new();
    let mut spans = Vec::new();
    let mut text = String::new();
    let (mut bold, mut italic, mut underline) = (false, false, false);
    let (mut in_text, mut in_run, mut in_paragraph) = (false, false, false);
    let (mut heading, mut list, mut depth) = (0u8, false, 0u8);
    let (mut length, mut nodes) = (0usize, 0usize);
    let mut truncated = false;
    loop {
        if length >= 2_000_000 || nodes >= 100_000 || blocks.len() >= 50_000 {
            truncated = true;
            break;
        }
        match reader.read_event()? {
            Event::Start(e) => {
                let val = || word_attr(&e, b"val");
                let enabled = || !matches!(val().as_str(), "false" | "off" | "none" | "0");
                match e.local_name().as_ref() {
                    b"p" => {
                        (heading, list, depth) = (0, false, 0);
                        in_paragraph = true;
                    }
                    b"pStyle" => {
                        let id = val();
                        heading = headings
                            .get(&id)
                            .copied()
                            .or_else(|| heading_level(&id))
                            .unwrap_or(0);
                    }
                    b"outlineLvl" => {
                        heading = val()
                            .parse::<u8>()
                            .ok()
                            .filter(|n| *n < 9)
                            .map_or(0, |n| n + 1)
                    }
                    b"numId" => list = val().parse::<u32>().is_ok_and(|n| n > 0),
                    b"ilvl" => depth = val().parse::<u8>().unwrap_or(0).min(8),
                    b"r" => {
                        (bold, italic, underline) = (false, false, false);
                        in_run = true;
                    }
                    b"b" if in_run => bold = enabled(),
                    b"i" if in_run => italic = enabled(),
                    b"u" if in_run => underline = enabled(),
                    b"t" => in_text = true,
                    b"tab" if in_run => text.push('\t'),
                    b"br" | b"cr" if in_run => text.push('\n'),
                    b"tbl" => blocks.push(json!({"kind":"table"})),
                    b"tr" => blocks.push(json!({"kind":"row"})),
                    b"tc" => blocks.push(json!({"kind":"cell"})),
                    _ => {}
                }
            }
            Event::Text(t) if in_text => text.push_str(&t.decode()?),
            Event::CData(t) if in_text => text.push_str(&t.decode()?),
            Event::GeneralRef(r) if in_text => {
                if let Some(c) = r.resolve_char_ref()? {
                    text.push(c)
                } else if let Some(s) = quick_xml::escape::resolve_predefined_entity(&r.decode()?) {
                    text.push_str(s)
                }
            }
            Event::End(e) => {
                match e.local_name().as_ref() {
                    b"t" => in_text = false,
                    b"r" => {
                        in_run = false;
                        if in_paragraph && !text.is_empty() {
                            length += text.len();
                            nodes += 1;
                            spans.push(json!({"text":text,"bold":bold,"italic":italic,"underline":underline}));
                        }
                        text.clear();
                    }
                    b"p" => {
                        in_paragraph = false;
                        blocks.push(json!({"kind":"paragraph","heading":heading,"list":list,"depth":depth,"spans":spans}));
                        spans.clear();
                    }
                    b"tbl" => blocks.push(json!({"kind":"endTable"})),
                    _ => {}
                }
            }
            Event::DocType(_) => return Err("DTD".into()),
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(json!({"blocks":blocks,"truncated":truncated}))
}

// Office stores tab/slide order separately from the numbered XML parts.
fn parts(zip: &mut Archive<'_>, slides: bool) -> Result<Vec<(String, String)>> {
    let (base, file, folder, tag) = if slides {
        ("ppt", "presentation", "slides/", "sldId")
    } else {
        ("xl", "workbook", "worksheets/", "sheet")
    };
    let mut paths = std::collections::HashMap::new();
    let rels = xml(zip, &format!("{base}/_rels/{file}.xml.rels"))?;
    let mut r = Reader::from_str(&rels);
    loop {
        match r.read_event()? {
            Event::Start(e) | Event::Empty(e) if e.local_name().as_ref() == b"Relationship" => {
                let target = attr(&e, b"Target");
                let target = target.strip_prefix(&format!("/{base}/")).unwrap_or(&target);
                if target.starts_with(folder)
                    && target.len() < 512
                    && !target.contains("..")
                    && attr(&e, b"TargetMode") != "External"
                {
                    paths.insert(attr(&e, b"Id"), format!("{base}/{target}"));
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    let data = xml(zip, &format!("{base}/{file}.xml"))?;
    let mut result = vec![];
    let mut r = Reader::from_str(&data);
    while result.len() < 512 {
        match r.read_event()? {
            Event::Start(e) | Event::Empty(e) if e.local_name().as_ref() == tag.as_bytes() => {
                if let Some(path) = paths.get(&attr(&e, b"r:id")) {
                    result.push((attr(&e, b"name"), path.clone()));
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(result)
}

fn sheet(data: &str, strings: &[String]) -> Result<Value> {
    let mut reader = Reader::from_str(data);
    reader.config_mut().expand_empty_elements = true;
    let mut rows = vec![];
    let mut numbers = Vec::<u32>::new();
    let mut row = Vec::<String>::new();
    let mut value = String::new();
    let mut kind = String::new();
    let mut col = 0usize;
    let mut reading = false;
    let mut bytes = 0;
    let mut truncated = false;
    loop {
        match reader.read_event()? {
            Event::Start(e) => match e.local_name().as_ref() {
                b"row" => numbers.push(attr(&e, b"r").parse().unwrap_or(numbers.len() as u32 + 1)),
                b"c" => {
                    value.clear();
                    kind = attr(&e, b"t");
                    col = attr(&e, b"r")
                        .bytes()
                        .take_while(u8::is_ascii_uppercase)
                        .fold(0usize, |n, b| n.min(100) * 26 + usize::from(b - b'A' + 1));
                    if col == 0 {
                        col = row.len() + 1;
                    }
                }
                b"v" | b"t" => reading = true,
                _ => {}
            },
            Event::Text(t) if reading => value.push_str(&t.decode()?),
            Event::GeneralRef(r) if reading => {
                if let Some(c) = r.resolve_char_ref()? {
                    value.push(c)
                } else if let Some(s) = quick_xml::escape::resolve_predefined_entity(&r.decode()?) {
                    value.push_str(s)
                }
            }
            Event::End(e) => match e.local_name().as_ref() {
                b"v" | b"t" => reading = false,
                b"c" if (1..=64).contains(&col) => {
                    let v = match kind.as_str() {
                        "s" => value
                            .parse::<usize>()
                            .ok()
                            .and_then(|i| strings.get(i))
                            .map(String::as_str)
                            .unwrap_or("…"),
                        "b" if value == "1" => "TRUE",
                        "b" => "FALSE",
                        _ => &value,
                    };
                    bytes += v.len();
                    if bytes > 1_000_000 {
                        truncated = true;
                        break;
                    }
                    if row.len() < col {
                        row.resize(col, String::new());
                    }
                    row[col - 1] = v.to_owned();
                }
                b"c" => truncated = true,
                b"row" => {
                    rows.push(std::mem::take(&mut row));
                    if rows.len() >= 500 {
                        truncated = true;
                        break;
                    }
                }
                _ => {}
            },
            Event::Eof => break,
            Event::DocType(_) => return Err("DTD".into()),
            _ => {}
        }
    }
    Ok(json!({"rows":rows,"numbers":numbers,"truncated":truncated}))
}

fn decode(input: &[u8], kind: &str, index: usize) -> Result<(u32, Vec<u8>)> {
    if kind == "pdf" {
        return pdf(input, index.try_into()?);
    }
    let mut zip = ZipArchive::new(Cursor::new(input))?;
    let (count, data) = match kind {
        "zip" => {
            let names: Vec<_> = zip
                .file_names()
                .take(300)
                .map(|s| s.chars().take(512).collect::<String>())
                .collect();
            (1, json!({"lines":names,"truncated":zip.len()>300}))
        }
        "docx" => {
            let styles = xml(&mut zip, "word/styles.xml").unwrap_or_default();
            (
                1,
                word_document(&xml(&mut zip, "word/document.xml")?, &styles)?,
            )
        }
        "pptx" => {
            let slides = parts(&mut zip, true)?;
            let (_, path) = slides.get(index).ok_or("no slide")?;
            let lines = runs(&xml(&mut zip, path)?, false)?;
            (slides.len(), json!({"lines":lines}))
        }
        "xlsx" => {
            let names = parts(&mut zip, false)?;
            let (_, path) = names.get(index).ok_or("no sheet")?;
            let strings = if zip.index_for_name("xl/sharedStrings.xml").is_some() {
                runs(&xml(&mut zip, "xl/sharedStrings.xml")?, true)?
            } else {
                vec![]
            };
            let mut data = sheet(&xml(&mut zip, path)?, &strings)?;
            data["sheets"] = json!(names.iter().map(|(name, _)| name).collect::<Vec<_>>());
            (names.len(), data)
        }
        _ => return Err("unknown format".into()),
    };
    Ok((count.try_into()?, serde_json::to_vec(&data)?))
}

fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let kind = args.next().ok_or("format")?;
    let page = args.next().ok_or("page")?.parse()?;
    let mut input = vec![];
    io::stdin()
        .take(64 * 1024 * 1024 + 1)
        .read_to_end(&mut input)?;
    if input.len() > 64 * 1024 * 1024 {
        return Err("too large".into());
    }
    let (count, bytes) = decode(&input, &kind, page)?;
    let mut out = io::stdout().lock();
    out.write_all(&count.to_le_bytes())?;
    out.write_all(&bytes)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn office_runs_preserve_unicode_and_ignore_embedded_code() {
        let lines = runs(r#"<w:p><w:r><w:t>中文 &amp; </w:t></w:r><w:instrText>ignored</w:instrText><w:r><w:t>text</w:t></w:r></w:p>"#,false).unwrap();
        assert_eq!(lines, ["中文 & text"]);
        assert!(runs("<!DOCTYPE test><p/>", false).is_err());
    }

    #[test]
    fn sheet_keeps_row_numbers_and_empty_columns_without_expanding_sparse_ranges() {
        let result = sheet(
            r#"<row r="999"><c r="C999" t="s"><v>0</v></c><c r="XFD999"><v>9</v></c></row>"#,
            &["茶籽".to_owned()],
        )
        .unwrap();
        assert_eq!(result["numbers"], json!([999]));
        assert_eq!(result["rows"], json!([["", "", "茶籽"]]));
        assert_eq!(result["truncated"], true);
    }

    #[test]
    fn word_structure_and_whitespace() {
        let styles = r#"<w:style w:styleId="2"><w:name w:val="heading 1"/></w:style>"#;
        let doc = word_document(r#"<w:p><w:pPr><w:pStyle w:val="2"/></w:pPr><w:r><w:t>标题</w:t></w:r></w:p><w:p/><w:p><w:numId w:val="0"/><w:r><w:b/><w:t>A &amp; B</w:t></w:r></w:p><w:p><w:numId w:val="1"/><w:ilvl w:val="1"/></w:p>"#,styles).unwrap();
        let blocks = doc["blocks"].as_array().unwrap();
        assert_eq!(blocks[0]["heading"], 1);
        assert_eq!(blocks[1]["spans"], json!([]));
        assert_eq!(blocks[2]["list"], false);
        assert_eq!(blocks[2]["spans"][0]["bold"], true);
        assert_eq!(blocks[2]["spans"][0]["text"], "A & B");
        assert_eq!(blocks[3]["list"], true);
        assert_eq!(blocks[3]["depth"], 1);
        assert!(word_document("<!DOCTYPE test><p/>", "").is_err());
    }

    #[test]
    fn malformed_archive_cannot_be_previewed() {
        assert!(decode(b"not a document", "docx", 0).is_err());
    }
}
