//! The examples `docs/how-to/use-the-rust-library.md` quotes, each a file
//! under `tests/library_examples/`, run here and held to what it writes.
//! The guide's first example is the README's, which `cargo test --doc`
//! runs.

#[path = "library_examples/cancel.rs"]
mod cancel;
#[path = "library_examples/failures.rs"]
mod failures;
#[path = "library_examples/files.rs"]
mod files;
#[path = "library_examples/many.rs"]
mod many;
#[path = "library_examples/programs.rs"]
mod programs;

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tabnas_dmog::Code;

/// The repository's `examples/`, the files the site's examples read.
fn example(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../examples")
        .join(name)
}

/// An empty directory of this test's own.
fn scratch(test: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "dmog-library-examples-{}-{test}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A writer whose bytes the test reads once the run has ended.
#[derive(Clone, Default)]
struct Held(Arc<Mutex<Vec<u8>>>);

impl Held {
    fn text(&self) -> String {
        String::from_utf8(self.0.lock().unwrap().clone()).unwrap()
    }
}

impl Write for Held {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// A JSON array that never ends: `[0,0,0,`...
struct Endless(u64);

impl Read for Endless {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        for byte in buf.iter_mut() {
            *byte = match self.0 {
                0 => b'[',
                n if n % 2 == 1 => b'0',
                _ => b',',
            };
            self.0 += 1;
        }
        Ok(buf.len())
    }
}

#[test]
fn a_translation_compiled_once_runs_over_each_document() {
    let json = many::csv_documents_as_json(&["name,age\nAda,36\n", "name\nAlan\n"]).unwrap();
    assert_eq!(
        json,
        [
            "[{\"name\":\"Ada\",\"age\":\"36\"}]\n",
            "[{\"name\":\"Alan\"}]\n"
        ]
    );
}

#[test]
fn a_file_is_translated_into_another() {
    let dir = scratch("files");
    let toml = dir.join("server.toml");
    files::yaml_file_as_toml(&example("server.yaml"), &toml).unwrap();
    assert_eq!(
        std::fs::read_to_string(&toml).unwrap(),
        "\"server\" = { \"host\" = \"example.com\", \"port\" = 8080, \"tls\" = true }\n\
         \"paths\" = [ \"/api\", \"/health\" ]\n"
    );
    let missing = files::yaml_file_as_toml(&dir.join("missing.yaml"), &toml).unwrap_err();
    assert!(
        missing.downcast_ref::<std::io::Error>().is_some(),
        "{missing}"
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_program_renders_its_table_as_json() {
    let json = programs::table_as_json(&example("table.alc"), &example("records.json")).unwrap();
    assert_eq!(
        json,
        "[{\"Identifier\":123,\"Full name\":\"Alice\",\"Balance\":50.25},\
         {\"Identifier\":456,\"Full name\":\"Bob\",\"Balance\":72}]\n"
    );
}

#[test]
fn a_failure_says_what_went_wrong_and_what_was_written() {
    let dir = scratch("failures");
    let from = dir.join("people.jsonl");
    let to = dir.join("people.json");

    std::fs::write(&from, "{\"name\":\"Ada\"}\n{\"name\":\"Alan\"}\n").unwrap();
    failures::lines_as_array(&from, &to).unwrap();
    assert_eq!(
        std::fs::read_to_string(&to).unwrap(),
        "[{\"name\":\"Ada\"},{\"name\":\"Alan\"}]\n"
    );

    std::fs::write(&from, "{\"name\":\n").unwrap();
    let message = failures::lines_as_array(&from, &to).unwrap_err();
    assert!(
        message.starts_with("a line does not parse (INPUT_INVALID: "),
        "{message}"
    );
    assert!(message.ends_with("people.json holds nothing"), "{message}");
    assert_eq!(std::fs::read_to_string(&to).unwrap(), "");

    // Past the writer's budget, 32 KiB, whole records reach the file before
    // the line that does not parse.
    let mut lines = String::new();
    for n in 0..2000 {
        lines.push_str(&format!("{{\"n\":{n},\"text\":\"{}\"}}\n", "x".repeat(40)));
    }
    lines.push_str("{\"n\":\n");
    std::fs::write(&from, lines).unwrap();
    let message = failures::lines_as_array(&from, &to).unwrap_err();
    assert!(
        message.starts_with("a line does not parse (INPUT_INVALID: "),
        "{message}"
    );
    assert!(
        message.ends_with("people.json holds the records before the failure"),
        "{message}"
    );
    let written = std::fs::read_to_string(&to).unwrap();
    assert!(written.starts_with("[{\"n\":0,"), "{written:.40}");
    assert!(written.ends_with('}'), "a record is cut: {written:.40}");

    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_run_past_its_budget_is_aborted() {
    let held = Held::default();
    cancel::json_as_yaml_within(&b"[1,2]"[..], held.clone(), Duration::from_secs(60)).unwrap();
    assert_eq!(held.text(), "- 1\n- 2\n");

    let started = Instant::now();
    let fail = cancel::json_as_yaml_within(Endless(0), std::io::sink(), Duration::from_millis(100))
        .unwrap_err();
    assert_eq!(fail.code, Code::Aborted, "{fail}");
    assert!(
        started.elapsed() < Duration::from_secs(60),
        "the run went on for {:?} after its budget",
        started.elapsed()
    );
}
