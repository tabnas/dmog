//! The library's API held to the shared library cases, `test/library.json`,
//! which the TypeScript and Go libraries run too. Each case runs through
//! strings (`translate_str`, `Program::run_str`, and the functions over a
//! `Source`), and a translation or a program runs again through a reader
//! and a writer (`Translation::run`, `translate` and `Program::run`), the
//! reader giving a few bytes at a time. An output is compared exactly, and
//! a failure by its code, by its message where the case gives one, and by
//! what was written before it: the case's `partial`, or nothing. Then what
//! a case cannot say: an `Abort` stops a run before it starts and while it
//! runs, a compiled translation serves several threads at once, the
//! options are refused before anything compiles, a program's grammar is a
//! format `parsed_formats` lists, an empty key is a key, and the formats
//! are their JSON.

use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tabnas_dmog::{
    canon, check, explain, explain_json, format, formats, formats_json, parsed_formats, translate,
    translate_str, Abort, Code, Fail, Program, ProgramOptions, Render, Source, TranslateOptions,
    Translation,
};

fn cases() -> Vec<Value> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../test/library.json");
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    let file: Value = serde_json::from_str(&text).expect("test/library.json is JSON");
    file["cases"]
        .as_array()
        .expect("test/library.json holds a list of cases")
        .clone()
}

fn name(case: &Value) -> &str {
    case["name"].as_str().expect("a case has a name")
}

fn call(case: &Value) -> &str {
    case["call"].as_str().expect("a case has a call")
}

fn text<'v>(case: &'v Value, field: &str) -> &'v str {
    case[field]
        .as_str()
        .unwrap_or_else(|| panic!("{}: {field} is a string", name(case)))
}

fn source(value: &Value) -> Source {
    Source::new(
        value["name"].as_str().expect("a source has a name"),
        value["text"].as_str().expect("a source has a text"),
    )
}

fn translate_options(case: &Value) -> TranslateOptions {
    let given = case["options"]
        .as_object()
        .expect("translate takes options");
    let mut options = TranslateOptions::new(
        given["from"].as_str().expect("from"),
        given["to"].as_str().expect("to"),
    );
    for (field, value) in given {
        match field.as_str() {
            "from" | "to" => {}
            "path" => options.path = value.as_str().map(str::to_string),
            "key" => options.key = value.as_str().map(str::to_string),
            "with" => options.with = Some(source(value)),
            "whole" => options.whole = value.as_bool().expect("whole is true or false"),
            "max_output_bytes" => options.limits.max_output_bytes = value.as_u64(),
            other => panic!("{}: an option this test does not know: {other}", name(case)),
        }
    }
    options
}

fn program_options(case: &Value) -> ProgramOptions {
    let mut options = ProgramOptions::default();
    for (field, value) in case["options"]
        .as_object()
        .expect("a program takes options")
    {
        match field.as_str() {
            "render" => {
                options.render = Some(match value.as_str() {
                    Some("csv") => Render::Csv,
                    Some("json") => Render::Json,
                    other => panic!("{}: no render {other:?}", name(case)),
                })
            }
            "grammar" => options.grammar = value.as_str().map(str::to_string),
            "max_output_bytes" => options.limits.max_output_bytes = value.as_u64(),
            other => panic!("{}: an option this test does not know: {other}", name(case)),
        }
    }
    options
}

/// What a run writes, held for the test to read.
#[derive(Clone, Default)]
struct Held(Arc<Mutex<Vec<u8>>>);

impl Held {
    fn text(&self) -> String {
        String::from_utf8(self.0.lock().unwrap().clone()).expect("the output is UTF-8")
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

/// A reader that gives its text a few bytes at a time.
struct Trickle {
    text: Vec<u8>,
    at: usize,
}

impl Trickle {
    fn new(text: &str) -> Trickle {
        Trickle {
            text: text.as_bytes().to_vec(),
            at: 0,
        }
    }
}

impl Read for Trickle {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let end = self.text.len().min(self.at + buf.len().min(7));
        let given = end - self.at;
        buf[..given].copy_from_slice(&self.text[self.at..end]);
        self.at = end;
        Ok(given)
    }
}

/// How `outcome` differs from what `case` wants of it, if it does, where
/// `written` is what reached the writer, when the form has one.
fn differs(case: &Value, outcome: Result<String, Fail>, written: Option<&str>) -> Option<String> {
    match (outcome, case.get("output"), case.get("fail")) {
        (Ok(got), Some(want), None) => {
            (want.as_str() != Some(got.as_str())).then(|| format!("wrote {got:?}, not {want}"))
        }
        (Err(fail), None, Some(want)) => {
            let partial = want.get("partial").and_then(Value::as_str).unwrap_or("");
            let wrote_before = !partial.is_empty();
            if fail.code.as_str() != want["code"] {
                Some(format!("failed {fail:?}, not with {}", want["code"]))
            } else if want
                .get("message")
                .is_some_and(|message| message.as_str() != Some(fail.message.as_str()))
            {
                Some(format!("failed {fail:?}, not with {}", want["message"]))
            } else if fail.committed_output != wrote_before {
                Some(format!("failed {fail:?}, after {partial:?}"))
            } else if written.is_some_and(|written| written != partial) {
                Some(format!(
                    "wrote {written:?} before {fail:?}, not {partial:?}"
                ))
            } else {
                None
            }
        }
        (Ok(got), _, _) => Some(format!("wrote {got:?}, and was to fail")),
        (Err(fail), _, _) => Some(format!("failed {fail:?}, and was to write")),
    }
}

/// `case` run through strings.
fn through_strings(case: &Value) -> Result<String, Fail> {
    match call(case) {
        "translate" => translate_str(text(case, "input"), translate_options(case)),
        "program" => Program::new(source(&case["source"]), program_options(case))?
            .run_str(text(case, "input")),
        "canon" => canon(&source(&case["source"])),
        "format" => format(&source(&case["source"])),
        "check" => check(&source(&case["source"])).map(|()| String::new()),
        "explain" => explain(&source(&case["source"])),
        "explain-json" => explain_json(&source(&case["source"])),
        other => panic!("{}: no call {other}", name(case)),
    }
}

/// `case`, a translation or a program, run through a reader and a writer,
/// each way the API offers: its outcome, and what reached the writer.
fn through_a_reader(case: &Value) -> Vec<(&'static str, Result<(), Fail>, String)> {
    let input = || Trickle::new(text(case, "input"));
    let mut runs = Vec::new();
    let mut run = |way: &'static str, outcome: &dyn Fn(Held) -> Result<(), Fail>| {
        let held = Held::default();
        let outcome = outcome(held.clone());
        runs.push((way, outcome, held.text()));
    };
    match call(case) {
        "translate" => {
            run("Translation::run", &|held| {
                Translation::new(translate_options(case))?.run(input(), held)
            });
            run("translate", &|held| {
                translate(input(), held, translate_options(case))
            });
        }
        "program" => run("Program::run", &|held| {
            Program::new(source(&case["source"]), program_options(case))?.run(input(), held)
        }),
        other => panic!("{}: {other} takes no reader", name(case)),
    }
    runs
}

#[test]
fn every_case_through_strings() {
    let cases = cases();
    let mut wrong = Vec::new();
    for (index, case) in cases.iter().enumerate() {
        println!("case {} of {}: {}", index + 1, cases.len(), name(case));
        if call(case) == "formats" {
            let count = case["count"].as_u64().expect("formats gives a count") as usize;
            let listed: Value = serde_json::from_str(&formats_json()).expect("JSON");
            if formats().len() != count || listed.as_array().map(Vec::len) != Some(count) {
                wrong.push(format!("{}: not {count} formats", name(case)));
            }
            continue;
        }
        if let Some(why) = differs(case, through_strings(case), None) {
            wrong.push(format!("{}: {why}", name(case)));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn every_translation_and_program_through_a_reader_and_a_writer() {
    let cases: Vec<Value> = cases()
        .into_iter()
        .filter(|case| matches!(call(case), "translate" | "program"))
        .collect();
    assert!(!cases.is_empty());
    let mut wrong = Vec::new();
    for (index, case) in cases.iter().enumerate() {
        println!("case {} of {}: {}", index + 1, cases.len(), name(case));
        for (way, outcome, written) in through_a_reader(case) {
            let outcome = outcome.map(|()| written.clone());
            if let Some(why) = differs(case, outcome, Some(&written)) {
                wrong.push(format!("{} ({way}): {why}", name(case)));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// A JSON array of `n` records, about forty bytes each.
fn records(n: usize) -> String {
    let items: Vec<String> = (0..n)
        .map(|i| format!("{{\"id\":{i},\"name\":\"name {i}\"}}"))
        .collect();
    format!("[{}]", items.join(","))
}

/// A reader of `text` that aborts `abort` once it has given `cut` bytes,
/// and then gives the rest.
struct AbortingAt {
    text: Vec<u8>,
    at: usize,
    cut: usize,
    abort: Abort,
}

impl Read for AbortingAt {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.at >= self.cut {
            self.abort.abort();
        }
        let until = if self.at < self.cut {
            self.cut
        } else {
            self.text.len()
        };
        let end = until.min(self.at + buf.len());
        let given = end - self.at;
        buf[..given].copy_from_slice(&self.text[self.at..end]);
        self.at = end;
        Ok(given)
    }
}

/// A reader that fails the test if it is read.
struct Unread;

impl Read for Unread {
    fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
        panic!("an aborted run read its input");
    }
}

#[test]
fn an_abort_stops_a_run_before_it_starts_and_while_it_runs() {
    let document = records(10_000);
    let streamed = Translation::new(TranslateOptions::new("json", "json")).expect("compiles");
    let mut whole = TranslateOptions::new("json", "json");
    whole.whole = true;
    let whole = Translation::new(whole).expect("compiles");
    let echo = Program::new(
        Source::new("echo.alc", "def export [input] input\n"),
        ProgramOptions::default(),
    )
    .expect("compiles");
    type Input = Box<dyn Read + Send>;
    type Run<'a> = Box<dyn Fn(Input, Held, &Abort) -> Result<(), Fail> + 'a>;
    let runs: [(&str, Run); 3] = [
        (
            "a translation through its part",
            Box::new(|input: Input, held: Held, abort: &Abort| {
                streamed.run_with_abort(input, held, abort)
            }),
        ),
        (
            "a translation read whole",
            Box::new(|input: Input, held: Held, abort: &Abort| {
                whole.run_with_abort(input, held, abort)
            }),
        ),
        (
            "a program",
            Box::new(|input: Input, held: Held, abort: &Abort| {
                echo.run_with_abort(input, held, abort)
            }),
        ),
    ];
    for (what, run) in &runs {
        let held = Held::default();
        let fresh = Abort::new();
        run(Box::new(Trickle::new(&document)), held.clone(), &fresh).expect(what);
        assert_eq!(held.text(), format!("{document}\n"), "{what}: not aborted");
        assert!(!fresh.is_aborted(), "{what}");

        let aborted = Abort::new();
        aborted.clone().abort();
        let held = Held::default();
        let fail = run(Box::new(Unread), held.clone(), &aborted).expect_err(what);
        assert_eq!(fail.code, Code::Aborted, "{what}, aborted before: {fail:?}");
        assert_eq!(held.text(), "", "{what}, aborted before");
        assert!(!fail.committed_output, "{what}, aborted before");

        let during = Abort::new();
        let reader = AbortingAt {
            text: document.as_bytes().to_vec(),
            at: 0,
            cut: document.len() / 4,
            abort: during.clone(),
        };
        let held = Held::default();
        let fail = run(Box::new(reader), held.clone(), &during).expect_err(what);
        assert_eq!(fail.code, Code::Aborted, "{what}, aborted during: {fail:?}");
        assert!(during.is_aborted(), "{what}");
        assert!(
            held.text().len() < document.len(),
            "{what}: the run stopped before the end"
        );
    }
}

/// A translation or a program compiled once serves runs on many threads at
/// once.
#[test]
fn what_is_compiled_runs_on_many_threads_at_once() {
    fn shared<T: Send + Sync>() {}
    shared::<Translation>();
    shared::<Program>();
    shared::<Abort>();
    let translation = Translation::new(TranslateOptions::new("yaml", "json")).expect("compiles");
    std::thread::scope(|scope| {
        let runs: Vec<_> = (0..4)
            .map(|i| {
                let translation = &translation;
                scope.spawn(move || translation.run_str(&format!("a: {i}\n")))
            })
            .collect();
        for (i, run) in runs.into_iter().enumerate() {
            let written = run.join().expect("the run returns").expect("translates");
            assert_eq!(written, format!("{{\"a\":{i}}}\n"));
        }
    });
}

/// What a command line could get wrong is refused before anything is
/// compiled or read, as `INPUT_INVALID`.
#[test]
fn the_options_are_validated_before_anything_runs() {
    assert_eq!(TranslateOptions::new("yaml", "toml").validate(), Ok(()));
    let mut path = TranslateOptions::new("json", "json");
    path.path = Some("[\"people\",0]".into());
    assert_eq!(path.validate(), Ok(()));
    let mut bad_path = path.clone();
    bad_path.path = Some("people".into());
    for options in [
        TranslateOptions::new("nope", "json"),
        TranslateOptions::new("json", "nope"),
        bad_path,
    ] {
        let fail = options.validate().expect_err("refused");
        assert_eq!(fail.code, Code::InputInvalid, "{fail:?}");
        let refused = Translation::new(options).expect_err("refused");
        assert_eq!(refused, fail);
    }
    for (grammar, valid) in [(None, true), (Some("json"), true), (Some("expr"), false)] {
        let options = ProgramOptions {
            grammar: grammar.map(str::to_string),
            ..ProgramOptions::default()
        };
        assert_eq!(options.validate().is_ok(), valid, "{grammar:?}");
        if !valid {
            let fail = Program::new(Source::new("p.alc", "not a program ("), options)
                .expect_err("refused");
            assert_eq!(fail.code, Code::InputInvalid, "{fail:?}");
        }
    }
}

/// The json transducer: the library's `transduce-tree` over the json
/// grammar's rules, as its package's part spells it. It compiles over any
/// format's rule passes.
const TRANSDUCER: &str = "def export [input]
  transduce-tree
    record
      entry :map (record (entry :container :object))
      entry :list (record (entry :container :array))
      entry :pair (record (entry :key 0))
      entry :val (record (entry :scalar 0))
    input
";

/// `parsed_formats` is the formats a program's grammar takes, in the order
/// `formats` lists them: a program compiles over each, and any other
/// format is refused before it compiles, naming them. expr, which is read
/// only as a tree, is not among them. Over JSON's rule passes the
/// transducer writes the document again, each number as it was spelled.
#[test]
fn the_parsed_formats_are_what_a_programs_grammar_takes() {
    let parsed = parsed_formats();
    let ids: Vec<String> = formats().into_iter().map(|info| info.id).collect();
    let (last, rest) = parsed.split_last().expect("some format is parsed");
    let named = format!("{} or {last}", rest.join(", "));
    let with = |grammar: &str| ProgramOptions {
        grammar: Some(grammar.to_string()),
        ..ProgramOptions::default()
    };
    let mut wrong = Vec::new();
    for id in ids.iter().map(String::as_str).chain(["nope"]) {
        let validated = with(id).validate();
        let compiled = Program::new(Source::new("transducer.alc", TRANSDUCER), with(id));
        let refusal = format!("a format whose documents are parsed ({named}), not {id:?}");
        match (parsed.iter().any(|p| p == id), validated, compiled) {
            (true, Ok(()), Ok(_)) => {}
            (false, Err(refused), Err(fail))
                if refused == fail
                    && fail.code == Code::InputInvalid
                    && fail.message.contains(&refusal) => {}
            (listed, validated, compiled) => wrong.push(format!(
                "{id} (listed: {listed}): validated {validated:?}, compiled {:?}",
                compiled.map(drop)
            )),
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    let in_order: Vec<&String> = ids.iter().filter(|id| parsed.contains(id)).collect();
    assert_eq!(in_order, parsed.iter().collect::<Vec<_>>());
    assert!(parsed.len() < ids.len(), "{parsed:?}");
    assert!(!parsed.iter().any(|id| id == "expr"), "{parsed:?}");
    let doc = r#"{"a":[1,2.50,"x",{"b":null}],"c":{},"e":1e21}"#;
    let json = Program::new(Source::new("transducer.alc", TRANSDUCER), with("json"));
    assert_eq!(json.expect("compiles").run_str(doc), Ok(format!("{doc}\n")));
}

/// An empty key is a key: `Some(String::new())` wraps a root that must be
/// an object under `""`, where `None` wraps it under `items`.
#[test]
fn an_empty_key_is_a_key() {
    let mut options = TranslateOptions::new("json", "toml");
    let mut written = Vec::new();
    for key in [None, Some(""), Some("values")] {
        options.key = key.map(str::to_string);
        written.push(translate_str("[1,2]", options.clone()).expect("translates"));
    }
    assert_eq!(
        written,
        [
            "\"items\" = [ 1, 2 ]\n",
            "\"\" = [ 1, 2 ]\n",
            "\"values\" = [ 1, 2 ]\n"
        ]
    );
}

#[test]
fn the_formats_are_their_json() {
    let listed = formats();
    let printed: Value = serde_json::from_str(&formats_json()).expect("formats_json is JSON");
    let printed = printed.as_array().expect("an array");
    assert_eq!(printed.len(), listed.len());
    for (info, entry) in listed.iter().zip(printed) {
        let want = json!({
            "id": info.id,
            "reads": info.reads,
            "writes": info.writes,
            "root": info.root,
            "schema": info.schema,
            "whole": info.whole,
            "lift": info.lift,
            "embed": info.embed,
            "render": info.render,
            "transduce": info.transduce,
            "loss": info.loss,
        });
        assert_eq!(entry, &want, "{}", info.id);
        let keys: Vec<&str> = entry
            .as_object()
            .expect("an object")
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            [
                "id",
                "reads",
                "writes",
                "root",
                "schema",
                "whole",
                "lift",
                "embed",
                "render",
                "transduce",
                "loss"
            ],
            "{}",
            info.id
        );
    }
}
