use tabnas_dmog::{Fail, TranslateOptions, Translation};

/// Each CSV document as JSON, through one translation compiled once.
pub fn csv_documents_as_json(documents: &[&str]) -> Result<Vec<String>, Fail> {
    let translation = Translation::new(TranslateOptions::new("csv", "json"))?;
    documents
        .iter()
        .map(|document| translation.run_str(document))
        .collect()
}
