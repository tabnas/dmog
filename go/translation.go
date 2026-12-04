// Copyright (c) 2026 tabnas, MIT License

package dmog

import (
	"context"
	"io"
	"strconv"
	"strings"

	alchemy "github.com/tabnas/alchemy/go"
	"github.com/tabnas/alchemy/go/shared"
	at "github.com/tabnas/alchemy/go/translate"
	"github.com/tabnas/dmog/go/internal/translate"
)

// TranslateOptions are what a translation is asked, as the options of
// `dmog translate` give them.
type TranslateOptions struct {
	// From is the id of the format the input is read as, and To the id of
	// the format it is written in, as Formats lists them.
	From, To string
	// Path is the value to translate in place of the whole document: a JSON
	// array of keys and indexes, such as ["people",0]. Empty for the whole
	// document.
	Path string
	// Key is the member a root is wrapped under, for a format whose
	// document must be an object. Nil for the default, items; an empty key
	// is a key.
	Key *string
	// With is a program run over the input first, whose export's JSON
	// events or table are written in To. Nil for none.
	With *Source
	// Whole reads the input whole, as its format's value, rather than
	// streaming it through the format's transducer part: the way to read a
	// document the part refuses part way.
	Whole bool
	// Limits are the run's limits. Nil for DefaultLimits.
	Limits *Limits
}

// Translation is a translation compiled once, to run over many inputs.
type Translation struct {
	request  translate.Request
	compiled *translate.Compiled
}

// NewTranslation compiles the translation o asks for. An unknown format, a
// path that does not parse and a program that does not check are refused
// here, before any input is read.
func NewTranslation(o TranslateOptions) (*Translation, error) {
	from, f := formatNamed("TranslateOptions.From", o.From)
	if f != nil {
		return nil, f
	}
	to, f := formatNamed("TranslateOptions.To", o.To)
	if f != nil {
		return nil, f
	}
	request := translate.Request{
		From:    from,
		To:      to,
		Options: at.DefaultOptions(),
		Whole:   o.Whole,
		Limits:  limitsOf(o.Limits),
	}
	if o.Key != nil {
		request.Options.Key = *o.Key
	}
	if o.Path != "" {
		path, f := translate.ParsePath(o.Path, request.Limits)
		if f != nil {
			return nil, f
		}
		request.Path = path
	}
	if o.With != nil {
		request.Program = &alchemy.Source{File: o.With.Name, Text: o.With.Text}
	}
	compiled, f := translate.Compile(&request)
	if f != nil {
		return nil, f
	}
	return &Translation{request: request, compiled: compiled}, nil
}

func formatNamed(option, id string) (*translate.Format, *Fail) {
	if format := translate.Named(id); format != nil {
		return format, nil
	}
	return nil, shared.InputFail(option + " takes " + translate.Names() + ", not " + strconv.Quote(id))
}

// Run reads the input from r and writes it to w as it reads it. A failure
// found after output was written says so (Fail.CommittedOutput), since the
// output cannot be taken back.
func (t *Translation) Run(ctx context.Context, r io.Reader, w io.Writer) error {
	return stoppable(ctx, r, func(r io.Reader, abort *shared.AbortFlag) *Fail { return t.run(r, w, abort) })
}

func (t *Translation) run(r io.Reader, w io.Writer, abort *shared.AbortFlag) *Fail {
	request := t.request
	request.Abort = abort
	return translate.RunDocument(&request, t.compiled, translate.ReaderDocument(r), w, nil)
}

// RunString is Run over the input's text, answering the output's. On a
// failure the text is what was written before it.
func (t *Translation) RunString(ctx context.Context, input string) (string, error) {
	var out strings.Builder
	err := t.Run(ctx, strings.NewReader(input), &out)
	return out.String(), err
}

// Translate compiles the translation o asks for and runs it once, from r to
// w.
func Translate(ctx context.Context, r io.Reader, w io.Writer, o TranslateOptions) error {
	t, err := NewTranslation(o)
	if err != nil {
		return err
	}
	return t.Run(ctx, r, w)
}
