use std::fs::File;
use std::path::Path;

use tabnas_dmog::{translate, Code, TranslateOptions};

/// Writes the JSON Lines file `from` as one JSON array in `to`. A failure
/// says what went wrong, and what `to` was left holding.
pub fn lines_as_array(from: &Path, to: &Path) -> Result<(), String> {
    let input = File::open(from).map_err(|error| error.to_string())?;
    let output = File::create(to).map_err(|error| error.to_string())?;
    translate(input, output, TranslateOptions::new("jsonl", "json")).map_err(|fail| {
        let what = match fail.code {
            Code::InputInvalid => "a line does not parse",
            Code::ResourceLimitExceeded => "a limit was reached",
            _ => "the translation failed",
        };
        let left = if fail.committed_output {
            "the records before the failure"
        } else {
            "nothing"
        };
        format!("{what} ({fail}), and {} holds {left}", to.display())
    })
}
