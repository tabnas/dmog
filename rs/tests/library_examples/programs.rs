use std::error::Error;
use std::fs;
use std::path::Path;

use tabnas_dmog::{Program, ProgramOptions, Render, Source};

/// Runs the alchemy program in the file `program` over the JSON document in
/// the file `document`, and answers the table it makes as JSON records.
pub fn table_as_json(program: &Path, document: &Path) -> Result<String, Box<dyn Error>> {
    let source = Source::new(program.display().to_string(), fs::read_to_string(program)?);
    let options = ProgramOptions {
        render: Some(Render::Json),
        ..ProgramOptions::default()
    };
    let compiled = Program::new(source, options)?;
    Ok(compiled.run_str(&fs::read_to_string(document)?)?)
}
