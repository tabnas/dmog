//! The documentation site, built from `docs/` and checked: its links and
//! anchors, the examples each page runs, and the reference pages the
//! binary writes. `DMOG_SITE_OUT=DIR` writes the site into `DIR`;
//! `docs/contributing/site.md` says how the build works.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

const HOMEPAGE: &str = env!("CARGO_PKG_HOMEPAGE");
const REPOSITORY: &str = env!("CARGO_PKG_REPOSITORY");
const VERSION: &str = env!("CARGO_PKG_VERSION");
const TAGLINE: &str = "Translate a document between data formats, and run alchemy programs over it";

struct Section {
    dir: &'static str,
    label: &'static str,
    /// Empty for a section listed flat; otherwise each listed page names
    /// one of these in its front matter.
    groups: &'static [Group],
}

struct Group {
    name: &'static str,
    blurb: &'static str,
}

const SECTIONS: [Section; 4] = [
    Section {
        dir: "tutorials",
        label: "Tutorials",
        groups: &[],
    },
    Section {
        dir: "how-to",
        label: "How-to guides",
        groups: &[
            Group {
                name: "Setting up",
                blurb: "Install dmog, in whichever runtime you already use.",
            },
            Group {
                name: "Translating documents",
                blurb: "Write a document of one format in another: all of it or part of \
                        it, reshaped on the way, and documents that cannot be streamed.",
            },
            Group {
                name: "Running programs",
                blurb: "Check, format and explain an alchemy program, and run it over a \
                        document.",
            },
            Group {
                name: "Scripting",
                blurb: "Use dmog from a script: read its failures and its exit statuses.",
            },
            Group {
                name: "Using the libraries",
                blurb: "Call dmog from a program of your own, in TypeScript, Go, or Rust.",
            },
        ],
    },
    Section {
        dir: "reference",
        label: "Reference",
        groups: &[],
    },
    Section {
        dir: "explanation",
        label: "Explanation",
        groups: &[],
    },
];

const FRONT_MATTER_KEYS: [&str; 4] = ["title", "description", "order", "group"];

struct Page {
    /// Where it is published, as `how-to/install.html`.
    path: String,
    title: String,
    description: String,
    /// Its place in its section's list; 0 for a page in no list.
    order: i64,
    section: Option<usize>,
    group: Option<usize>,
    markdown: String,
    /// True for a page whose Markdown the build writes from the binary.
    generated: bool,
    /// The repository file it comes from, for the footer's link.
    origin: String,
    body: String,
    headings: Vec<Heading>,
}

struct Heading {
    level: u8,
    id: String,
    text: String,
}

impl Page {
    fn is_index(&self) -> bool {
        self.path.ends_with("/index.html")
    }
}

struct Site {
    pages: Vec<Page>,
    files: BTreeMap<String, Vec<u8>>,
}

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn sources() -> PathBuf {
    root().join("docs")
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn binary() -> &'static str {
    env!("CARGO_BIN_EXE_dmog")
}

fn site() -> &'static Site {
    static SITE: OnceLock<Site> = OnceLock::new();
    SITE.get_or_init(build)
}

fn build() -> Site {
    let mut pages = markdown_pages();
    pages.push(formats_page());
    for page in &mut pages {
        page.body = markdown_html(&page.markdown);
    }
    list_sections(&mut pages);
    for page in &mut pages {
        let (body, headings) = anchor_headings(&page.body);
        page.body = wrap_tables(&body);
        page.headings = headings;
    }
    let layout = read(&sources().join("layout.html"));
    let mut files = BTreeMap::new();
    for page in &pages {
        files.insert(
            page.path.clone(),
            render(&layout, page, &pages).into_bytes(),
        );
        files.insert(twin_path(page), twin(page, &pages).into_bytes());
    }
    for name in ["style.css", "CNAME", "favicon.svg"] {
        let bytes = std::fs::read(sources().join(name)).unwrap();
        files.insert(name.to_string(), bytes);
    }
    for entry in std::fs::read_dir(sources().join("fonts")).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        files.insert(format!("fonts/{name}"), std::fs::read(&path).unwrap());
    }
    for (name, bytes) in example_files() {
        files.insert(format!("examples/{name}"), bytes);
    }
    files.insert("llms.txt".into(), llms(&pages).into_bytes());
    files.insert("sitemap.xml".into(), sitemap(&pages).into_bytes());
    Site { pages, files }
}

/// The files under `examples/`, which the pages' examples read and a
/// reader can download.
fn example_files() -> Vec<(String, Vec<u8>)> {
    let mut paths: Vec<PathBuf> = std::fs::read_dir(root().join("examples"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.is_file())
        .collect();
    paths.sort();
    paths
        .into_iter()
        .map(|path| {
            let name = path.file_name().unwrap().to_string_lossy().to_string();
            (name, std::fs::read(&path).unwrap())
        })
        .collect()
}

fn markdown_pages() -> Vec<Page> {
    let mut dirs: Vec<(&str, Option<usize>)> = vec![("", None)];
    dirs.extend(SECTIONS.iter().enumerate().map(|(i, s)| (s.dir, Some(i))));
    let mut pages = Vec::new();
    for (dir, section) in dirs {
        let mut names: Vec<String> = std::fs::read_dir(sources().join(dir))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".md"))
            .collect();
        names.sort();
        for name in names {
            let origin = match dir {
                "" => format!("docs/{name}"),
                dir => format!("docs/{dir}/{name}"),
            };
            let (meta, markdown) = front_matter(&read(&root().join(&origin)), &origin);
            let stem = name.trim_end_matches(".md");
            let path = match dir {
                "" => format!("{stem}.html"),
                dir => format!("{dir}/{stem}.html"),
            };
            let field = |key: &str| {
                meta.get(key)
                    .cloned()
                    .unwrap_or_else(|| panic!("{origin}: no {key} in its front matter"))
            };
            let listed = section.is_some() && stem != "index";
            let order = match (listed, meta.get("order")) {
                (true, Some(order)) => order
                    .parse()
                    .unwrap_or_else(|_| panic!("{origin}: order {order:?} is not a number")),
                (true, None) => panic!("{origin}: no order in its front matter"),
                (false, Some(_)) => panic!("{origin}: only a listed page takes an order"),
                (false, None) => 0,
            };
            let group = match (listed, meta.get("group")) {
                (true, Some(name)) => {
                    let section = &SECTIONS[section.unwrap()];
                    Some(
                        section
                            .groups
                            .iter()
                            .position(|g| g.name == name)
                            .unwrap_or_else(|| {
                                panic!(
                                    "{origin}: group {name:?} is not a group of {}",
                                    section.label
                                )
                            }),
                    )
                }
                (true, None) => {
                    let section = &SECTIONS[section.unwrap()];
                    assert!(
                        section.groups.is_empty(),
                        "{origin}: no group, and {} lists its pages by group",
                        section.label
                    );
                    None
                }
                (false, Some(_)) => panic!("{origin}: only a listed page takes a group"),
                (false, None) => None,
            };
            pages.push(Page {
                path,
                title: field("title"),
                description: field("description"),
                order,
                section,
                group,
                markdown,
                generated: false,
                origin,
                body: String::new(),
                headings: Vec::new(),
            });
        }
    }
    for section in &SECTIONS {
        let index = format!("{}/index.html", section.dir);
        assert!(
            pages.iter().any(|p| p.path == index),
            "docs/{}/index.md is missing",
            section.dir
        );
    }
    pages
}

fn front_matter(text: &str, origin: &str) -> (BTreeMap<String, String>, String) {
    let text = text.replace("\r\n", "\n");
    let rest = text
        .strip_prefix("---\n")
        .unwrap_or_else(|| panic!("{origin} does not start with front matter"));
    let (head, body) = rest
        .split_once("\n---\n")
        .unwrap_or_else(|| panic!("{origin}: its front matter does not end"));
    let mut meta = BTreeMap::new();
    for line in head.lines() {
        let (key, value) = line
            .split_once(':')
            .unwrap_or_else(|| panic!("{origin}: {line:?} is not key: value"));
        assert!(
            FRONT_MATTER_KEYS.contains(&key),
            "{origin}: unknown front matter key {key}"
        );
        meta.insert(key.to_string(), value.trim().to_string());
    }
    (meta, body.trim_start().to_string())
}

/// What `dmog formats` prints, parsed.
fn formats() -> Vec<serde_json::Value> {
    let out = Command::new(binary()).arg("formats").output().unwrap();
    assert!(out.status.success(), "dmog formats failed");
    match serde_json::from_slice(&out.stdout).unwrap() {
        serde_json::Value::Array(items) => items,
        other => panic!("dmog formats printed {other}"),
    }
}

/// The formats reference, written from what `dmog formats` prints.
fn formats_page() -> Page {
    let text = |v: &serde_json::Value| match v {
        serde_json::Value::Null => "none".to_string(),
        serde_json::Value::String(s) if s.is_empty() => "none".to_string(),
        serde_json::Value::String(s) => format!("`{s}`"),
        serde_json::Value::Array(items) => items
            .iter()
            .map(|i| format!("`{}`", i.as_str().unwrap()))
            .collect::<Vec<_>>()
            .join(", "),
        other => format!("`{other}`"),
    };
    let formats = formats();
    let mut md = String::from(
        "The formats `dmog translate` reads and writes, as `dmog formats` prints them. \
         Each format's identifier is what `--from` and `--to` take.\n\n\
         | Format | Reads as | Writes from | Root | Schema | Streams |\n\
         |---|---|---|---|---|---|\n",
    );
    for f in &formats {
        let id = f["id"].as_str().unwrap();
        md.push_str(&format!(
            "| [`{id}`](#{id}) | {} | {} | {} | {} | {} |\n",
            text(&f["reads"]),
            text(&f["writes"]),
            text(&f["root"]),
            text(&f["schema"]),
            if f["whole"].is_null() { "yes" } else { "no" },
        ));
    }
    md.push_str(
        "\nThe columns, and each format's section, give the fields of `dmog formats`:\n\n\
         - **Reads as** (`reads`) is the shapes the format's documents are read in: \
         `tree`, `records`, or both, in order of preference.\n\
         - **Writes from** (`writes`) is the shape its render writes from.\n\
         - **Root** (`root`) is the value its render needs at the root of a tree: \
         `object`, `array` or `any`. A document whose root is another value is \
         wrapped under `--key`.\n\
         - **Schema** (`schema`) names the tree a format writes when it writes only its \
         own documents' tree, and the tree its documents read as.\n\
         - **Streams** is `no` where `whole` gives the reason the format's documents are \
         read whole.\n\n",
    );
    for f in &formats {
        let id = f["id"].as_str().unwrap();
        md.push_str(&format!("## {id}\n\n"));
        md.push_str(&format!(
            "| Field | Value |\n|---|---|\n\
             | Reads as | {} |\n| Writes from | {} |\n| Root | {} |\n| Schema | {} |\n\
             | Transducer part | {} |\n| Lift | {} |\n| Embedding | {} |\n| Render | {} |\n\n",
            text(&f["reads"]),
            text(&f["writes"]),
            text(&f["root"]),
            text(&f["schema"]),
            text(&f["transduce"]),
            text(&f["lift"]),
            text(&f["embed"]),
            text(&f["render"]),
        ));
        if let Some(whole) = f["whole"].as_str() {
            md.push_str(&format!("Read whole: {whole}\n\n"));
        }
        md.push_str("What a document written as this format does not keep:\n\n");
        for loss in f["loss"].as_array().unwrap() {
            md.push_str(&format!("- {}\n", loss.as_str().unwrap()));
        }
        md.push('\n');
    }
    Page {
        path: "reference/formats.html".into(),
        title: "Formats".into(),
        description: "Every format dmog reads and writes, with the shapes, the parts and \
                      the losses of each."
            .into(),
        order: 20,
        section: Some(2),
        group: None,
        markdown: md,
        generated: true,
        origin: "rs/src/translate.rs".into(),
        body: String::new(),
        headings: Vec::new(),
    }
}

fn markdown_html(markdown: &str) -> String {
    let markdown = fill(&strip_directives(markdown));
    command_boxes(&tabnas_markdown::to_html(
        &markdown,
        &tabnas_markdown::DEFAULT_OPTIONS,
    ))
}

fn fill(markdown: &str) -> String {
    markdown
        .replace("{{version}}", VERSION)
        .replace("{{tagline}}", TAGLINE)
}

/// The Markdown without its `<!-- test: ... -->` lines, which only the
/// tests read.
fn strip_directives(markdown: &str) -> String {
    let mut out = String::new();
    for line in markdown.lines() {
        if directive_of(line).is_none() {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

/// The directive a line carries, `skip because`, when it is a
/// `<!-- test: skip because -->` comment.
fn directive_of(line: &str) -> Option<&str> {
    line.trim()
        .strip_prefix("<!-- test:")?
        .strip_suffix("-->")
        .map(str::trim)
}

/// Each span of `html` from `open` to the end of the next `close` after
/// it, replaced by `f` of the span.
fn replace_spans(html: &str, open: &str, close: &str, f: impl Fn(&str) -> String) -> String {
    let mut out = String::new();
    let mut rest = html;
    while let Some(at) = rest.find(open) {
        let Some(len) = rest[at..].find(close) else {
            break;
        };
        let end = at + len + close.len();
        out.push_str(&rest[..at]);
        out.push_str(&f(&rest[at..end]));
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

/// Each block of commands a reader types in a box the layout's script
/// gives a copy button.
fn command_boxes(html: &str) -> String {
    let mut out = html.to_string();
    for lang in ["sh", "console", "powershell"] {
        out = replace_spans(
            &out,
            &format!("<pre><code class=\"language-{lang}\">"),
            "</code></pre>",
            |block| format!("<div class=\"code-box\">{block}</div>"),
        );
    }
    out
}

fn wrap_tables(html: &str) -> String {
    replace_spans(html, "<table>", "</table>", |table| {
        format!("<div class=\"table-wrap\">{table}</div>")
    })
}

fn strip_tags(html: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for c in html.chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    out
}

fn list_sections(pages: &mut [Page]) {
    for i in 0..SECTIONS.len() {
        let list = list_html(pages, i);
        let index = pages
            .iter_mut()
            .find(|p| p.section == Some(i) && p.is_index())
            .unwrap();
        index.body.push_str(&list);
    }
}

fn list_html(pages: &[Page], section: usize) -> String {
    let groups = SECTIONS[section].groups;
    let members = members(pages, section);
    let mut out = String::new();
    if members.is_empty() {
        return out;
    }
    if groups.is_empty() {
        out.push_str("<ul class=\"list\">\n");
        for &page in &members {
            out.push_str(&row(page));
        }
        out.push_str("</ul>\n");
    }
    for (g, group) in groups.iter().enumerate() {
        out.push_str(&format!(
            "<h2>{}</h2>\n<p class=\"group-blurb\">{}</p>\n<ul class=\"list\">\n",
            escape(group.name),
            escape(group.blurb)
        ));
        for &page in members.iter().filter(|p| p.group == Some(g)) {
            out.push_str(&row(page));
        }
        out.push_str("</ul>\n");
    }
    out
}

fn row(page: &Page) -> String {
    format!(
        "<li><a class=\"row\" href=\"{}\"><span class=\"row-title\">{}</span>\
         <span class=\"row-desc\">{}</span></a></li>\n",
        href(&page.path),
        escape(&page.title),
        escape(&page.description)
    )
}

fn members(pages: &[Page], section: usize) -> Vec<&Page> {
    let mut members: Vec<&Page> = pages
        .iter()
        .filter(|p| p.section == Some(section) && !p.is_index())
        .collect();
    members.sort_by(|a, b| (a.group, a.order, &a.title).cmp(&(b.group, b.order, &b.title)));
    members
}

fn render(layout: &str, page: &Page, pages: &[Page]) -> String {
    let depth = page.path.matches('/').count();
    // The 404 page is served for a missing path at any depth.
    let root = if page.path == "404.html" {
        "/".to_string()
    } else {
        "../".repeat(depth)
    };
    let home = page.path == "index.html";
    let head = match page.section {
        Some(_) => format!(
            "<h1>{}</h1>\n<p class=\"lede\">{}</p>\n",
            escape(&page.title),
            escape(&page.description)
        ),
        None if home => String::new(),
        None => format!("<h1>{}</h1>\n", escape(&page.title)),
    };
    let source = format!("{REPOSITORY}/blob/main/{}", page.origin);
    let (nav, toc, toc_inline, pager, describes) = match page.section {
        Some(_) => {
            let items = toc_items(page);
            let edit = match page.generated {
                false => format!("<a href=\"{source}\">Edit this page</a>"),
                true => format!(
                    "Written from <code>dmog formats</code>, in <a href=\"{source}\"><code>{}</code></a>",
                    page.origin
                ),
            };
            (
                nav(page, pages),
                items
                    .as_ref()
                    .map(|items| {
                        format!(
                            "<nav class=\"toc\" aria-label=\"On this page\">\n\
                             <p class=\"toc-head\">On this page</p>\n{items}</nav>\n"
                        )
                    })
                    .unwrap_or_default(),
                items
                    .map(|items| {
                        format!(
                            "<nav class=\"toc-inline\" aria-label=\"On this page\">\n<details>\n\
                             <summary>On this page</summary>\n{items}</details>\n</nav>\n"
                        )
                    })
                    .unwrap_or_default(),
                pager(page, pages),
                format!(
                    "<p class=\"describes\">This page describes dmog {VERSION}. {edit} · \
                     <a href=\"/{}\">This page as Markdown</a></p>\n",
                    twin_path(page)
                ),
            )
        }
        None => Default::default(),
    };
    let head_title = if home {
        format!("dmog: {}", page.title)
    } else {
        format!("{} · dmog", page.title)
    };
    let body_class = match page.section {
        Some(s) => format!("doc section-{}", SECTIONS[s].dir),
        None if home => "home".to_string(),
        None => "plain".to_string(),
    };
    let html = layout
        .replace("{{head_title}}", &escape(&head_title))
        .replace("{{description}}", &escape(&page.description))
        .replace("{{canonical}}", &url(&page.path))
        .replace("{{twin}}", &format!("/{}", twin_path(page)))
        .replace("{{body_class}}", &body_class)
        .replace("{{sections}}", &sections(page, pages))
        .replace("{{page_head}}", &head)
        .replace("{{toc_inline}}", &toc_inline)
        .replace("{{nav}}", &nav)
        .replace("{{toc}}", &toc)
        .replace("{{pager}}", &pager)
        .replace("{{describes}}", &describes)
        .replace("{{version}}", VERSION)
        .replace("{{tagline}}", &escape(TAGLINE))
        .replace("{{source}}", &source)
        .replace("{{root}}", "/");
    assert!(
        !html.replace("{{content}}", "").contains("{{"),
        "layout.html names a value the build does not fill"
    );
    relative(&html.replace("{{content}}", &page.body), &root)
}

fn sections(page: &Page, pages: &[Page]) -> String {
    let mut out = String::new();
    for (i, section) in SECTIONS.iter().enumerate() {
        let index = format!("{}/index.html", section.dir);
        let current = match (page.section == Some(i), page.path == index) {
            (true, true) => " aria-current=\"page\"",
            (true, false) => " aria-current=\"true\"",
            (false, _) => "",
        };
        out.push_str(&format!(
            "<a class=\"nav-link\" href=\"{}\"{current}>{}</a>\n",
            href(&index),
            section.label
        ));
        if page.section != Some(i) || members(pages, i).is_empty() {
            continue;
        }
        out.push_str(&format!(
            "<ul class=\"menu-pages\" aria-label=\"{}\">\n",
            section.label
        ));
        for member in members(pages, i) {
            out.push_str(&format!(
                "<li><a href=\"{}\"{}>{}</a></li>\n",
                href(&member.path),
                if member.path == page.path {
                    " aria-current=\"page\""
                } else {
                    ""
                },
                escape(&member.title)
            ));
        }
        out.push_str("<li class=\"menu-all\"><a href=\"#site-pages\">Every page</a></li>\n</ul>\n");
    }
    out
}

fn nav(page: &Page, pages: &[Page]) -> String {
    let current = |path: &str| {
        if path == page.path {
            " aria-current=\"page\""
        } else {
            ""
        }
    };
    let link = |member: &Page| {
        format!(
            "<li><a class=\"side-link\" href=\"{}\"{}>{}</a></li>\n",
            href(&member.path),
            current(&member.path),
            escape(&member.title)
        )
    };
    let mut out =
        String::from("<nav class=\"sidebar\" id=\"site-pages\" aria-label=\"Documentation\">\n");
    for (i, section) in SECTIONS.iter().enumerate() {
        let index = format!("{}/index.html", section.dir);
        out.push_str(&format!(
            "<div class=\"group\">\n<p class=\"group-head\"><a href=\"{}\"{}>{}</a></p>\n",
            href(&index),
            current(&index),
            section.label
        ));
        let members = members(pages, i);
        if section.groups.is_empty() && !members.is_empty() {
            out.push_str("<ul>\n");
            for &member in &members {
                out.push_str(&link(member));
            }
            out.push_str("</ul>\n");
        }
        for (g, group) in section.groups.iter().enumerate() {
            out.push_str(&format!(
                "<p class=\"subgroup\">{}</p>\n<ul>\n",
                escape(group.name)
            ));
            for &member in members.iter().filter(|p| p.group == Some(g)) {
                out.push_str(&link(member));
            }
            out.push_str("</ul>\n");
        }
        out.push_str("</div>\n");
    }
    out.push_str("</nav>\n");
    out
}

/// A page's h2 and h3 headings as links, or its h2 headings alone where
/// both would make a list longer than a screen.
fn toc_items(page: &Page) -> Option<String> {
    if page.headings.len() < 2 {
        return None;
    }
    let deep = page.headings.len() <= 24;
    let mut out = String::from("<ul>\n");
    for heading in page.headings.iter().filter(|h| deep || h.level == 2) {
        out.push_str(&format!(
            "<li{}><a href=\"#{}\">{}</a></li>\n",
            if heading.level == 3 {
                " class=\"sub\""
            } else {
                ""
            },
            heading.id,
            heading.text
        ));
    }
    out.push_str("</ul>\n");
    Some(out)
}

fn pager(page: &Page, pages: &[Page]) -> String {
    let Some(section) = page.section else {
        return String::new();
    };
    let index = pages
        .iter()
        .find(|p| p.section == Some(section) && p.is_index())
        .unwrap();
    let mut sequence = vec![index];
    sequence.extend(members(pages, section));
    if sequence.len() == 1 {
        return String::new();
    }
    let at = sequence.iter().position(|p| p.path == page.path).unwrap();
    let link = |p: &Page, class: &str, label: &str| {
        format!(
            "<a class=\"pg {class}\" href=\"{}\"><span>{label}</span>{}</a>",
            href(&p.path),
            escape(&p.title)
        )
    };
    let prev = match at {
        0 => "<span></span>".to_string(),
        at => link(sequence[at - 1], "prev", "← Previous"),
    };
    let next = match sequence.get(at + 1) {
        Some(p) => link(p, "next", "Next →"),
        None => "<span></span>".to_string(),
    };
    format!("<nav class=\"pager\" aria-label=\"Previous and next\">\n{prev}\n{next}\n</nav>\n")
}

/// Links from the site's root made relative to a page `root` above it,
/// so the site reads the same from a directory on disk as from its domain.
fn relative(html: &str, root: &str) -> String {
    let mut out = html.to_string();
    for attr in ["href", "src"] {
        let open = format!("{attr}=\"/");
        let mut done = String::new();
        let mut rest = out.as_str();
        while let Some(at) = rest.find(&open) {
            let after = &rest[at + open.len()..];
            // A protocol-relative `//host` link is left alone.
            if after.starts_with('/') {
                done.push_str(&rest[..at + open.len()]);
                rest = after;
                continue;
            }
            let end = after.find('"').unwrap();
            let target = format!("{root}{}", &after[..end]);
            // An empty link would name the address the page was opened at,
            // which may be `/index.html`.
            let target = if target.is_empty() || target.starts_with('#') {
                format!("./{target}")
            } else {
                target
            };
            done.push_str(&rest[..at]);
            done.push_str(&format!("{attr}=\"{target}\""));
            rest = &after[end + 1..];
        }
        done.push_str(rest);
        out = done;
    }
    out
}

/// Every `<h2>` to `<h4>` given an `id` and a link to itself, and the h2
/// and h3 headings listed for the page's contents.
fn anchor_headings(html: &str) -> (String, Vec<Heading>) {
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut headings = Vec::new();
    let mut out = String::new();
    let mut rest = html;
    loop {
        let next = ["<h2>", "<h3>", "<h4>"]
            .iter()
            .filter_map(|tag| rest.find(tag).map(|at| (at, *tag)))
            .min();
        let Some((at, tag)) = next else {
            break;
        };
        let level: u8 = tag[2..3].parse().unwrap();
        let close = format!("</h{level}>");
        let inner_start = at + tag.len();
        let len = rest[inner_start..].find(&close).unwrap();
        let text = &rest[inner_start..inner_start + len];
        let base = slug(text);
        let mut id = base.clone();
        let mut n = 2;
        while !seen.insert(id.clone()) {
            id = format!("{base}-{n}");
            n += 1;
        }
        let plain = strip_tags(text);
        if level < 4 {
            headings.push(Heading {
                level,
                id: id.clone(),
                text: plain.clone(),
            });
        }
        out.push_str(&rest[..at]);
        out.push_str(&format!(
            "<h{level} id=\"{id}\" aria-labelledby=\"{id}--text\">\
             <span id=\"{id}--text\">{text}</span> <a class=\"heading-anchor\" \
             href=\"#{id}\" aria-label=\"Link to {}\">#</a></h{level}>",
            plain.replace('"', "&quot;")
        ));
        rest = &rest[inner_start + len + close.len()..];
    }
    out.push_str(rest);
    (out, headings)
}

/// A heading's `id`, as GitHub makes one: lower case, punctuation gone,
/// each space a `-`.
fn slug(html: &str) -> String {
    let text = strip_tags(html)
        .replace("&amp;", "")
        .replace("&quot;", "")
        .replace("&lt;", "")
        .replace("&gt;", "")
        .replace("&#39;", "")
        .to_lowercase();
    let mut out = String::new();
    for c in text.chars() {
        if c.is_alphanumeric() || c == '-' || c == '_' {
            out.push(c);
        } else if c == ' ' {
            out.push('-');
        }
    }
    out
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn url(path: &str) -> String {
    format!("{HOMEPAGE}{}", href(path))
}

/// A link to a page from the site's root, a directory's index named by its
/// directory: `/how-to/install.html`, `/how-to/`, and `/`.
fn href(path: &str) -> String {
    format!("/{}", path.strip_suffix("index.html").unwrap_or(path))
}

fn twin_path(page: &Page) -> String {
    page.path.replace(".html", ".md")
}

/// A page as Markdown, at its address with `.md` for `.html`, the site's
/// links made absolute.
fn twin(page: &Page, pages: &[Page]) -> String {
    let body = fill(&strip_directives(&page.markdown)).replace("](/", &format!("]({HOMEPAGE}/"));
    let mut out = format!("# {}\n\n{}\n\n{body}", page.title, page.description);
    if let Some(section) = page.section.filter(|_| page.is_index()) {
        out.push_str(&listing(pages, section));
    }
    out
}

fn listing(pages: &[Page], section: usize) -> String {
    let groups = SECTIONS[section].groups;
    let members = members(pages, section);
    let line = |page: &Page| {
        format!(
            "- [{}]({}): {}\n",
            page.title,
            url(&page.path),
            page.description
        )
    };
    let mut out = String::new();
    if groups.is_empty() && !members.is_empty() {
        out.push('\n');
        for &page in &members {
            out.push_str(&line(page));
        }
    }
    for (g, group) in groups.iter().enumerate() {
        out.push_str(&format!("\n## {}\n\n{}\n\n", group.name, group.blurb));
        for &page in members.iter().filter(|p| p.group == Some(g)) {
            out.push_str(&line(page));
        }
    }
    out
}

fn llms(pages: &[Page]) -> String {
    let mut out = format!(
        "# dmog\n\n> {TAGLINE}.\n\nThe documentation of dmog {VERSION} is in four kinds of \
         page: tutorials, how-to guides, reference, and explanation. Every page has a Markdown \
         version at its address, with `.md` in place of `.html`.\n"
    );
    for (i, section) in SECTIONS.iter().enumerate() {
        out.push_str(&format!("\n## {}\n\n", section.label));
        for page in members(pages, i) {
            out.push_str(&format!(
                "- [{}]({}): {}\n",
                page.title,
                url(&twin_path(page)),
                page.description
            ));
        }
    }
    out.push_str(&format!(
        "\n## Optional\n\n- [Repository]({REPOSITORY}): The code of the three ports, and \
         their releases.\n"
    ));
    out
}

fn sitemap(pages: &[Page]) -> String {
    let mut out = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n",
    );
    for page in pages.iter().filter(|p| p.path != "404.html") {
        out.push_str(&format!("<url><loc>{}</loc></url>\n", url(&page.path)));
    }
    out.push_str("</urlset>\n");
    out
}

/// A fenced block of a page's Markdown: its info string, its lines, and
/// the `<!-- test: ... -->` directive on the line before it.
struct Fence {
    info: String,
    lines: Vec<String>,
    directive: Option<String>,
}

fn fences(markdown: &str) -> Vec<Fence> {
    let mut blocks = Vec::new();
    let mut open: Option<(String, Fence)> = None;
    let mut last_line = String::new();
    for line in markdown.lines() {
        let trimmed = line.trim_start();
        if let Some((marker, fence)) = open.as_mut() {
            let closes = trimmed.starts_with(marker.as_str())
                && trimmed.trim_start_matches('`').trim().is_empty();
            if closes {
                blocks.push(open.take().unwrap().1);
            } else {
                fence.lines.push(line.to_string());
            }
        } else if trimmed.starts_with("```") {
            let ticks = trimmed.len() - trimmed.trim_start_matches('`').len();
            open = Some((
                "`".repeat(ticks),
                Fence {
                    info: trimmed[ticks..].trim().to_string(),
                    lines: Vec::new(),
                    directive: directive_of(&last_line).map(str::to_string),
                },
            ));
        }
        last_line = line.to_string();
    }
    assert!(open.is_none(), "a code block does not close");
    blocks
}

/// The pages a reader acts on, whose examples are run or say why not.
fn checked_pages() -> impl Iterator<Item = &'static Page> {
    site().pages.iter().filter(|p| {
        !p.generated
            && (p.path == "index.html" || p.section.is_some_and(|s| s < 3) && !p.is_index())
    })
}

/// The usage message the binary prints, line by line.
fn usage() -> String {
    let out = Command::new(binary()).output().unwrap();
    let fail: serde_json::Value = serde_json::from_slice(&out.stderr).unwrap();
    fail["message"].as_str().unwrap().to_string()
}

#[test]
fn the_site_builds_and_its_links_hold() {
    let site = site();
    let mut broken = Vec::new();
    for page in &site.pages {
        let html = String::from_utf8_lossy(&site.files[&page.path]).to_string();
        assert!(!html.contains("{{"), "{}: a value is not filled", page.path);
        assert!(
            !html.contains("<!-- test:"),
            "{}: a test directive reached the page",
            page.path
        );
        let dir = match page.path.rfind('/') {
            Some(at) => &page.path[..at + 1],
            None => "",
        };
        for attr in ["href=\"", "src=\""] {
            let mut rest = html.as_str();
            while let Some(at) = rest.find(attr) {
                let after = &rest[at + attr.len()..];
                let end = after.find('"').unwrap();
                let link = &after[..end];
                rest = &after[end..];
                if link.starts_with("http") || link.starts_with("mailto:") {
                    continue;
                }
                assert!(
                    !link.contains("index.html"),
                    "{}: {link} names index.html, where the directory is the address",
                    page.path
                );
                let (file, anchor) = match link.split_once('#') {
                    Some((file, anchor)) => (file, Some(anchor)),
                    None => (link, None),
                };
                let target = if file.is_empty() {
                    page.path.clone()
                } else if page.path == "404.html" {
                    resolve("", file.trim_start_matches('/'))
                } else {
                    resolve(dir, file)
                };
                let target = if target.is_empty() || target.ends_with('/') {
                    format!("{target}index.html")
                } else {
                    target
                };
                let Some(bytes) = site.files.get(&target) else {
                    broken.push(format!("{}: {link}", page.path));
                    continue;
                };
                if let Some(anchor) = anchor {
                    let text = String::from_utf8_lossy(bytes);
                    if !text.contains(&format!("id=\"{anchor}\"")) {
                        broken.push(format!("{}: {link}", page.path));
                    }
                }
            }
        }
    }
    assert!(broken.is_empty(), "broken links:\n{}", broken.join("\n"));
    let cname = String::from_utf8_lossy(&site.files["CNAME"])
        .trim()
        .to_string();
    assert_eq!(
        format!("https://{cname}"),
        HOMEPAGE,
        "docs/CNAME is not rs/Cargo.toml's homepage"
    );
    if let Ok(out) = std::env::var("DMOG_SITE_OUT") {
        let out = PathBuf::from(out);
        for (path, bytes) in &site.files {
            let file = out.join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, bytes).unwrap();
        }
        eprintln!(
            "site: {} files written to {}",
            site.files.len(),
            out.display()
        );
    }
}

fn resolve(dir: &str, path: &str) -> String {
    let mut parts: Vec<&str> = dir.split('/').filter(|p| !p.is_empty()).collect();
    for part in path.split('/') {
        match part {
            "." | "" => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    let mut out = parts.join("/");
    if path.ends_with('/') || path.is_empty() {
        out.push('/');
    }
    out.trim_start_matches('/').to_string()
}

#[test]
fn the_package_homepages_are_the_site() {
    let package: serde_json::Value =
        serde_json::from_str(&read(&root().join("ts/package.json"))).unwrap();
    assert_eq!(package["homepage"], HOMEPAGE, "ts/package.json's homepage");
}

#[test]
fn the_command_line_page_shows_the_binarys_usage() {
    let page = site()
        .pages
        .iter()
        .find(|p| p.path == "reference/command-line.html")
        .expect("docs/reference/command-line.md");
    let usage = usage();
    let shown = fences(&page.markdown)
        .into_iter()
        .find(|f| f.directive.as_deref() == Some("usage"))
        .expect("command-line.md has a fence under <!-- test: usage -->");
    assert_eq!(
        shown.lines.join("\n"),
        usage,
        "command-line.md's usage is not what dmog prints"
    );
    let mut options: BTreeSet<&str> = BTreeSet::new();
    for word in usage.split(|c: char| c.is_whitespace() || c == '[' || c == ']') {
        if word.starts_with("--") {
            options.insert(word);
        }
    }
    for option in options {
        assert!(
            page.markdown.contains(&format!("### `{option}")),
            "command-line.md has no section for {option}"
        );
    }
    for command in [
        "canon",
        "format",
        "check",
        "explain",
        "run",
        "translate",
        "formats",
    ] {
        assert!(
            page.markdown.contains(&format!("## `dmog {command}")),
            "command-line.md has no section for dmog {command}"
        );
    }
}

#[test]
fn the_formats_page_lists_every_format() {
    let page = site()
        .pages
        .iter()
        .find(|p| p.path == "reference/formats.html")
        .unwrap();
    for format in formats() {
        let id = format["id"].as_str().unwrap();
        assert!(
            page.headings.iter().any(|h| h.id == id),
            "the formats page has no section for {id}"
        );
    }
}

#[test]
fn the_gates_read_every_section() {
    let config: serde_json::Value =
        serde_json::from_str(&read(&root().join("admin/scripts/prose-gate.json"))).unwrap();
    let pages: Vec<&str> = config["pages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().unwrap())
        .collect();
    for section in &SECTIONS {
        let glob = format!("docs/{}/*.md", section.dir);
        assert!(
            pages.contains(&glob.as_str()),
            "admin/scripts/prose-gate.json does not gate {glob}"
        );
    }
    let tutorials: BTreeSet<String> = config["tutorials"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().unwrap().to_string())
        .collect();
    for page in site().pages.iter().filter(|p| p.section == Some(0)) {
        if !page.is_index() {
            assert!(
                tutorials.contains(&page.origin),
                "{} is a tutorial prose-gate.json does not list",
                page.origin
            );
        }
    }
}

/// A fence a reader reads as an example must be run, or be one of the
/// files the runs read, or quote a repository file, or say why not.
#[test]
fn every_example_is_run_or_says_why_not() {
    let mut bare = Vec::new();
    for page in checked_pages() {
        for fence in fences(&page.markdown) {
            if fence.info.is_empty() || fence.info == "console" {
                continue;
            }
            let excused = fence.directive.as_deref().is_some_and(|d| {
                d.starts_with("file ")
                    || d.starts_with("quote ")
                    || d == "usage"
                    || d.strip_prefix("skip ")
                        .is_some_and(|r| !r.trim().is_empty())
            });
            if !excused {
                bare.push(format!("{}: a {} fence", page.origin, fence.info));
            }
        }
    }
    assert!(
        bare.is_empty(),
        "examples neither run nor excused with <!-- test: skip REASON -->:\n{}",
        bare.join("\n")
    );
}

/// The package READMEs a registry shows, which quote files as the pages do.
const READMES: [&str; 3] = ["ts/README.md", "go/README.md", "rs/README.md"];

#[test]
fn every_quote_is_the_file_it_names() {
    let pages = site()
        .pages
        .iter()
        .map(|p| (p.origin.clone(), p.markdown.clone()));
    let readmes = READMES.map(|path| (path.to_string(), read(&root().join(path))));
    for (origin, markdown) in pages.chain(readmes) {
        for fence in fences(&markdown) {
            let Some(path) = fence
                .directive
                .as_deref()
                .and_then(|d| d.strip_prefix("quote "))
            else {
                continue;
            };
            let file = read(&root().join(path.trim()));
            let lines: Vec<&str> = file.lines().collect();
            let want: Vec<&str> = fence.lines.iter().map(String::as_str).collect();
            assert!(
                lines
                    .windows(want.len().max(1))
                    .any(|w| w == want.as_slice()),
                "{origin}: the fence after quote {path} is not a run of its lines"
            );
        }
    }
}

#[test]
fn every_example_names_options_dmog_takes() {
    let usage = usage();
    for page in checked_pages() {
        for fence in fences(&page.markdown) {
            if fence.info != "console" {
                continue;
            }
            for command in fence.lines.iter().filter_map(|l| l.strip_prefix("$ ")) {
                for segment in command.split('|') {
                    let words: Vec<&str> = segment.split_whitespace().collect();
                    if words.first() != Some(&"dmog") {
                        continue;
                    }
                    for word in words.iter().filter(|w| w.starts_with("--")) {
                        assert!(
                            usage.contains(&format!("{word} "))
                                || usage.contains(&format!("{word}]")),
                            "{}: `{command}` names {word}, which dmog does not take",
                            page.origin
                        );
                    }
                }
            }
        }
    }
}

/// The commands a console example may run besides `dmog`, to make or
/// show its input.
const HELPERS: [&str; 4] = ["printf", "cat", "echo", "head"];

/// Every console example prints what its page shows: each fence's
/// commands run in order, in one directory per page that holds
/// `examples/` and the files the page's `file` directives write.
#[cfg(unix)]
#[test]
fn the_console_examples_print_what_the_pages_say() {
    let bin = Path::new(binary()).parent().unwrap().to_path_buf();
    let mut failures = Vec::new();
    for page in checked_pages() {
        let dir = std::env::temp_dir().join(format!(
            "dmog-site-{}-{}",
            std::process::id(),
            page.path.replace(['/', '.'], "-")
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for (name, bytes) in example_files() {
            std::fs::write(dir.join(name), bytes).unwrap();
        }
        for fence in fences(&page.markdown) {
            if let Some(name) = fence
                .directive
                .as_deref()
                .and_then(|d| d.strip_prefix("file "))
            {
                let mut text = fence.lines.join("\n");
                text.push('\n');
                std::fs::write(dir.join(name.trim()), text).unwrap();
                continue;
            }
            if fence.info != "console" {
                continue;
            }
            if fence
                .directive
                .as_deref()
                .is_some_and(|d| d.starts_with("skip "))
            {
                continue;
            }
            for (command, want) in transcript(&fence.lines) {
                let first = command.split_whitespace().next().unwrap_or("");
                assert!(
                    first == "dmog" || HELPERS.contains(&first),
                    "{}: `{command}` runs {first}, and an example runs dmog",
                    page.origin
                );
                let got = run_shell(&command, &dir, &bin);
                if !matches(&want, &got) {
                    failures.push(format!(
                        "{}: $ {command}\n--- the page shows\n{}\n--- dmog prints\n{}",
                        page.origin,
                        want.join("\n"),
                        got.join("\n")
                    ));
                }
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n\n"));
}

/// A console fence's commands, each with the lines of output after it.
fn transcript(lines: &[String]) -> Vec<(String, Vec<String>)> {
    let mut out: Vec<(String, Vec<String>)> = Vec::new();
    for line in lines {
        match line.strip_prefix("$ ") {
            Some(command) => out.push((command.to_string(), Vec::new())),
            None => out
                .last_mut()
                .expect("a console fence starts with a command")
                .1
                .push(line.clone()),
        }
    }
    out
}

/// A command's standard output and standard error, interleaved as a
/// terminal shows them, each CRLF a line end as a terminal shows it. A
/// page shows an exit status with `; echo $?`.
#[cfg(unix)]
fn run_shell(command: &str, dir: &Path, bin: &Path) -> Vec<String> {
    let path = format!(
        "{}:{}",
        bin.display(),
        std::env::var("PATH").unwrap_or_default()
    );
    let out = Command::new("sh")
        .arg("-c")
        .arg(format!("{{ {command}\n}} 2>&1"))
        .current_dir(dir)
        .env("PATH", path)
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&out.stdout).replace("\r\n", "\n");
    let text = text.strip_suffix('\n').unwrap_or(&text);
    if text.is_empty() {
        Vec::new()
    } else {
        text.split('\n').map(str::to_string).collect()
    }
}

/// Whether `got` is what `want` shows, where a line of `...` in `want`
/// stands for any run of lines.
fn matches(want: &[String], got: &[String]) -> bool {
    match want.split_first() {
        None => got.is_empty(),
        Some((first, rest)) if first == "..." => {
            (0..=got.len()).any(|skip| matches(rest, &got[skip..]))
        }
        Some((first, rest)) => got
            .split_first()
            .is_some_and(|(g, grest)| g == first && matches(rest, grest)),
    }
}
