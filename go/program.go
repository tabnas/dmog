// Copyright (c) 2026 tabnas, MIT License

package dmog

import (
	"context"
	"io"
	"strconv"
	"strings"

	alchemy "github.com/tabnas/alchemy/go"
	"github.com/tabnas/alchemy/go/shared"
	"github.com/tabnas/dmog/go/internal/translate"
	tt "github.com/tabnas/transduce/go"
)

// Render is how what a program's export makes is written out.
type Render int

const (
	// RenderNone writes what the export makes as the program has it: a text
	// as it is, a table as CSV, and JSON events as JSON.
	RenderNone Render = iota
	// RenderCSV writes a table as CSV.
	RenderCSV
	// RenderJSON writes a table as an array of records, and JSON events
	// as JSON.
	RenderJSON
)

// ProgramOptions are how a program runs, as the options of `dmog run` give
// them.
type ProgramOptions struct {
	// Render is how what the export makes is written out.
	Render Render
	// Grammar is the id of a format of ParsedFormats: the program reads the
	// rule passes of its input parsed as that format, as a transducer part
	// does. Empty for a JSON document's events.
	Grammar string
	// Limits are the run's limits. Nil for DefaultLimits.
	Limits *Limits
}

// Program is a program compiled once, to run over many inputs.
type Program struct {
	program *alchemy.Program
	render  alchemy.Renderer
	// grammar is nil for a JSON document.
	grammar *translate.Format
	limits  Limits
}

// NewProgram compiles src to run as o asks. A program that does not check,
// a grammar that is not a format of ParsedFormats, and a renderer the
// program's export cannot take are refused here, before any input is read.
func NewProgram(src Source, o ProgramOptions) (*Program, error) {
	render, f := rendererOf(o.Render)
	if f != nil {
		return nil, f
	}
	p := &Program{render: render, limits: limitsOf(o.Limits)}
	input := alchemy.InputJSONEvents
	if o.Grammar != "" {
		p.grammar = translate.Named(o.Grammar)
		if p.grammar == nil || !p.grammar.Parses() {
			return nil, shared.InputFail("ProgramOptions.Grammar takes a format whose documents are parsed (" +
				translate.ParserNames() + "), not " + strconv.Quote(o.Grammar))
		}
		input = alchemy.InputParserEvents
	}
	p.program, f = alchemy.CompileWith(src.Text, src.Name, input, tt.Routers(), translate.Renderers())
	if f != nil {
		return nil, f
	}
	// A sink made and dropped, so that a renderer the export cannot take is
	// refused before the caller opens the input.
	if p.grammar != nil {
		_, f = p.program.ParserSink(io.Discard, p.render, p.limits, nil)
	} else {
		_, f = p.program.Sink(io.Discard, p.render, p.limits, nil)
	}
	if f != nil {
		return nil, f
	}
	return p, nil
}

func rendererOf(r Render) (alchemy.Renderer, *Fail) {
	switch r {
	case RenderNone:
		return alchemy.RenderDefault, nil
	case RenderCSV:
		return alchemy.RenderCSV, nil
	case RenderJSON:
		return alchemy.RenderJSON, nil
	}
	return alchemy.RenderDefault, shared.InputFail("ProgramOptions.Render takes RenderNone, RenderCSV or RenderJSON, not " +
		strconv.Itoa(int(r)))
}

// Run runs the program over the input it reads from r, writing its output
// to w as it goes. A failure found after output was written says so
// (Fail.CommittedOutput).
func (p *Program) Run(ctx context.Context, r io.Reader, w io.Writer) error {
	return stoppable(ctx, r, func(r io.Reader, abort *shared.AbortFlag) *Fail { return p.run(r, w, abort) })
}

func (p *Program) run(r io.Reader, w io.Writer, abort *shared.AbortFlag) *Fail {
	program := p.program.WithAbort(abort)
	metrics := shared.NewMetrics()
	if p.grammar != nil {
		sink, f := program.ParserSink(w, p.render, p.limits, metrics)
		if f != nil {
			return f
		}
		return runPasses(p.grammar, sink, r, p.limits, abort, metrics)
	}
	sink, f := program.Sink(w, p.render, p.limits, metrics)
	if f != nil {
		return f
	}
	return runDocument(sink, r, p.limits, abort, metrics)
}

// RunString is Run over the input's text, answering the output's. On a
// failure the text is what was written before it.
func (p *Program) RunString(ctx context.Context, input string) (string, error) {
	var out strings.Builder
	err := p.Run(ctx, strings.NewReader(input), &out)
	return out.String(), err
}

// runDocument reads JSON through its transducer part, so that the document
// streams and a number keeps its lexeme.
func runDocument(sink shared.Sink, r io.Reader, limits Limits, abort *shared.AbortFlag, metrics *shared.Metrics) *Fail {
	json := translate.Named("json")
	if json == nil {
		return shared.InputFail("no JSON grammar to read the input")
	}
	part, f := json.TransducerProgram()
	if f != nil {
		return f
	}
	if part == nil {
		return shared.InputFail("the JSON grammar ships no transducer part")
	}
	head, f := part.WithAbort(abort).ParserSinkInto(sink, limits, metrics)
	if f != nil {
		return f
	}
	return runPasses(json, head, r, limits, abort, metrics)
}

func runPasses(format *translate.Format, sink shared.ParserSink, r io.Reader, limits Limits, abort *shared.AbortFlag, metrics *shared.Metrics) *Fail {
	source, f := format.PassesFrom(r)
	if f == nil {
		_, f = format.Pruned(source).Limits(limits).Abort(abort).Metrics(metrics).Run(sink)
	}
	// A failure the source found knows nothing of the output; the writer's
	// count does.
	if f != nil && metrics.OutputBytes.Load() > 0 && !f.CommittedOutput {
		f.Committed()
	}
	return f
}

// Canon is src in canonical form, as `dmog canon` prints it.
func Canon(src Source) (string, error) {
	program, f := alchemy.ParseFile(src.Text, src.Name)
	if f != nil {
		return "", f
	}
	text := alchemy.Canonical(program)
	if text != "" {
		text += "\n"
	}
	return text, nil
}

// Format is src in layout form, as `dmog format` prints it.
func Format(src Source) (string, error) {
	program, f := alchemy.ParseFile(src.Text, src.Name)
	if f != nil {
		return "", f
	}
	return alchemy.Format(program), nil
}

// Check parses, desugars, resolves and checks src, and builds its plan, as
// `dmog check` does: nil when the program checks.
func Check(src Source) error {
	_, f := compile(src)
	return failure(f)
}

// Explain is the plan report of src, as `dmog explain` prints it.
func Explain(src Source) (string, error) {
	program, f := compile(src)
	if f != nil {
		return "", f
	}
	return program.Explain(), nil
}

// ExplainJSON is the plan report of src as one JSON object.
func ExplainJSON(src Source) (string, error) {
	program, f := compile(src)
	if f != nil {
		return "", f
	}
	return alchemy.EncodeJSON(program.ExplainJSON()), nil
}

func compile(src Source) (*alchemy.Program, *Fail) {
	return alchemy.Compile(src.Text, src.Name, tt.Routers(), translate.Renderers())
}
