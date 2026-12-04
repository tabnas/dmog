use std::io::{Read, Write};
use std::thread;
use std::time::Duration;

use tabnas_dmog::{Abort, Fail, TranslateOptions, Translation};

/// Writes the JSON `input` gives as YAML to `output`, and stops the run
/// once `budget` has passed.
pub fn json_as_yaml_within<R, W>(input: R, output: W, budget: Duration) -> Result<(), Fail>
where
    R: Read + Send + 'static,
    W: Write + Send + 'static,
{
    let translation = Translation::new(TranslateOptions::new("json", "yaml"))?;
    let abort = Abort::new();
    let timer = abort.clone();
    thread::spawn(move || {
        thread::sleep(budget);
        timer.abort();
    });
    translation.run_with_abort(input, output, &abort)
}
