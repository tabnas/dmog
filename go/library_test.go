// Copyright (c) 2026 tabnas, MIT License

package dmog

// library_test.go: the shared library cases (test/library.json), which the
// Rust and TypeScript libraries run too, each through every form it has:
// here a string (RunString), a reader and a writer (Run), and for a
// translation the one call that compiles and runs (Translate). And what the
// cases cannot say: a context that ends, the formats as values, and the
// options the command refuses before it reads anything.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/iotest"
	"time"

	"github.com/tabnas/alchemy/go/shared"
	tabnasjson "github.com/tabnas/json/go"
)

// libraryCase is one case of test/library.json.
type libraryCase struct {
	Name    string `json:"name"`
	Call    string `json:"call"`
	Options struct {
		From           string      `json:"from"`
		To             string      `json:"to"`
		Path           string      `json:"path"`
		Key            *string     `json:"key"`
		With           *caseSource `json:"with"`
		Whole          bool        `json:"whole"`
		Render         string      `json:"render"`
		Grammar        string      `json:"grammar"`
		MaxOutputBytes *uint64     `json:"max_output_bytes"`
	} `json:"options"`
	Source *caseSource `json:"source"`
	Input  string      `json:"input"`
	Output *string     `json:"output"`
	Fail   *struct {
		Code    string  `json:"code"`
		Message *string `json:"message"`
		// Partial is the output written before the failure.
		Partial *string `json:"partial"`
	} `json:"fail"`
	Count *int `json:"count"`
}

type caseSource struct {
	Name string `json:"name"`
	Text string `json:"text"`
}

func (s *caseSource) source() Source { return Source{Name: s.Name, Text: s.Text} }

func libraryCases(t *testing.T) []libraryCase {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "test", "library.json"))
	if err != nil {
		t.Fatalf("cannot read the library cases: %v", err)
	}
	var file struct {
		Cases []libraryCase `json:"cases"`
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	// A field this runner does not know would otherwise hold nothing.
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&file); err != nil {
		t.Fatalf("the library cases do not decode: %v", err)
	}
	if len(file.Cases) == 0 {
		t.Fatal("test/library.json holds no case")
	}
	return file.Cases
}

func (c *libraryCase) limits() *Limits {
	limits := DefaultLimits()
	limits.MaxOutputBytes = c.Options.MaxOutputBytes
	return &limits
}

func (c *libraryCase) translateOptions() TranslateOptions {
	o := TranslateOptions{
		From:   c.Options.From,
		To:     c.Options.To,
		Path:   c.Options.Path,
		Key:    c.Options.Key,
		Whole:  c.Options.Whole,
		Limits: c.limits(),
	}
	if c.Options.With != nil {
		with := c.Options.With.source()
		o.With = &with
	}
	return o
}

func (c *libraryCase) programOptions() ProgramOptions {
	render := Render(-1)
	switch c.Options.Render {
	case "":
		render = RenderNone
	case "csv":
		render = RenderCSV
	case "json":
		render = RenderJSON
	}
	return ProgramOptions{Render: render, Grammar: c.Options.Grammar, Limits: c.limits()}
}

// form is one way of making a call: what it wrote, and its failure.
type form struct {
	name string
	call func() (string, error)
}

// forms is every form a case's call has.
func (c *libraryCase) forms(t *testing.T) []form {
	t.Helper()
	ctx := context.Background()
	needSource := func() Source {
		t.Helper()
		if c.Source == nil {
			t.Fatalf("%s: a %s case needs a source", c.Name, c.Call)
		}
		return c.Source.source()
	}
	switch c.Call {
	case "translate":
		o := c.translateOptions()
		return []form{
			{"RunString", func() (string, error) {
				translation, err := NewTranslation(o)
				if err != nil {
					return "", err
				}
				return translation.RunString(ctx, c.Input)
			}},
			{"Run", func() (string, error) {
				translation, err := NewTranslation(o)
				if err != nil {
					return "", err
				}
				var out bytes.Buffer
				err = translation.Run(ctx, iotest.OneByteReader(strings.NewReader(c.Input)), &out)
				return out.String(), err
			}},
			{"Translate", func() (string, error) {
				var out bytes.Buffer
				err := Translate(ctx, strings.NewReader(c.Input), &out, o)
				return out.String(), err
			}},
		}
	case "program":
		src, o := needSource(), c.programOptions()
		return []form{
			{"RunString", func() (string, error) {
				program, err := NewProgram(src, o)
				if err != nil {
					return "", err
				}
				return program.RunString(ctx, c.Input)
			}},
			{"Run", func() (string, error) {
				program, err := NewProgram(src, o)
				if err != nil {
					return "", err
				}
				var out bytes.Buffer
				err = program.Run(ctx, iotest.OneByteReader(strings.NewReader(c.Input)), &out)
				return out.String(), err
			}},
		}
	case "canon":
		return []form{{"Canon", func() (string, error) { return Canon(needSource()) }}}
	case "format":
		return []form{{"Format", func() (string, error) { return Format(needSource()) }}}
	case "check":
		return []form{{"Check", func() (string, error) { return "", Check(needSource()) }}}
	case "explain":
		return []form{{"Explain", func() (string, error) { return Explain(needSource()) }}}
	case "explain-json":
		return []form{{"ExplainJSON", func() (string, error) { return ExplainJSON(needSource()) }}}
	}
	t.Fatalf("%s: no call is named %q", c.Name, c.Call)
	return nil
}

func TestTheSharedLibraryCases(t *testing.T) {
	for _, c := range libraryCases(t) {
		if c.Call == "formats" {
			if c.Count == nil {
				t.Fatalf("%s: a formats case needs a count", c.Name)
			}
			if got := len(Formats()); got != *c.Count {
				t.Errorf("%s: %d formats, want %d", c.Name, got, *c.Count)
			}
			continue
		}
		if (c.Output == nil) == (c.Fail == nil) {
			t.Fatalf("%s: a case holds an output or a failure, one of them", c.Name)
		}
		for _, f := range c.forms(t) {
			out, err := f.call()
			at := c.Name + " (" + f.name + ")"
			if c.Output != nil {
				if err != nil {
					t.Errorf("%s: %v", at, err)
				} else if out != *c.Output {
					t.Errorf("%s: wrote %q, want %q", at, out, *c.Output)
				}
				continue
			}
			var fail *Fail
			if !errors.As(err, &fail) {
				t.Errorf("%s: %v, want a *Fail with %s; wrote %q", at, err, c.Fail.Code, out)
				continue
			}
			if fail.Code.String() != c.Fail.Code {
				t.Errorf("%s: %v, want %s", at, fail, c.Fail.Code)
			}
			if c.Fail.Message != nil && fail.Message != *c.Fail.Message {
				t.Errorf("%s: the message is %q, want %q", at, fail.Message, *c.Fail.Message)
			}
			if c.Fail.Partial != nil {
				if out != *c.Fail.Partial {
					t.Errorf("%s: wrote %q before the failure, want %q", at, out, *c.Fail.Partial)
				}
				if fail.CommittedOutput != (*c.Fail.Partial != "") {
					t.Errorf("%s: CommittedOutput is %t after %q", at, fail.CommittedOutput, out)
				}
			}
		}
	}
}

// documentOf is a JSON array of n records, long enough to be read in many
// windows.
func documentOf(n int) string {
	var b strings.Builder
	b.WriteByte('[')
	for i := range n {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(`{"id":1,"name":"a record of the document"}`)
	}
	b.WriteByte(']')
	return b.String()
}

// cancelling reads r, and cancels its context once it has given the first
// chunk of it.
type cancelling struct {
	r      io.Reader
	cancel context.CancelFunc
	read   int
}

func (c *cancelling) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.read += n
	c.cancel()
	return n, err
}

// runs is the translations and programs the cancellation tests run, each
// over a JSON document: through a transducer part, read whole, through
// JSON's part into a program, and over JSON's rule passes.
func runs(t *testing.T) map[string]func(context.Context, io.Reader, io.Writer) error {
	t.Helper()
	streamed := mustTranslate(t, TranslateOptions{From: "json", To: "yaml"})
	whole := mustTranslate(t, TranslateOptions{From: "json", To: "yaml", Whole: true})
	echo := mustProgram(t, Source{Name: "echo.alc", Text: "def export [input] input\n"}, ProgramOptions{})
	passes := mustProgram(t, Source{Name: "transducer.alc", Text: jsonTransducer}, ProgramOptions{Grammar: "json"})
	return map[string]func(context.Context, io.Reader, io.Writer) error{
		"a translation":            streamed.Run,
		"a translation read whole": whole.Run,
		"a program":                echo.Run,
		"a program over passes":    passes.Run,
	}
}

func mustTranslate(t *testing.T, o TranslateOptions) *Translation {
	t.Helper()
	translation, err := NewTranslation(o)
	if err != nil {
		t.Fatal(err)
	}
	return translation
}

func mustProgram(t *testing.T, src Source, o ProgramOptions) *Program {
	t.Helper()
	program, err := NewProgram(src, o)
	if err != nil {
		t.Fatal(err)
	}
	return program
}

// jsonTransducer is JSON's transducer part as its module spells it: the
// library's transduce-tree over the JSON grammar's rules.
const jsonTransducer = "def export [input]\n  transduce-tree\n    record\n      entry :map (record (entry :container :object))\n      entry :list (record (entry :container :array))\n      entry :pair (record (entry :key 0))\n      entry :val (record (entry :scalar 0))\n    input\n"

func wantAborted(t *testing.T, at string, err error) *Fail {
	t.Helper()
	var fail *Fail
	if !errors.As(err, &fail) || fail.Code != CodeAborted {
		t.Errorf("%s: %v, want %s", at, err, CodeAborted)
		return nil
	}
	return fail
}

// A context that has ended stops a run before it reads or writes anything.
func TestAnEndedContextStopsARunBeforeItStarts(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	for name, run := range runs(t) {
		input := &cancelling{r: strings.NewReader("[1]"), cancel: func() {}}
		var out bytes.Buffer
		if fail := wantAborted(t, name, run(ctx, input, &out)); fail != nil && (fail.CommittedOutput || out.Len() > 0 || input.read > 0) {
			t.Errorf("%s: read %d bytes and wrote %q", name, input.read, out.String())
		}
	}
}

// A context that ends while a run reads its input stops the run with
// ABORTED, long before the input ends, whichever route reads it.
func TestAContextThatEndsStopsARunAsAborted(t *testing.T) {
	document := documentOf(100_000)
	for name, run := range runs(t) {
		ctx, cancel := context.WithCancel(context.Background())
		input := &cancelling{r: strings.NewReader(document), cancel: cancel}
		wantAborted(t, name, run(ctx, input, io.Discard))
		if input.read >= len(document) {
			t.Errorf("%s: read the whole document, %d bytes, after its context ended", name, input.read)
		}
		cancel()
	}
}

// firstWrite is what a run wrote, and closes started at its first byte.
type firstWrite struct {
	bytes.Buffer
	started chan struct{}
}

func (w *firstWrite) Write(p []byte) (int, error) {
	if w.Len() == 0 && len(p) > 0 {
		close(w.started)
	}
	return w.Buffer.Write(p)
}

// A run writes before its input ends: the input is held open after half a
// long document, and the run has written by then; the other half follows,
// and the run ends as one over the whole document does.
func TestARunWritesBeforeItsInputEnds(t *testing.T) {
	if !tabnasjson.Make().Config().Window {
		t.Skip("github.com/tabnas/json/go declares no Lex.Window in this build")
	}
	document := documentOf(8000)
	first, rest := document[:len(document)/2], document[len(document)/2:]
	for name, run := range map[string]func(context.Context, io.Reader, io.Writer) error{
		"a translation": mustTranslate(t, TranslateOptions{From: "json", To: "json"}).Run,
		"a program":     mustProgram(t, Source{Name: "echo.alc", Text: "def export [input] input\n"}, ProgramOptions{}).Run,
	} {
		input, feed := io.Pipe()
		out := &firstWrite{started: make(chan struct{})}
		early := make(chan bool, 1)
		go func() {
			io.WriteString(feed, first)
			select {
			case <-out.started:
				early <- true
			case <-time.After(60 * time.Second):
				early <- false
			}
			io.WriteString(feed, rest)
			feed.Close()
		}()
		err := run(context.Background(), input, out)
		input.Close()
		if !<-early {
			t.Errorf("%s wrote nothing in 60 s of half a document", name)
		}
		if err != nil || out.String() != document+"\n" {
			t.Errorf("%s: %v, and wrote %d bytes of the %d of the document", name, err, out.Len(), len(document)+1)
		}
	}
}

// A failure after output was written says so, and what was written is the
// start of the document, which a translation from JSON to JSON writes as it
// was.
func TestAFailureAfterOutputSaysSo(t *testing.T) {
	if !tabnasjson.Make().Config().Window {
		t.Skip("github.com/tabnas/json/go declares no Lex.Window in this build")
	}
	good := documentOf(8000)
	bad := good[:len(good)-1] + ",x]"
	out, err := mustTranslate(t, TranslateOptions{From: "json", To: "json"}).RunString(context.Background(), bad)
	var fail *Fail
	if !errors.As(err, &fail) || fail.Code != CodeInputInvalid || !fail.CommittedOutput || out == "" || !strings.HasPrefix(good, out) {
		t.Errorf("%v, after %d bytes written", err, len(out))
	}
}

// The abort flag reaches the stages of every route: a run whose flag is set
// before it starts stops as ABORTED without the context's help, having
// written nothing.
func TestTheAbortFlagStopsEveryRoute(t *testing.T) {
	set := shared.NewAbortFlag()
	set.Abort()
	document := documentOf(1000)
	echo := Source{Name: "echo.alc", Text: "def export [input] input\n"}
	transducer := Source{Name: "transducer.alc", Text: jsonTransducer}
	for _, c := range []struct {
		name, input string
		run         func(io.Reader, io.Writer, *shared.AbortFlag) *Fail
	}{
		{"through a transducer part", document, mustTranslate(t, TranslateOptions{From: "json", To: "yaml"}).run},
		{"read whole", document, mustTranslate(t, TranslateOptions{From: "json", To: "json", Whole: true}).run},
		{"under a path", document, mustTranslate(t, TranslateOptions{From: "json", To: "yaml", Path: "[1]"}).run},
		{"as a tree", "1+2*3", mustTranslate(t, TranslateOptions{From: "expr", To: "json"}).run},
		{"a program", document, mustProgram(t, echo, ProgramOptions{}).run},
		{"a program over passes", document, mustProgram(t, transducer, ProgramOptions{Grammar: "json"}).run},
	} {
		var out bytes.Buffer
		if f := c.run(strings.NewReader(c.input), &out, set); f == nil || f.Code != CodeAborted || out.Len() > 0 {
			t.Errorf("%s: %v, and wrote %d bytes", c.name, f, out.Len())
		}
	}
}

// Formats is FormatsJSON's entries as values, field for field, with an
// empty string where an entry holds null, and each call's values are the
// caller's.
func TestFormatsAgreesWithFormatsJSON(t *testing.T) {
	var entries []map[string]any
	if err := json.Unmarshal([]byte(FormatsJSON()), &entries); err != nil {
		t.Fatal(err)
	}
	formats := Formats()
	if len(formats) != len(entries) || len(formats) == 0 {
		t.Fatalf("%d formats, %d entries", len(formats), len(entries))
	}
	text := func(value any) string {
		if value == nil {
			return ""
		}
		return value.(string)
	}
	list := func(value any) []string {
		strs := []string{}
		for _, item := range value.([]any) {
			strs = append(strs, item.(string))
		}
		return strs
	}
	fields := []string{"id", "reads", "writes", "root", "schema", "whole", "lift", "embed", "render", "transduce", "loss"}
	for i, f := range formats {
		entry := entries[i]
		var keys []string
		for key := range entry {
			keys = append(keys, key)
		}
		slices.Sort(keys)
		if want := slices.Sorted(slices.Values(fields)); !slices.Equal(keys, want) {
			t.Errorf("%s: the entry's keys are %v, FormatInfo's %v", f.ID, keys, want)
		}
		for _, required := range []string{"id", "writes", "root", "render"} {
			if entry[required] == nil {
				t.Errorf("%s: %s is null", f.ID, required)
			}
		}
		got := []string{f.ID, f.Writes, f.Root, f.Schema, f.Whole, f.Lift, f.Embed, f.Render, f.Transduce}
		want := []string{text(entry["id"]), text(entry["writes"]), text(entry["root"]), text(entry["schema"]),
			text(entry["whole"]), text(entry["lift"]), text(entry["embed"]), text(entry["render"]), text(entry["transduce"])}
		if !slices.Equal(got, want) || !slices.Equal(f.Reads, list(entry["reads"])) || !slices.Equal(f.Loss, list(entry["loss"])) {
			t.Errorf("%s: %+v, but `dmog formats` lists %v", f.ID, f, entry)
		}
	}
	formats[0].ID, formats[0].Reads[0] = "changed", "changed"
	if again := Formats(); again[0].ID == "changed" || again[0].Reads[0] == "changed" {
		t.Error("a caller's change to Formats' values reaches the next caller")
	}
}

// ParsedFormats is the formats a program's grammar takes, in Formats'
// order; any other format, or none, is refused before the program is
// compiled.
func TestParsedFormatsAreWhatAProgramsGrammarTakes(t *testing.T) {
	parsed := ParsedFormats()
	var ids []string
	for _, f := range Formats() {
		ids = append(ids, f.ID)
	}
	transducer := Source{Name: "transducer.alc", Text: jsonTransducer}
	for _, id := range append(ids, "nope") {
		_, err := NewProgram(transducer, ProgramOptions{Grammar: id})
		var fail *Fail
		switch {
		case slices.Contains(parsed, id):
			if err != nil {
				t.Errorf("%s: %v", id, err)
			}
		case !errors.As(err, &fail) || fail.Code != CodeInputInvalid ||
			!strings.HasPrefix(fail.Message, "ProgramOptions.Grammar takes a format whose documents are parsed ("):
			t.Errorf("%s: %v, want the grammar refused", id, err)
		}
	}
	if len(parsed) == 0 || len(parsed) == len(ids) || !slices.IsSortedFunc(parsed, func(a, b string) int {
		return slices.Index(ids, a) - slices.Index(ids, b)
	}) {
		t.Errorf("ParsedFormats is %v, of %v", parsed, ids)
	}
	// Over a format's rule passes: JSON's transducer part writes the
	// document again, each number as it was spelled.
	doc := `{"a":[1,2.50,"x",{"b":null}],"c":{},"e":1e21}`
	out, err := mustProgram(t, transducer, ProgramOptions{Grammar: "json"}).RunString(context.Background(), doc)
	if err != nil || out != doc+"\n" {
		t.Errorf("%q, %v", out, err)
	}
}

// The options the command refuses on its command line are refused by the
// library too, as INPUT_INVALID, before any input is read: no format, an
// unknown one, a path that names no value, and a renderer that is none of
// the three; a renderer the program cannot take is refused as its own.
func TestABadOptionIsRefusedBeforeAnyInputIsRead(t *testing.T) {
	for _, o := range []TranslateOptions{
		{},
		{From: "json"},
		{To: "json"},
		{From: "nope", To: "json"},
		{From: "json", To: "nope"},
		{From: "json", To: "json", Path: "{}"},
		{From: "json", To: "json", Path: "[1.5]"},
	} {
		_, err := NewTranslation(o)
		var fail *Fail
		if !errors.As(err, &fail) || fail.Code != CodeInputInvalid {
			t.Errorf("%+v: %v", o, err)
		}
	}
	echo := Source{Name: "echo.alc", Text: "def export [input] input\n"}
	for _, render := range []Render{-1, RenderJSON + 1} {
		_, err := NewProgram(echo, ProgramOptions{Render: render})
		var fail *Fail
		if !errors.As(err, &fail) || fail.Code != CodeInputInvalid {
			t.Errorf("Render(%d): %v", render, err)
		}
	}
	text := Source{Name: "text.alc", Text: "def export [input] \"text\"\n"}
	for _, c := range []struct {
		src    Source
		render Render
		prefix string
	}{
		{echo, RenderCSV, "protocol_mismatch: "},
		{text, RenderJSON, "render_of_text: "},
	} {
		_, err := NewProgram(c.src, ProgramOptions{Render: c.render})
		var fail *Fail
		if !errors.As(err, &fail) || fail.Code != CodeDSLTypeError || !strings.HasPrefix(fail.Message, c.prefix) {
			t.Errorf("%s: %v", c.src.Name, err)
		}
	}
}

// A nil key is the default, and an empty key is a key; the limits given are
// copied, so a later change to them reaches no compiled translation.
func TestTheKeyAndTheLimitsAreTheCallers(t *testing.T) {
	ctx := context.Background()
	empty := ""
	for _, c := range []struct {
		key  *string
		want string
	}{{nil, `"items" = 1.50` + "\n"}, {&empty, `"" = 1.50` + "\n"}} {
		out, err := mustTranslate(t, TranslateOptions{From: "json", To: "toml", Key: c.key}).RunString(ctx, "1.50")
		if err != nil || out != c.want {
			t.Errorf("%q, %v", out, err)
		}
	}
	limits := DefaultLimits()
	five := uint64(5)
	limits.MaxOutputBytes = &five
	translation := mustTranslate(t, TranslateOptions{From: "json", To: "json", Limits: &limits})
	five = 1 << 20
	limits.MaxOutputBytes = nil
	_, err := translation.RunString(ctx, `{"a":"a long enough value"}`)
	var fail *Fail
	if !errors.As(err, &fail) || fail.Code != CodeResourceLimitExceeded {
		t.Errorf("%v", err)
	}
}
