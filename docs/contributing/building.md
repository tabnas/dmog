# Building and testing

A clone of this repository builds and tests in all three languages on
its own. Every tabnas dependency comes from its registry at its latest
release, and the three builds name the same releases:
`rs/Cargo.toml` requires each crate from crates.io, `go/go.mod` each
module from the module proxy, and `npm install` takes each package from
npm. `go/cmd/dmog/fixtures_test.go` holds `rs/Cargo.toml` to
`go/go.mod`. The tests read only the test files vendored under
`test/fixtures/`, which `tools/vendor-fixtures.sh` writes at the
releases `go/go.mod` requires.

## The builds

- TypeScript, from `ts/`: `npm install`, then `npm test`.
- Go, from `go/`: `gofmt -l .`, `go vet ./...`, and `go test ./...`,
  with `GOWORK=off` when a `go.work` above the checkout would take the
  module in.
- Rust: `ci/rust/run.sh`, which runs `cargo fmt --check`, the build, the
  tests, the doc tests, the release run of the translation matrix, and
  clippy, all `--locked`. The site's test, `rs/tests/site.rs`, is one of
  the tests, and the doc tests run the library's examples and the one
  in `rs/README.md`.
- TypeScript and Go together: `ci/polyglot/run.sh`.

## The documentation gates

Every page under `docs/` and every README is held to `STYLE-GUIDE.md`.
From the repository root, with Node.js and Vale installed:

```sh
node admin/scripts/prose-gate.cjs
vale sync
vale --minAlertLevel=error $(node admin/scripts/prose-gate.cjs --list)
node admin/scripts/vale-counts.cjs
```

`vale sync` fetches the Google style `.vale.ini` pins, once. CI runs the
same commands with the Vale version `.github/workflows/docs.yml` pins.

## Against sibling checkouts

To test unreleased changes in alchemy, transduce, render, or a grammar,
clone them next to this repository and run either gate with
`DMOG_SIBLINGS=1`. The Rust gate then builds every tabnas crate from its
checkout, and the polyglot gate links the TypeScript checkouts and runs
Go in a workspace over them. Both read the checkouts' test files in place
of the vendored ones.
