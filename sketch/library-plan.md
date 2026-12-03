# Plan: dmog as a library (delivery dmog-0)

Written on 3 December 2026 from `main` at 26c9948, with the
maintainer's decisions of the same day (below). Like everything under
`sketch/`, it is a working note, not documentation.

## The goal

Programs embed dmog's functionality as a library, in TypeScript, Go and
Rust:
- translating a document from any tabnas format into any other;
- listing the formats;
- the `canon`, `format`, `check`, `explain` and `run` commands for
  alchemy programs.

The libraries use tabnas; they are not tabnas plugins. dmog stays the
composition root of alchemy, transduce, render and the format packages,
and ships no grammar of its own.

The Rust command stays a core output of this repository. It is rebuilt
on the Rust library, as that library's first user and its worked example.

## Where each build stands

Each build is a command, and each already holds most of a translation
library inside it.

| | Rust `tabnas-dmog` | Go `github.com/tabnas/dmog/go` | TypeScript `@tabnas/dmog` |
|---|---|---|---|
| Library code | `pub mod translate`, in the crate's lib target (`rs/src/lib.rs`) | package `translate`, importable today | `src/translate.ts`, built but not exported |
| What another program can import | `compile`, `run_document`, `Request`, `Document`, `Format`, `formats_json` | `Compile`, `RunDocument`, `Request`, `ReaderDocument`, `Format`, `FormatsJSON` | only `main(args)` and `VERSION`: `exports` maps `.` to `dist/cli.js` |
| `canon`, `format`, `check`, `explain` | command only (`rs/src/bin/dmog.rs` calls alchemy) | command only (`go/cmd/dmog/main.go`) | command only (`ts/src/cli.ts`) |
| `run` | command only | command only | command only |
| Cancelling a run | not possible | not possible | not possible |

Each runtime's translate code has the same gaps for outside use:
- **Signatures:** they name alchemy's and transduce's types (`Limits`,
  `Metrics`, `Options`, `Segment`, `Fail`). A user has to depend on
  those packages as well.
- **Exposed internals:** they expose what only the tests need, such as
  a format's rule passes, the pruned source and its transducer program.
- **Fixed output:** the renderers are fixed, with the command's writer
  hold of 32 KiB.
- **Option names in failures:** some failure messages name command-line
  options (`--whole`, `--path`).
- **Every format at once:** the format registry is built once per
  process and every format is compiled in. That is 25 tabnas crates in
  Rust, 28 tabnas packages in Go and 26 tabnas peer packages in
  TypeScript, with no way to take only some formats.
- **Duplicated `run`:** the tests of alchemy's programs each
  re-implement `run` (`rs/tests/common/`, `go/e2e/`, `ts/test/host.ts`).

Some gaps belong to one runtime:

- **Rust.**
  - The command runs everything on a thread of alchemy's `STACK_BYTES`
    (64 MiB), which alchemy requires of a host that runs programs; the
    library does not.
  - The reader and writer must be owned `'static` boxes.
  - The crate doc still calls the command `alchemy formats`.
  - A grammar that fails to install panics.
- **Go.**
  - The registry hands every caller the same `*Format` values, whose
    fields are writable.
  - A nil `From` or `To` panics.
  - A zero `Limits` means a limit of zero, not the defaults.
- **TypeScript.**
  - Everything is synchronous: input comes through a pull reader
    (`{ read(buf): number }`) and output goes to a `Writer`
    (`{ write(bytes): number }`), with no Node streams.
  - The emitted declarations name types the module does not export.

## The library API

The shape is the same in all three libraries, and each names it in its
own language's style:

```text
formats()                                -> the formats, as values (what `dmog formats` prints)
translate(input, output, options)        streams: writes as it reads
compileTranslation(options)              -> a translation to run over many inputs
canon(program) / format(program)         -> text
check(program)                           fails as `dmog check` does
explain(program, json?)                  -> the plan report
compileProgram(program, options)         -> a program to run
program.run(input, output, options)      what `dmog run` does, with render and grammar
```

- **Input:** text, bytes or a reader. In Rust that is `Read + Send`, in
  Go an `io.Reader`. In TypeScript it is a Node readable stream or an
  async iterable of bytes, or, for the synchronous functions, a
  synchronous reader.
- **Output:** a writer: in TypeScript a Node writable stream, or a
  synchronous writer for the synchronous functions.
- **Translation options:** `from`, `to`, `path` (segments, or the
  command's JSON text), `key`, `program`, `whole`, and the limits,
  which default to the command's.
- **Cancellation:**
  - Go takes a `context.Context`.
  - Rust takes an abort handle.
  - TypeScript's asynchronous functions take an `AbortSignal`. Its
    synchronous functions take a deadline, or an abort flag that their
    own reader and writer can set, since a timer cannot fire during a
    synchronous run.
- **Failures:** one error type carries the code, the message, the
  position, and whether output was already written. The exit statuses
  stay the command's.
- **The Rust stack:** the library runs evaluation on a thread of
  `STACK_BYTES` itself, so a caller cannot overflow the stack by
  calling it from an ordinary thread. A caller that already runs on such
  a thread can skip it.
- **Types:** every type the API names is dmog's own or re-exported by
  dmog, so a user depends on dmog alone.
- **Internals** such as passes, pruning and transducer programs stay
  internal, or move behind a module that only the tests use.

## TypeScript: asynchronous from the start

The tabnas engine reads synchronously in TypeScript, through a pull
reader, and so do alchemy, transduce and render. An asynchronous API over
Node streams therefore runs that synchronous core on a worker thread:

- **Two forms, as Node's own `fs` has.** `translate` and the other
  functions return promises and take streams. `translateSync` and its
  siblings run on the calling thread, over text, bytes or a synchronous
  reader and writer.
- **Input:** the calling thread reads the input stream and passes its
  chunks into a `SharedArrayBuffer`. The worker's synchronous reader
  waits on that buffer with `Atomics.wait`, so the core still reads a
  window at a time and streams.
- **Output:** the worker posts each chunk it writes back to the calling
  thread, which writes it to the output stream. The stream's
  backpressure holds the worker through the same shared buffer, so
  memory stays flat however slow the output is.
- **Cancellation:** an `AbortSignal` sets a flag in the shared buffer,
  and the core's abort flag reads it.
- **The worker is kept and reused.** Loading every format's package
  costs time and memory, so a small pool of workers serves the calls,
  and a caller can close the pool.
- **The command uses the synchronous functions.** It reads files and
  standard input through descriptors, as it does now, so it needs no
  worker.

## The commands

Each command keeps only these jobs, over its library:
- argument parsing and usage;
- file and standard-input handling;
- the failure JSON and the exit statuses.

The Rust command is the reference user and is documented as the example.
Its command line, failures and exit statuses do not change, so the
command tests, the site's examples and the streaming gate hold it
through the move.

## Packaging

- **Rust:** one crate, `tabnas-dmog`, with a lib and a bin, as now. No
  new crate is needed, and the API lives at the crate root.
- **Go:** the library at the module root, as package `dmog`
  (`import "github.com/tabnas/dmog/go"`). `translate` moves under
  `internal/`, as decision 2 settles.
- **TypeScript:** `exports["."]` becomes the library entry, with full
  declarations, the asynchronous functions and their synchronous forms.
  The bin stays, and `main` moves to `./cli`, as decision 3 settles.
- **Taking only some formats** (cargo features, optional peers, Go
  sub-packages) is left out of the first version. It changes the
  manifests, which takes the maintainer's instruction.

## Tests

- **Shared library cases:** a file of library cases under `test/`, which
  all three runtimes run, as they share `test/streaming.json`.
- **Each runtime's API tests,** over the vendored fixtures.
- **Command tests and the streaming gate** stay as they are.
- **The tests of alchemy's programs** call the library's `run` and drop
  their own copies.
- **Examples are tested:** Rust doctests, Go `Example` functions, and
  TypeScript tests over the examples on the site.

## Documentation

- **A how-to per language** on using dmog as a library.
- **A reference page** for the library API, with each registry's own
  generated docs: docs.rs, pkg.go.dev and the declarations.
- **The explanation of composition** says that the library is the host
  and the command is one of its users.
- **A library section** in each package README.

## Tasks

1. `decisions`: the maintainer's answers to the questions below.
2. `api`: the API settled on one page, with each language's signatures.
3. `rs-lib`: the Rust library.
4. `rs-cli`: the Rust command rebuilt on it.
5. `go-lib`: the Go library, and its command on it.
6. `ts-lib`: the TypeScript library, asynchronous on a worker thread and
   synchronous on the calling one, and its command on it.
7. `lib-tests`: the shared library cases.
8. `lib-docs`: the site and the READMEs.
9. `lib-release`: a minor release, 0.4.0, since the public API is new.

## The maintainer's decisions

The maintainer answered each question on 3 December 2026:

1. **The TypeScript and Go commands stay,** rebuilt on their libraries.
   `npm install -g` and `go install` keep working, and the command tests
   cover each library end to end.
2. **The Go library is the module root,** package `dmog`
   (`dmog.Translate`).
3. **`import '@tabnas/dmog'` gives the library,** and `main` moves to
   `./cli`.
4. **Taking only some formats comes later,** as a change of its own.
5. **The API is 0.x** and may change until 1.0.
6. **TypeScript is asynchronous from the start,** on a worker thread,
   with the synchronous forms beside it (see *TypeScript: asynchronous
   from the start*). The recommendation had been synchronous first.

## Risks

- **Streaming:** the library must stream as the command does. The
  streaming gate keeps holding the commands, and the library cases add a
  check on the library itself.
- **Moved public items:** moving what is public today (`translate` in Go
  and Rust) breaks any outside user. At 0.x that is allowed, and no user
  is known.
- **Cancellation:** stopping a synchronous TypeScript run is limited to
  a deadline or a flag that its own callbacks set. The asynchronous form
  takes an `AbortSignal`.
- **The TypeScript worker:**
  - Starting a worker and loading every format's package costs time and
    memory, which a reused pool keeps to one start per worker.
  - The worker's input and output pass through shared memory, which
    needs `SharedArrayBuffer` and `Atomics`. Node 24 has both, and the
    package already requires it.
