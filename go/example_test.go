// Copyright (c) 2026 tabnas, MIT License

package dmog_test

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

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

// A failure is a *dmog.Fail, whose code a caller branches on.
func ExampleTranslate_failure() {
	input := strings.NewReader(`{"a":`)
	err := dmog.Translate(context.Background(), input, io.Discard, dmog.TranslateOptions{From: "json", To: "yaml"})
	var fail *dmog.Fail
	if errors.As(err, &fail) {
		fmt.Println(fail.Code, fail.CommittedOutput)
	}
	// Output: INPUT_INVALID false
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
