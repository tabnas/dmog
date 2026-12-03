# The library API (delivery dmog-0, task api)

The API that the TypeScript, Go and Rust libraries share. It follows
`sketch/library-plan.md` and the maintainer's decisions recorded there.
It is a working note, and the reference pages under `docs/` take over
once the libraries exist.

## Rules every build keeps

- **One shape.** The three libraries offer the same operations, with
  each language's naming: Rust `snake_case`, Go exported `CamelCase`, and
  TypeScript `camelCase`.
- **The library never touches the process.** It does not exit, read the
  environment, use standard input, output or error, or handle signals.
  Those belong to the command. One format's package is the exception, in
  every build: PGN's parser, when it is built, reads `NO_COLOR` and
  whether standard output is a terminal, to decide whether its messages
  carry colour (tabnas/chess, `colourActive` in Go, and its twins).
- **Every failure is alchemy's `Fail`.** It has the code, the message, and
  the path, limit, row and column where they apply, and it says whether
  output was already written. Each library re-exports `Fail` and `Code`.
  A bad option is a `Fail` with code `INPUT_INVALID`, as the command
  reports it. Examples: an unknown format, a path that does not parse,
  or an unknown renderer. The command's exit statuses stay in the
  command.
- **The defaults are the command's.** That covers transduce's default
  limits, the key alchemy's translation options default to, and the
  writer's hold of 32 KiB.
- **Translation streams as the command does.** It writes as it reads,
  through each format's transducer part, unless `whole` is set or the
  format is read whole.
- **What the library publishes is its API.** The internals stay
  internal:
  - in Rust, `translate` stays `pub` for this crate's tests, but is
    `#[doc(hidden)]` and named as internal;
  - in Go, `translate` moves to `internal/translate`;
  - in TypeScript, `translate.ts` stays unexported by the package.

## Types

| Concept | Rust | Go | TypeScript |
|---|---|---|---|
| A program's text and the name its failures cite | `Source { name: String, text: String }` | `Source{Name, Text string}` | `type Source = { name: string, text: string }` |
| A failure | `Fail`, re-exported | `type Fail = shared.Fail` (it implements `error`) | `Fail`, re-exported; thrown |
| Its code | `Code`, re-exported | `type Code = shared.Code` | `Code`, re-exported |
| Limits | `Limits`, re-exported; `default_limits()` | `type Limits = shared.Limits`; `DefaultLimits()`, since a zero `Limits` is not the defaults | `Limits`, re-exported; `defaultLimits()` |
| Stopping a run | `Abort`, a cloneable handle: `Abort::new()`, `abort.abort()` | a `context.Context` | an `AbortSignal` for the asynchronous functions; a `deadline` (milliseconds since the epoch) for the synchronous ones |
| One format | `FormatInfo` | `FormatInfo` | `type FormatInfo` |

`FormatInfo` holds the fields of one entry of `dmog formats`:

| Field | Type |
|---|---|
| `id` | string |
| `reads` | list of strings |
| `writes` | string |
| `root` | string |
| `schema` | string or none |
| `whole` | string or none |
| `lift` | string or none |
| `embed` | string or none |
| `render` | string or none |
| `transduce` | string or none |
| `loss` | list of strings |

## Formats

| | Rust | Go | TypeScript |
|---|---|---|---|
| The formats | `formats() -> Vec<FormatInfo>` | `Formats() []FormatInfo` | `formats(): FormatInfo[]` |
| As `dmog formats` prints them | `formats_json() -> String` | `FormatsJSON() string` | `formatsJson(): string` |
| The formats a program's `grammar` takes | `parsed_formats() -> Vec<String>` | `ParsedFormats() []string` | `parsedFormats(): string[]` |

## Translation

The options, which match the command's:

| Field | Meaning | Default |
|---|---|---|
| `from`, `to` | format ids | required |
| `path` | the command's `--path` text, a JSON array of keys and indexes | none: the whole document |
| `key` | the member a root is wrapped under | alchemy's default, `items` |
| `with` | a program run over the input first | none |
| `whole` | read the input whole, as its grammar's value | false |
| `limits` | the limits | the command's |

**Rust**

```rust
pub struct TranslateOptions {
    pub from: String, pub to: String, pub path: Option<String>,
    pub key: Option<String>, pub with: Option<Source>, pub whole: bool,
    pub limits: Limits,
}
impl TranslateOptions { pub fn new(from: &str, to: &str) -> TranslateOptions }

pub struct Translation { /* compiled once, run many times */ }
impl Translation {
    pub fn new(options: TranslateOptions) -> Result<Translation, Fail>;
    pub fn run<R: Read + Send + 'static, W: Write + Send + 'static>(&self, input: R, output: W) -> Result<(), Fail>;
    pub fn run_with_abort<R, W>(&self, input: R, output: W, abort: &Abort) -> Result<(), Fail>;
    pub fn run_str(&self, input: &str) -> Result<String, Fail>;
}
pub fn translate<R, W>(input: R, output: W, options: TranslateOptions) -> Result<(), Fail>;
pub fn translate_str(input: &str, options: TranslateOptions) -> Result<String, Fail>;
```

`run` runs on a thread of alchemy's `STACK_BYTES` that the library
starts. A caller on an ordinary thread therefore cannot overflow its
stack. That is why the reader and the writer are `Send + 'static`.

**Go**

```go
type TranslateOptions struct {
    From, To string
    Path     string  // "" for the whole document
    Key      *string // nil for the default; "" is the empty key
    With     *Source
    Whole    bool
    Limits   *Limits // nil for DefaultLimits()
}
func NewTranslation(o TranslateOptions) (*Translation, error)
func (t *Translation) Run(ctx context.Context, r io.Reader, w io.Writer) error
func (t *Translation) RunString(ctx context.Context, input string) (string, error)
func Translate(ctx context.Context, r io.Reader, w io.Writer, o TranslateOptions) error
```

Errors are `*Fail` values, which callers read with `errors.As`. A context
that ends stops the run with code `ABORTED`.

**TypeScript**

```ts
type TranslateOptions = {
  from: string; to: string; path?: string; key?: string
  with?: Source; whole?: boolean; limits?: Partial<Limits>
}
type Input = NodeJS.ReadableStream | AsyncIterable<Uint8Array> | string | Uint8Array
type Output = NodeJS.WritableStream
type SyncInput = string | Uint8Array | { read(buf: Uint8Array): number }   // 0 at the end
type SyncOutput = { write(bytes: Uint8Array): number; flush?(): void }

class Translation {
  static compile(options: TranslateOptions): Translation
  run(input: Input, output: Output, opts?: { signal?: AbortSignal }): Promise<void>
  runString(input: string, opts?: { signal?: AbortSignal }): Promise<string>
  runSync(input: SyncInput, output: SyncOutput, opts?: { deadline?: number }): void
  runStringSync(input: string, opts?: { deadline?: number }): string
}
function translate(input: Input, output: Output, options: TranslateOptions & { signal?: AbortSignal }): Promise<void>
function translateSync(input: SyncInput, output: SyncOutput, options: TranslateOptions & { deadline?: number }): void
function closeWorkers(): Promise<void>
```

The asynchronous functions run the synchronous core on a worker thread,
as the plan describes: shared memory in each direction, with the output
stream's backpressure, and the worker pool reused across calls.
`closeWorkers` ends the pool. A rejected promise carries the `Fail`.

## Programs

The program options, which match `dmog run`'s:

| Field | Meaning | Default |
|---|---|---|
| `render` | `csv` or `json`, rendering what the export makes | none: the program writes its own text |
| `grammar` | a format id: the program reads the rule passes of the input parsed as it | none: the input is JSON |
| `limits` | the limits | the command's |

**Rust**

```rust
pub enum Render { Csv, Json }
pub struct ProgramOptions { pub render: Option<Render>, pub grammar: Option<String>, pub limits: Limits }
pub struct Program { /* compiled once, run many times */ }
impl Program {
    pub fn new(source: Source, options: ProgramOptions) -> Result<Program, Fail>;
    pub fn run<R: Read + Send + 'static, W: Write + Send + 'static>(&self, input: R, output: W) -> Result<(), Fail>;
    pub fn run_with_abort<R, W>(&self, input: R, output: W, abort: &Abort) -> Result<(), Fail>;
    pub fn run_str(&self, input: &str) -> Result<String, Fail>;
}
pub fn canon(source: &Source) -> Result<String, Fail>;
pub fn format(source: &Source) -> Result<String, Fail>;
pub fn check(source: &Source) -> Result<(), Fail>;
pub fn explain(source: &Source) -> Result<String, Fail>;
pub fn explain_json(source: &Source) -> Result<String, Fail>;
```

**Go**

```go
type Render int // RenderNone, RenderCSV, RenderJSON
type ProgramOptions struct { Render Render; Grammar string; Limits *Limits }
func NewProgram(src Source, o ProgramOptions) (*Program, error)
func (p *Program) Run(ctx context.Context, r io.Reader, w io.Writer) error
func (p *Program) RunString(ctx context.Context, input string) (string, error)
func Canon(src Source) (string, error)
func Format(src Source) (string, error)
func Check(src Source) error
func Explain(src Source) (string, error)
func ExplainJSON(src Source) (string, error)
```

**TypeScript**

```ts
type ProgramOptions = { render?: 'csv' | 'json'; grammar?: string; limits?: Partial<Limits> }
class Program {
  static compile(source: Source, options?: ProgramOptions): Program
  run(input: Input, output: Output, opts?: { signal?: AbortSignal }): Promise<void>
  runString(input: string, opts?: { signal?: AbortSignal }): Promise<string>
  runSync(input: SyncInput, output: SyncOutput, opts?: { deadline?: number }): void
  runStringSync(input: string, opts?: { deadline?: number }): string
}
function canon(source: Source): string
function format(source: Source): string
function check(source: Source): void
function explain(source: Source): string
function explainJson(source: Source): string
```

`canon`, `format`, `check` and `explain` do no I/O, so they are
synchronous in TypeScript too.

## The commands on the library

Each command keeps only these jobs:
- argument parsing and usage;
- reading files and standard input;
- mapping a `Fail` to its exit status;
- printing the failure on standard error.

Everything else goes through the library's API above, not its
internals. The command's output, failures, exit statuses and streaming
do not change, and the command tests, the site's examples and the
streaming gate hold them through the move. The TypeScript command uses
the synchronous functions, so it starts no worker.

## The shared library cases

`test/library.json` holds cases that each library runs through its own
API:
- Rust from `rs/tests/library_test.rs`;
- Go from a `_test.go` file in package `dmog`;
- TypeScript from `ts/test/library.test.ts`.

Each runtime runs every case in every form it has:
- a string;
- a reader and a writer;
- in TypeScript, the asynchronous and the synchronous functions.

```json
{ "cases": [
  { "name": "yaml to json", "call": "translate",
    "options": { "from": "yaml", "to": "json" },
    "input": "a: 1\n", "output": "{\"a\":1}\n" },
  { "name": "an unknown format", "call": "translate",
    "options": { "from": "nope", "to": "json" },
    "input": "", "fail": { "code": "INPUT_INVALID" } },
  { "name": "a table as CSV", "call": "program",
    "source": { "name": "t.alc", "text": "..." },
    "options": { "render": "csv" },
    "input": "...", "output": "..." },
  { "name": "canon", "call": "canon", "source": { "...": "..." }, "output": "..." },
  { "name": "the formats", "call": "formats", "count": 22 }
] }
```

Each case is one of these calls: `translate`, `program`, `canon`,
`format`, `check`, `explain`, `explain-json` or `formats`. It has an
`output` (the exact text) or a `fail`, held by its `code` and, where the
case gives one, its `message`. The options use the field names above,
with `max_output_bytes` for the one limit a case may set. The outputs
are what the command writes for the same input today. A case whose
output differs between the builds is a defect, not a case to leave out.

## Where the builds differ

These differences are known and accepted:
- **Extra helpers.** Rust adds `Source::new`, `Abort::is_aborted`,
  `Default` for `ProgramOptions`, and `validate()` on both option
  types, which checks the options without compiling. Go re-exports
  alchemy's code constants, since a type alias does not bring them.
  TypeScript adds `closeWorkers()`, which ends the worker pool, and
  `VERSION`.
- **Failure messages for a bad option.**
  - Rust's library keeps the command's wording (`--from takes ...`).
  - Go's and TypeScript's name the field (`TranslateOptions.From takes
    ...`, `TranslateOptions.path`).
  - The command's own messages are the same in every build.
  - Messages from inside the translation name the command's options
    (`--whole`, `--path`) in every build. That gap stays open.
- **Output written before a failure.**
  - Go's `RunString` returns it beside the failure.
  - Rust's `run_str` and TypeScript's `runString` and `runStringSync`
    return only the failure.
  - In every build, the failure says whether output was written.
- **TypeScript's asynchronous forms.**
  - `translate()` checks its options on the calling thread and compiles
    only in a worker, so the calling thread never loads the formats.
  - `run` resolves once the output stream has taken everything, and
    leaves the stream open, as Go's and Rust's runs leave their writers.
  - A synchronous form's deadline is checked on every read and write as
    well, since the engine reads ahead between its checks of the flag.
