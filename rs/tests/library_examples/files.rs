use std::error::Error;
use std::fs::File;
use std::path::Path;

use tabnas_dmog::{translate, TranslateOptions};

/// Writes the YAML file `from` as TOML in `to`, as it reads it.
pub fn yaml_file_as_toml(from: &Path, to: &Path) -> Result<(), Box<dyn Error>> {
    let input = File::open(from)?;
    let output = File::create(to)?;
    translate(input, output, TranslateOptions::new("yaml", "toml"))?;
    Ok(())
}
