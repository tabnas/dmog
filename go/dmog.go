// Copyright (c) 2026 tabnas, MIT License

// Package dmog is the library the dmog command is built on. It writes a
// document of any tabnas format in any other, and it checks, explains and
// runs programs in the alchemy language.
//
// A translation streams: Translate and Translation.Run write the output as
// they read the input, through each format's transducer part, unless
// TranslateOptions.Whole asks for the document whole or the format is read
// whole. NewTranslation compiles a translation once, to run over many
// inputs. Formats lists the formats, and FormatsJSON writes them as
// `dmog formats` prints them.
//
// NewProgram compiles a program to run over a JSON document, or over the
// rule passes of a document of another format (ProgramOptions.Grammar), as
// `dmog run` does. Canon, Format, Check, Explain and ExplainJSON answer as
// the command's canon, format, check and explain do.
//
// Every error the package returns is a *Fail, which errors.As reads: its
// code, its message, where it was found, and whether output had already
// been written. A run whose context ends stops with CodeAborted. The
// defaults are the command's, and a nil Limits is DefaultLimits. The
// package opens no file, reads no standard stream, handles no signal, and
// never exits. One format's package looks at the process: PGN's parser,
// when it is built, reads NO_COLOR and whether standard output is a
// terminal, to decide whether its messages carry colour.
package dmog

import (
	"context"
	"encoding/json"
	"io"

	"github.com/tabnas/alchemy/go/shared"
	"github.com/tabnas/dmog/go/internal/translate"
)

// Source is a program's text and the name its failures cite.
type Source struct {
	Name, Text string
}

// Fail is a failure: its code and message, the path, limit, row and column
// where they apply, and whether output had already been written
// (CommittedOutput). Every error the package returns is a *Fail.
type Fail = shared.Fail

// Code is a failure's code, which a caller branches on.
type Code = shared.Code

// The codes a failure carries.
const (
	CodeDSLParseError              = shared.CodeDSLParseError
	CodeDSLTypeError               = shared.CodeDSLTypeError
	CodeStreamReused               = shared.CodeStreamReused
	CodeStreamabilityUnknown       = shared.CodeStreamabilityUnknown
	CodeInputOrderViolation        = shared.CodeInputOrderViolation
	CodeCaptureOverlapUnsupported  = shared.CodeCaptureOverlapUnsupported
	CodeMissingValue               = shared.CodeMissingValue
	CodeDuplicateMember            = shared.CodeDuplicateMember
	CodeInvalidNumber              = shared.CodeInvalidNumber
	CodeProtocolOrderError         = shared.CodeProtocolOrderError
	CodeTargetValueUnrepresentable = shared.CodeTargetValueUnrepresentable
	CodeResourceLimitExceeded      = shared.CodeResourceLimitExceeded
	CodeInputInvalid               = shared.CodeInputInvalid
	CodeOutputFailed               = shared.CodeOutputFailed
	CodeAborted                    = shared.CodeAborted
)

// Limits are a run's limits. A run that would pass one fails with
// CodeResourceLimitExceeded, naming it.
type Limits = shared.Limits

// DefaultLimits is the limits the dmog command runs under. A zero Limits is
// not them.
func DefaultLimits() Limits { return shared.DefaultLimits() }

// FormatInfo is one format, as `dmog formats` lists it. A string is empty
// where the list holds null.
type FormatInfo struct {
	// ID is what TranslateOptions.From and To name the format by.
	ID string `json:"id"`
	// Reads is the shapes the format's documents are read as.
	Reads []string `json:"reads"`
	// Writes is the shape the format writes.
	Writes string `json:"writes"`
	// Root is the root the format's render needs.
	Root string `json:"root"`
	// Schema is the schema the format's events carry.
	Schema string `json:"schema"`
	// Whole is why the format's documents are read whole, where they are.
	Whole string `json:"whole"`
	// Lift, Embed, Render and Transduce are the entries of the parts the
	// format ships.
	Lift      string `json:"lift"`
	Embed     string `json:"embed"`
	Render    string `json:"render"`
	Transduce string `json:"transduce"`
	// Loss is what a document loses when it is written in the format.
	Loss []string `json:"loss"`
}

// Formats is every format, in the order of their ids. The values are the
// caller's.
func Formats() []FormatInfo {
	var formats []FormatInfo
	// FormatInfo is decoded from FormatsJSON, so the two cannot disagree.
	if err := json.Unmarshal([]byte(FormatsJSON()), &formats); err != nil {
		panic("dmog: the formats are not JSON: " + err.Error())
	}
	return formats
}

// FormatsJSON is the formats as `dmog formats` prints them: one JSON array,
// with no newline after it.
func FormatsJSON() string { return translate.FormatsJSON() }

// ParsedFormats is the ids of the formats whose documents are parsed, in the
// order Formats lists them: the formats ProgramOptions.Grammar takes. A
// format whose documents are read only as the tree its package makes of
// them is not among them.
func ParsedFormats() []string {
	var ids []string
	for _, f := range translate.Formats() {
		if f.Parses() {
			ids = append(ids, f.ID())
		}
	}
	return ids
}

// failure is f as an error: a nil *Fail in an error is not a nil error.
func failure(f *Fail) error {
	if f == nil {
		return nil
	}
	return f
}

func limitsOf(given *Limits) Limits {
	if given == nil {
		return DefaultLimits()
	}
	limits := *given
	// Copied, so that the caller's later change reaches no compiled run.
	if given.MaxOutputBytes != nil {
		bytes := *given.MaxOutputBytes
		limits.MaxOutputBytes = &bytes
	}
	return limits
}

// stoppable runs body over r with an abort flag that the end of ctx sets.
func stoppable(ctx context.Context, r io.Reader, body func(io.Reader, *shared.AbortFlag) *Fail) error {
	if ctx.Err() != nil {
		return shared.AbortedFail()
	}
	abort := shared.NewAbortFlag()
	if ctx.Done() != nil {
		stop := context.AfterFunc(ctx, abort.Abort)
		defer stop()
		r = contextReader{ctx: ctx, abort: abort, r: r}
	}
	f := body(r, abort)
	// Whichever stage noticed the flag: a read the context stopped fails as
	// unreadable input.
	if f != nil && f.Code != CodeAborted && abort.IsAborted() {
		aborted := shared.AbortedFail()
		aborted.CommittedOutput = f.CommittedOutput
		f = aborted
	}
	return failure(f)
}

type contextReader struct {
	ctx   context.Context
	abort *shared.AbortFlag
	r     io.Reader
}

func (c contextReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		// The function context.AfterFunc starts may not have run yet.
		c.abort.Abort()
		return 0, err
	}
	return c.r.Read(p)
}
