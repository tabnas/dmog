// Copyright (c) 2026 tabnas, MIT License

// Command dmog is the alchemy language's command line, the Go port of
// rs/src/bin/dmog.rs, built on the library at the module's root (package
// dmog):
//
//	dmog canon FILE       print the program in canonical form
//	dmog format FILE      print the program in layout form
//	dmog check FILE       parse, desugar, resolve, check and build the plan; print nothing and exit 0
//	dmog explain FILE     print the plan report
//	dmog run [--grammar FORMAT] [--render csv|json] [--max-output-bytes N] PROGRAM INPUT
//	                      run the program over the JSON document INPUT; with --grammar, over
//	                      the rule passes of INPUT parsed as FORMAT (a transducer part's input)
//	dmog translate --from FORMAT --to FORMAT [--path PATH] [--key KEY]
//	               [--with PROGRAM] [--whole] [--max-output-bytes N] INPUT
//	                      write INPUT, read as FORMAT, in another format
//	dmog formats          print the formats translate reads and writes, as JSON
//
// FILE, PROGRAM and INPUT may be - for standard input (one of them per
// run). Nothing but the answer goes to standard output. A failure is the
// Fail as one JSON object on standard error (code, message, and path,
// limit, row, col when they apply, and output: "partial" when bytes had
// reached standard output). The exit status follows the code: 2 for a
// program that does not read, resolve or check (DSL_PARSE_ERROR,
// DSL_TYPE_ERROR, STREAM_REUSED, STREAMABILITY_UNKNOWN), for a usage error
// and for an unreadable file; 1 for an input or protocol failure (from
// check too, when building the plan reaches a fail); 5 for
// RESOURCE_LIMIT_EXCEEDED; 3 for OUTPUT_FAILED; 6 for ABORTED. A standard
// error that cannot be written loses the report, not the status.
//
// --max-output-bytes sets the writer's limit; the others are transduce's
// defaults.
//
// run reads INPUT as JSON through JSON's own transducer part, the one
// translate reads a JSON document through: the part makes the document's
// events of the parser's rule passes, and the engine's arrays are emptied
// behind them. A document of another format is `translate --with`'s
// business: it runs the program over INPUT read as --from. The output goes
// through a coalescing writer to standard output and is flushed once, at
// the end; a failure found after bytes were written says so. With
// --grammar FORMAT, run parses INPUT with that format's grammar through
// transduce's ParserEventSource and compiles the program over the parser's
// rule passes, as a transducer part is compiled. The source of rule passes
// needs no adapter of transduce's, so every run reads its document in every
// build; the tabnas_nodecell tag, which built transduce's rule-event
// adapter, gates nothing since transduce 0.5.0 retired the adapter.
//
// translate reads INPUT with the grammar of --from and writes it in --to,
// through the translation parts each format's module exports, as the
// library (package dmog) composes them: any of the formats `dmog formats`
// lists into any other. --path takes a JSON array of keys and indexes
// (["people",0]) and translates that value instead of the document; --key
// names the member a root is wrapped under for a format whose document must
// be an object (items by default); --with runs a program over the input
// first, as run does, and writes its export's events or table in --to.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/signal"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"unicode"
	"unicode/utf8"

	dmog "github.com/tabnas/dmog/go"
)

// VERSION is this module's version. It MUST equal ts/package.json
// "version": admin/publish.sh rewrites both, and
// TestVersionMatchesPackageJSON fails the build if they drift. Keep it the
// only `^const VERSION =` in the module, which is how the orchestrator
// finds it.
const VERSION = "0.3.2"

const usage = "usage: dmog canon|format|check|explain FILE\n       dmog run [--grammar FORMAT] [--render csv|json] [--max-output-bytes N] PROGRAM INPUT\n       dmog translate --from FORMAT --to FORMAT [--path PATH] [--key KEY] [--with PROGRAM] [--whole] [--max-output-bytes N] INPUT\n       dmog formats\n       (a FILE may be - for standard input)"

func main() {
	// A write to a closed standard output or standard error fails with an
	// error the command reports (OUTPUT_FAILED, status 3) or drops (the
	// report on standard error), as the Rust binary's does, rather than
	// ending the process on SIGPIPE, which Go does for those two
	// descriptors unless the signal is ignored.
	signal.Ignore(syscall.SIGPIPE)
	os.Exit(command(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

// command runs one command line and answers its exit status.
func command(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	text, exit := run(args, stdin, stdout)
	if exit != nil {
		report(stderr, exit.fail)
		return exit.status
	}
	if _, err := io.WriteString(stdout, text); err != nil {
		return 3
	}
	return 0
}

// report writes the failure as one JSON object on standard error. A
// standard error that cannot be written (a closed pipe) loses the report,
// not the status.
func report(stderr io.Writer, f *dmog.Fail) {
	data, err := f.MarshalJSON()
	if err != nil {
		return
	}
	_, _ = stderr.Write(append(data, '\n'))
}

// exit is a failure and the status it exits with: the code's, except that
// a usage error and an unreadable file exit 2 although their code is
// INPUT_INVALID, since they are the command line's fault, not the
// document's.
type exit struct {
	fail   *dmog.Fail
	status int
}

func fromFail(f *dmog.Fail) *exit {
	status := 1
	switch f.Code {
	case dmog.CodeDSLParseError, dmog.CodeDSLTypeError, dmog.CodeStreamReused, dmog.CodeStreamabilityUnknown:
		status = 2
	case dmog.CodeResourceLimitExceeded:
		status = 5
	case dmog.CodeOutputFailed:
		status = 3
	case dmog.CodeAborted:
		status = 6
	}
	return &exit{fail: f, status: status}
}

// failOf is the failure err is: every error of the library's is a
// *dmog.Fail.
func failOf(err error) *dmog.Fail {
	var f *dmog.Fail
	if errors.As(err, &f) {
		return f
	}
	return inputFail(err.Error())
}

func inputFail(message string) *dmog.Fail {
	return &dmog.Fail{Code: dmog.CodeInputInvalid, Message: message}
}

func usageError() *exit { return &exit{fail: inputFail(usage), status: 2} }

// read is a file's text, or standard input's for "-".
func read(file string, stdin io.Reader) (string, *exit) {
	var data []byte
	var err error
	if file == "-" {
		data, err = io.ReadAll(stdin)
	} else {
		data, err = os.ReadFile(file)
	}
	if err != nil {
		return "", &exit{fail: inputFail(fmt.Sprintf("cannot read %s: %s", file, ioMessage(err))), status: 2}
	}
	// A Go string holds any bytes, so malformed UTF-8 is refused here, as
	// the Rust binary's read_to_string and the TypeScript bin's fatal
	// decoder refuse it while reading, with Rust's message.
	if !utf8.Valid(data) {
		return "", &exit{fail: inputFail(fmt.Sprintf("cannot read %s: stream did not contain valid UTF-8", file)), status: 2}
	}
	return string(data), nil
}

// open is file, or standard input for "-", for a parse that reads it
// through a reader, with done to close what was opened. A file that cannot
// be opened is refused as read refuses it; one that fails part way fails
// the run (unreadable).
func open(file string, stdin io.Reader) (io.Reader, func(), *exit) {
	if file == "-" {
		return rustReader{stdin}, func() {}, nil
	}
	opened, err := os.Open(file)
	if err != nil {
		return nil, nil, &exit{fail: inputFail(fmt.Sprintf("cannot read %s: %s", file, ioMessage(err))), status: 2}
	}
	return rustReader{opened}, func() { opened.Close() }, nil
}

// rustReader is a reader whose failures read as the Rust binary's I/O
// errors do (ioMessage), so that a document a read fails part way through
// is reported in the Rust binary's words.
type rustReader struct{ r io.Reader }

func (r rustReader) Read(p []byte) (int, error) {
	n, err := r.r.Read(p)
	if err != nil && err != io.EOF {
		return n, errors.New(ioMessage(err))
	}
	return n, err
}

// unreadable is a run's failure, where file could not be read as read
// reports one: a read that failed, or bytes that are not UTF-8, which a
// parse from a reader meets part way (unreadableReason). It exits 2 and
// keeps the mark of any output written before it.
func unreadable(file string, err error) *exit {
	f := failOf(err)
	reason, ok := unreadableReason(f)
	if !ok {
		return fromFail(f)
	}
	cannot := inputFail(fmt.Sprintf("cannot read %s: %s", file, reason))
	if f.CommittedOutput {
		cannot.Committed()
	}
	return &exit{fail: cannot, status: 2}
}

// unreadableReason is why a run's document could not be read, where that is
// why it failed: the engine's unreadable, which the library reports as
// INPUT_INVALID with the engine's code before its message, or a document
// read whole that could not be read.
func unreadableReason(f *dmog.Fail) (string, bool) {
	if f.Code != dmog.CodeInputInvalid {
		return "", false
	}
	reason, ok := strings.CutPrefix(f.Message, "unreadable: ")
	if !ok {
		return "", false
	}
	if engine, ok := strings.CutPrefix(reason, "the source could not be read: "); ok {
		return engine, true
	}
	return reason, true
}

// ioMessage is an I/O error as the Rust binary's message has it, from the
// operating system's own text and number: `No such file or directory (os
// error 2)`.
func ioMessage(err error) string {
	var pathError *fs.PathError
	if errors.As(err, &pathError) {
		err = pathError.Err
	}
	var errno syscall.Errno
	if errors.As(err, &errno) {
		text := errno.Error()
		if text != "" {
			text = strings.ToUpper(text[:1]) + text[1:]
		}
		return fmt.Sprintf("%s (os error %d)", text, int(errno))
	}
	return err.Error()
}

// run is the text to print for the command line, or the failure. `run`
// writes its answer itself and answers nothing here.
func run(args []string, stdin io.Reader, stdout io.Writer) (string, *exit) {
	// The command is judged before any file is read, so an unknown one is
	// the usage error whatever the files hold, and never waits on standard
	// input to say so.
	if len(args) == 0 {
		return "", usageError()
	}
	switch command, rest := args[0], args[1:]; command {
	case "canon", "format", "check", "explain":
		if len(rest) != 1 {
			return "", usageError()
		}
		file := rest[0]
		text, e := read(file, stdin)
		if e != nil {
			return "", e
		}
		src := dmog.Source{Name: file, Text: text}
		var answer string
		var err error
		switch command {
		case "canon":
			answer, err = dmog.Canon(src)
		case "format":
			answer, err = dmog.Format(src)
		case "check":
			err = dmog.Check(src)
		default:
			answer, err = dmog.Explain(src)
		}
		if err != nil {
			return "", fromFail(failOf(err))
		}
		return answer, nil
	case "run":
		options, e := parseRunOptions(rest)
		if e != nil {
			return "", e
		}
		text, e := read(options.program, stdin)
		if e != nil {
			return "", e
		}
		limits := dmog.DefaultLimits()
		limits.MaxOutputBytes = options.maxOutputBytes
		// Whatever refuses the run is found before the input is read, so a
		// refusal never waits on standard input or drains a large file to
		// say so: NewProgram refuses the renderer the program cannot take.
		program, err := dmog.NewProgram(dmog.Source{Name: options.program, Text: text},
			dmog.ProgramOptions{Render: options.render, Grammar: options.grammar, Limits: &limits})
		if err != nil {
			return "", fromFail(failOf(err))
		}
		input, done, e := open(options.input, stdin)
		if e != nil {
			return "", e
		}
		defer done()
		if err := program.Run(context.Background(), input, stdout); err != nil {
			return "", unreadable(options.input, err)
		}
		return "", nil
	case "translate":
		options, e := parseTranslateOptions(rest)
		if e != nil {
			return "", e
		}
		limits := dmog.DefaultLimits()
		limits.MaxOutputBytes = options.maxOutputBytes
		request := dmog.TranslateOptions{
			From:   options.from,
			To:     options.to,
			Key:    options.key,
			Whole:  options.whole,
			Limits: &limits,
		}
		if options.path != nil {
			if e := checkPath(*options.path, &limits); e != nil {
				return "", e
			}
			request.Path = *options.path
		}
		if options.program != nil {
			text, e := read(*options.program, stdin)
			if e != nil {
				return "", e
			}
			request.With = &dmog.Source{Name: *options.program, Text: text}
		}
		// The composition is compiled before the input is read, so a route
		// that cannot be composed never waits on standard input. Standard
		// input is read once, through a reader on the part's route, as a
		// file is: nothing reads a document again.
		translation, err := dmog.NewTranslation(request)
		if err != nil {
			return "", fromFail(failOf(err))
		}
		input, done, e := open(options.input, stdin)
		if e != nil {
			return "", e
		}
		defer done()
		if err := translation.Run(context.Background(), input, rustIO{stdout}); err != nil {
			return "", unreadable(options.input, err)
		}
		return "", nil
	case "formats":
		if len(rest) != 0 {
			return "", usageError()
		}
		return dmog.FormatsJSON() + "\n", nil
	}
	return "", usageError()
}

// checkPath refuses a --path that names no value as the command line's
// fault, status 2, before PROGRAM is read. The library reads a path where it
// compiles a translation, so one from JSON to JSON, which refuses nothing
// else, is compiled over it and dropped; an empty path, which the library
// reads as none, is no path either.
func checkPath(text string, limits *dmog.Limits) *exit {
	if text != "" {
		probe := dmog.TranslateOptions{From: "json", To: "json", Path: text, Limits: limits}
		if _, err := dmog.NewTranslation(probe); err == nil {
			return nil
		}
	}
	return &exit{fail: inputFail(`--path takes a JSON array of keys and indexes, such as ["people",0], not ` + text), status: 2}
}

// rustIO is a writer whose failures read as the Rust binary's I/O errors
// (ioMessage), for the message that quotes one: `Broken pipe (os error
// 32)`.
type rustIO struct{ w io.Writer }

func (r rustIO) Write(p []byte) (int, error) {
	n, err := r.w.Write(p)
	if err != nil {
		return n, errors.New(ioMessage(err))
	}
	return n, nil
}

// debugQuote is s as Rust's Debug writes a str, as the Rust binary's
// messages quote an argument: in double quotes, with \0, \t, \r, \n, \\
// and \" escaped, a character that extends a grapheme or is not printable
// as \u{...} in lowercase hex, and every other character as itself.
func debugQuote(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range s {
		switch r {
		case 0:
			b.WriteString(`\0`)
		case '\t':
			b.WriteString(`\t`)
		case '\r':
			b.WriteString(`\r`)
		case '\n':
			b.WriteString(`\n`)
		case '\\':
			b.WriteString(`\\`)
		case '"':
			b.WriteString(`\"`)
		default:
			if unicode.In(r, unicode.Mn, unicode.Me, unicode.Other_Grapheme_Extend) || !unicode.IsPrint(r) {
				fmt.Fprintf(&b, `\u{%x}`, r)
			} else {
				b.WriteRune(r)
			}
		}
	}
	b.WriteByte('"')
	return b.String()
}

type translateOptions struct {
	from, to       string
	path           *string
	key            *string
	program        *string
	whole          bool
	maxOutputBytes *uint64
	input          string
}

// parseTranslateOptions reads translate's command line as the Rust
// binary's does: in order, each flag taking the argument after it whatever
// that is, a later flag replacing an earlier one, and the format --from or
// --to names looked up where it stands.
func parseTranslateOptions(args []string) (*translateOptions, *exit) {
	options := &translateOptions{}
	var ids []string
	named := func(flag, id string) (string, *exit) {
		if ids == nil {
			for _, format := range dmog.Formats() {
				ids = append(ids, format.ID)
			}
		}
		if !slices.Contains(ids, id) {
			return "", &exit{fail: inputFail(flag + " takes " + namesOf(ids) + ", not " + debugQuote(id)), status: 2}
		}
		return id, nil
	}
	var files []string
	for i := 0; i < len(args); {
		arg := args[i]
		if arg == "--whole" {
			options.whole = true
			i++
			continue
		}
		switch arg {
		case "--from", "--to", "--path", "--key", "--with", "--max-output-bytes":
		default:
			if strings.HasPrefix(arg, "--") {
				return nil, usageError()
			}
			files = append(files, arg)
			i++
			continue
		}
		if i+1 >= len(args) {
			return nil, usageError()
		}
		value := args[i+1]
		switch arg {
		case "--from":
			id, e := named(arg, value)
			if e != nil {
				return nil, e
			}
			options.from = id
		case "--to":
			id, e := named(arg, value)
			if e != nil {
				return nil, e
			}
			options.to = id
		case "--path":
			options.path = &value
		case "--key":
			options.key = &value
		case "--with":
			options.program = &value
		case "--max-output-bytes":
			n, ok := parseU64(value)
			if !ok {
				return nil, &exit{fail: inputFail("--max-output-bytes takes a number of bytes, not " + debugQuote(value)), status: 2}
			}
			options.maxOutputBytes = &n
		}
		i += 2
	}
	if options.from == "" || options.to == "" || len(files) != 1 {
		return nil, usageError()
	}
	options.input = files[0]
	if options.program != nil && *options.program == "-" && options.input == "-" {
		return nil, &exit{fail: inputFail("only one of PROGRAM and INPUT may be - (standard input)"), status: 2}
	}
	return options, nil
}

func namesOf(ids []string) string {
	switch len(ids) {
	case 0:
		return ""
	case 1:
		return ids[0]
	}
	return strings.Join(ids[:len(ids)-1], ", ") + " or " + ids[len(ids)-1]
}

type runOptions struct {
	// grammar is the format whose parser reads INPUT, its rule passes the
	// program's input (--grammar); empty for the JSON document's events.
	grammar        string
	render         dmog.Render
	maxOutputBytes *uint64
	program        string
	input          string
}

// parseU64 reads a byte count as Rust's u64 parse does: decimal digits,
// with an optional leading +.
func parseU64(text string) (uint64, bool) {
	digits := strings.TrimPrefix(text, "+")
	if digits == "" || strings.ContainsAny(digits[:1], "+-") {
		return 0, false
	}
	n, err := strconv.ParseUint(digits, 10, 64)
	return n, err == nil
}

func parseRunOptions(args []string) (*runOptions, *exit) {
	options := &runOptions{}
	var files []string
	for i := 0; i < len(args); {
		switch arg := args[i]; {
		case arg == "--grammar":
			if i+1 >= len(args) {
				return nil, usageError()
			}
			name := args[i+1]
			parsed := dmog.ParsedFormats()
			if !slices.Contains(parsed, name) {
				return nil, &exit{fail: inputFail("--grammar takes a format whose documents are parsed (" + namesOf(parsed) + "), not " + strconv.Quote(name)), status: 2}
			}
			options.grammar = name
			i += 2
		case arg == "--render":
			if i+1 >= len(args) {
				return nil, usageError()
			}
			name := args[i+1]
			render, ok := renderNamed(name)
			if !ok {
				return nil, &exit{fail: inputFail("--render takes csv or json, not " + strconv.Quote(name)), status: 2}
			}
			options.render = render
			i += 2
		case arg == "--max-output-bytes":
			if i+1 >= len(args) {
				return nil, usageError()
			}
			n, ok := parseU64(args[i+1])
			if !ok {
				return nil, &exit{fail: inputFail("--max-output-bytes takes a number of bytes, not " + strconv.Quote(args[i+1])), status: 2}
			}
			options.maxOutputBytes = &n
			i += 2
		case strings.HasPrefix(arg, "--"):
			return nil, usageError()
		default:
			files = append(files, arg)
			i++
		}
	}
	if len(files) != 2 {
		return nil, usageError()
	}
	if files[0] == "-" && files[1] == "-" {
		return nil, &exit{fail: inputFail("only one of PROGRAM and INPUT may be - (standard input)"), status: 2}
	}
	options.program, options.input = files[0], files[1]
	return options, nil
}

func renderNamed(name string) (dmog.Render, bool) {
	switch name {
	case "csv":
		return dmog.RenderCSV, true
	case "json":
		return dmog.RenderJSON, true
	}
	return dmog.RenderNone, false
}
