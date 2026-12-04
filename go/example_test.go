// Copyright (c) 2026 tabnas, MIT License

package dmog_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	dmog "github.com/tabnas/dmog/go"
)

func ExampleTranslate() {
	input := strings.NewReader("a: 1\nb: [x, y]\n")
	err := dmog.Translate(context.Background(), input, os.Stdout, dmog.TranslateOptions{From: "yaml", To: "json"})
	if err != nil {
		fmt.Println(err)
	}
	// Output: {"a":1,"b":["x","y"]}
}

// A translation compiled once runs over many inputs.
func ExampleNewTranslation() {
	translation, err := dmog.NewTranslation(dmog.TranslateOptions{From: "csv", To: "json"})
	if err != nil {
		fmt.Println(err)
		return
	}
	for _, input := range []string{"name,age\nAda,36\n", "name\nAlan\n"} {
		output, err := translation.RunString(context.Background(), input)
		if err != nil {
			fmt.Println(err)
		}
		fmt.Print(output)
	}
	// Output:
	// [{"name":"Ada","age":"36"}]
	// [{"name":"Alan"}]
}

// A translation compiled once reads a file as it writes the output.
func ExampleTranslation_Run() {
	translation, err := dmog.NewTranslation(dmog.TranslateOptions{From: "yaml", To: "toml"})
	if err != nil {
		fmt.Println(err)
		return
	}
	input, err := os.Open("testdata/server.yaml")
	if err != nil {
		fmt.Println(err)
		return
	}
	defer input.Close()
	if err := translation.Run(context.Background(), input, os.Stdout); err != nil {
		fmt.Println(err)
	}
	// Output:
	// "server" = { "host" = "example.com", "port" = 8080, "tls" = true }
	// "paths" = [ "/api", "/health" ]
}

// endless is a JSON array that never ends: [0,0,0,...
type endless struct{ n int }

func (e *endless) Read(p []byte) (int, error) {
	for i := range p {
		switch {
		case e.n == 0:
			p[i] = '['
		case e.n%2 == 1:
			p[i] = '0'
		default:
			p[i] = ','
		}
		e.n++
	}
	return len(p), nil
}

// A run whose context ends stops, and fails with CodeAborted.
func ExampleTranslation_Run_cancel() {
	translation, err := dmog.NewTranslation(dmog.TranslateOptions{From: "json", To: "yaml"})
	if err != nil {
		fmt.Println(err)
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	err = translation.Run(ctx, &endless{}, io.Discard)
	var fail *dmog.Fail
	if errors.As(err, &fail) {
		fmt.Println(fail.Code)
	}
	// Output: ABORTED
}

// A failure is a *dmog.Fail: its code, where it was found, and whether
// output had been written before it.
func ExampleTranslate_failure() {
	input := strings.NewReader(`{"a":`)
	err := dmog.Translate(context.Background(), input, io.Discard, dmog.TranslateOptions{From: "json", To: "yaml"})
	var fail *dmog.Fail
	if !errors.As(err, &fail) {
		fmt.Println(err)
		return
	}
	if fail.Code == dmog.CodeInputInvalid {
		fmt.Println("not JSON, at line", fail.Row)
	}
	fmt.Println(fail.CommittedOutput)
	object, _ := json.Marshal(fail)
	fmt.Println(string(object))
	// Output:
	// not JSON, at line 1
	// false
	// {"code":"INPUT_INVALID","message":"unexpected: unexpected character(s):","row":1,"col":6,"output":"none"}
}

// A limit is set on a copy of DefaultLimits. A run that reaches it fails
// with CodeResourceLimitExceeded, naming it.
func ExampleTranslation_RunString_limit() {
	limits := dmog.DefaultLimits()
	most := uint64(16)
	limits.MaxOutputBytes = &most
	translation, err := dmog.NewTranslation(dmog.TranslateOptions{From: "csv", To: "json", Limits: &limits})
	if err != nil {
		fmt.Println(err)
		return
	}
	_, err = translation.RunString(context.Background(), "name\nAda\nAlan\n")
	var fail *dmog.Fail
	if errors.As(err, &fail) {
		fmt.Println(fail.Code, fail.Limit.Name, fail.CommittedOutput)
	}
	// Output: RESOURCE_LIMIT_EXCEEDED max_output_bytes false
}

// A program binds a table to the columns its document describes, and the
// table is rendered as JSON records.
func ExampleProgram() {
	table := dmog.Source{Name: "table.alc", Text: `def column-from-meta [source]
  record
    entry :label (get "title" source)
    entry :source
      as-path
        get "path" source

def binding
  record
    entry :columns
      path "fields"
    entry :rows
      path "records" each-index
    entry :column column-from-meta

def export [input]
  table-from-json binding input
`}
	program, err := dmog.NewProgram(table, dmog.ProgramOptions{Render: dmog.RenderJSON})
	if err != nil {
		fmt.Println(err)
		return
	}
	input := `{"fields":[{"title":"Name","path":["name"]}],"records":[{"name":"Ada"},{"name":"Alan"}]}`
	output, err := program.RunString(context.Background(), input)
	if err != nil {
		fmt.Println(err)
	}
	fmt.Print(output)
	// Output: [{"Name":"Ada"},{"Name":"Alan"}]
}

func ExampleCanon() {
	canon, err := dmog.Canon(dmog.Source{Name: "echo.alc", Text: "def export [input]\n  pipe input\n    json\n"})
	if err != nil {
		fmt.Println(err)
	}
	fmt.Print(canon)
	// Output: (def export [input] (pipe input json))
}

func ExampleCheck() {
	err := dmog.Check(dmog.Source{Name: "bad.alc", Text: "def export [input]\n  nope input\n"})
	var fail *dmog.Fail
	if errors.As(err, &fail) {
		fmt.Println(fail.Code)
	}
	// Output: DSL_TYPE_ERROR
}
