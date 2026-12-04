# dmog

<!-- tabnas-badges -->
[![npm](https://tabnas.github.io/status/badges/dmog-npm.svg)](https://www.npmjs.com/package/@tabnas/dmog)
[![CI](https://github.com/tabnas/dmog/actions/workflows/ci.yml/badge.svg)](https://github.com/tabnas/dmog/actions/workflows/ci.yml)
[![go](https://tabnas.github.io/status/badges/dmog-go.svg)](https://pkg.go.dev/github.com/tabnas/dmog/go)
[![crates.io](https://tabnas.github.io/status/badges/dmog-crate.svg)](https://crates.io/crates/tabnas-dmog)
[![tabnas standard](https://tabnas.github.io/status/badges/dmog-standard.svg)](https://tabnas.github.io/status/)
<!-- /tabnas-badges -->

`dmog` (data mogrify) translates a document from one data format into
another as it reads it, and runs programs in the
[alchemy](https://github.com/tabnas/alchemy) language over JSON
documents. It reads and writes 22 formats, among them CSV, JSON, TOML,
XML, YAML, and the grammar notations ABNF, EBNF, and GBNF. The same
command is built in TypeScript, Go, and Rust, each on a library of the
same build that a program can call: `@tabnas/dmog` in TypeScript,
package `dmog` of `github.com/tabnas/dmog/go` in Go, and `tabnas_dmog`
in Rust. The site's how-to guides show each library in use.

The documentation is at [dmog.tabnas.dev](https://dmog.tabnas.dev), and
its source is under [`docs/`](docs/).

```sh
dmog translate --from yaml --to toml server.yaml
```

## Install

| Runtime | Command |
|---|---|
| Node.js 24 or later | `npm install -g @tabnas/dmog` |
| Go 1.24 or later | `go install github.com/tabnas/dmog/go/cmd/dmog@latest` |
| Rust 1.85 or later | `cargo install --locked tabnas-dmog` |

The three builds are released together, at one version: `@tabnas/dmog`
on npm, `github.com/tabnas/dmog/go` on the Go module proxy, and
`tabnas-dmog` on crates.io.

## How it is built

dmog composes three libraries that do not depend on each other:
[alchemy](https://github.com/tabnas/alchemy), the language;
[transduce](https://github.com/tabnas/transduce), which reads a document
into events; and [render](https://github.com/tabnas/render), which writes
events as text. Each format's own package supplies the parts that read
and write it. The site's explanation pages describe the design.

## Layout

| Path | What it is |
|---|---|
| `ts/` | `@tabnas/dmog`, the TypeScript build: the library (`ts/src/index.ts`) and the command on it |
| `go/` | `github.com/tabnas/dmog/go`, the Go build: the library (package `dmog`, at `go/`) and the command on it (`go/cmd/dmog/`) |
| `rs/` | `tabnas-dmog`, the Rust build: the library (`rs/src/lib.rs`) and the command on it (`rs/src/bin/dmog.rs`), and `rs/tests/site.rs`, which builds the site |
| `docs/` | the documentation site, and `docs/contributing/` for contributors |
| `examples/` | the files the site's examples read |
| `test/` | the test data the three builds share, with the vendored test files under `test/fixtures/` |
| `ci/` | the gates CI runs |
| `tools/` | `vendor-fixtures.sh`, which writes `test/fixtures/`, and `site.sh`, which serves the site |

## Contributing

A clone of this repository builds and tests on its own.
[`docs/contributing/building.md`](docs/contributing/building.md) has the
commands, and [`docs/contributing/site.md`](docs/contributing/site.md)
describes the site's build. [`AGENTS.md`](AGENTS.md) is the guide for
coding agents, and [`DEV-PROCESS.md`](DEV-PROCESS.md) and
[`STYLE-GUIDE.md`](STYLE-GUIDE.md) say how work and documentation are
done.

## Licence

MIT. See [`LICENSE`](LICENSE).
