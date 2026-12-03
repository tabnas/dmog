# github.com/tabnas/dmog/go

The Go build of `dmog`, a command that translates a document from
one data format into another as it reads it, and runs programs in the
[alchemy](https://github.com/tabnas/alchemy) language over JSON
documents. It reads and writes 22 formats, among them CSV, JSON, TOML,
XML, YAML, and the grammar notations ABNF, EBNF, and GBNF. The module is
also a library, package `dmog`, which does the same for a Go program.

The documentation is at [dmog.tabnas.dev](https://dmog.tabnas.dev): a
tutorial, how-to guides, the reference, and explanation.

## Install

You need Go 1.24 or later:

```sh
go install github.com/tabnas/dmog/go/cmd/dmog@latest
```

## Use

Translate a YAML file to TOML:

```sh
dmog translate --from yaml --to toml server.yaml
```

Run an alchemy program over a JSON document:

```sh
dmog run table.alc records.json
```

Every command and option is in the
[command-line reference](https://dmog.tabnas.dev/reference/command-line.html).
The TypeScript, Go, and Rust builds take the same command line and are
released together, at one version.

## Use as a library

Add the module to yours with `go get github.com/tabnas/dmog/go`, and
import it as `dmog "github.com/tabnas/dmog/go"`. `Translate` reads from
an `io.Reader` and writes to an `io.Writer` as it reads. This example is
one of the package's own, which `go test` runs, and it prints what its
`Output` comment shows:

<!-- test: quote go/example_test.go -->
```go
func ExampleTranslate() {
	input := strings.NewReader("a: 1\nb: [x, y]\n")
	err := dmog.Translate(context.Background(), input, os.Stdout, dmog.TranslateOptions{From: "yaml", To: "json"})
	if err != nil {
		fmt.Println(err)
	}
	// Output: {"a":1,"b":["x","y"]}
}
```

[Use the Go library](https://dmog.tabnas.dev/how-to/use-the-go-library.html)
shows how to translate a string, run a program, read a failure, and stop
a run. The API is on
[pkg.go.dev](https://pkg.go.dev/github.com/tabnas/dmog/go), and it may
change in any release before 1.0.

## Licence

MIT. The source is at [github.com/tabnas/dmog](https://github.com/tabnas/dmog).
