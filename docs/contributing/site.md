# The documentation site

The site at `https://dmog.tabnas.dev` is the Markdown under `docs/`.
That address is the `homepage` of `rs/Cargo.toml` and
`ts/package.json`, and `docs/CNAME` holds its domain. A Rust test,
`rs/tests/site.rs`, builds the site: it renders each page with the
tabnas-markdown crate into `docs/layout.html`, then checks the result.
With `DMOG_SITE_OUT=DIR` set, the test also writes the site into `DIR`.
From `main`, `.github/workflows/pages.yml` publishes what the test
writes. To build the site into a directory of your own, run the test
from `rs/` with the variable set:

```sh
DMOG_SITE_OUT=/tmp/dmog-site cargo test --test site
```

To build the site and view it in a browser, run `tools/site.sh`. It
builds the site into `rs/target/site`, serves that directory at
`http://127.0.0.1:8000/`, and opens the address. A port given as its
argument, as in `tools/site.sh 8001`, replaces 8000. `Ctrl+C` stops the
server. After an edit, run the script again to rebuild.

## Pages and their kinds

A page's kind is its directory, one for each of the four kinds Diátaxis
defines: `docs/tutorials/`, `docs/how-to/`, `docs/reference/`, and
`docs/explanation/`. `STYLE-GUIDE.md` tells a page's kind from its file
name, and this site's pages follow aless's layout instead, so a page's
directory tells its kind. Each directory's `index.md` is navigation, and
so are `docs/index.md` and `docs/404.md`. The section index lists its
pages, which the build adds below the index's own text.

The pages under `docs/contributing/` are for someone working on dmog,
not with it. The build does not publish them.

## Front matter

A page starts with `title` and `description`, each on one line. The
description is one sentence. A page in its section's list also gives
`order`, its place in the list. The how-to guides are listed by group,
so each guide also names its `group`. The groups, and the sentence under
each, are `SECTIONS` in `rs/tests/site.rs`. The layout writes the page's
one `h1`, so the Markdown starts at `##`. A value holds no colon followed
by a space, because Vale reads the front matter as YAML and the build
reads each line as `key: value`.

## Links

A link between pages runs from the site's root, as
`/how-to/install.html` does. A link to a section's index names its
directory, as `/how-to/` does, and a link to the home page is `/`. The
build makes each link relative, so the site reads the same from a
directory on disk as from its domain. `the_site_builds_and_its_links_hold`
checks every link and every `#anchor` against the files the build
writes, and fails on a link that names `index.html`.

## Pages written from the binary

`reference/formats.html` has no Markdown file. The build writes it from
what `dmog formats` prints, so a format added to the command reaches the
reference by itself. `docs/reference/command-line.md` is written by hand,
and `the_command_line_page_shows_the_binarys_usage` holds it to the
binary: its usage fence is what `dmog` prints, and it has a section for
every command and every option the usage names. The build fills
`{{version}}` in a page with the crate's version.

The build also publishes each page as Markdown, at its address with
`.md` for `.html`, and lists them in `llms.txt`.

## Examples

Output on a page is pasted from a real run. A command and its output sit
in a `console` fence, each command after `$ `. On Unix,
`the_console_examples_print_what_the_pages_say` runs every `console`
fence of the home page, the tutorials, the how-to guides, and the
reference, and fails when what dmog prints differs from the page. The
commands of one page run in order, in one directory that holds the files
of `examples/`, which the site also publishes under `/examples/`. A
command's standard error is shown with its standard output, and a page
shows an exit status with `; echo $?`. A command starts with `dmog`, or
with one of `printf`, `cat`, `echo`, or `head`. A line of `...` in the
output stands for any run of lines.

Three comments before a fence change what the tests do with it:

```markdown
<!-- test: file echo.alc -->
<!-- test: quote examples/table.alc -->
<!-- test: skip it installs dmog from npm -->
```

- `file NAME` writes the fence into the page's directory as `NAME`, for
  the commands after it to read.
- `quote PATH` holds the fence to a run of lines of the repository file
  at `PATH`.
- `skip REASON` excuses a fence from being run. The reason names what
  keeps the test away, such as an install or the reader's own files.

`every_quote_is_the_file_it_names` holds every `quote` fence, in the
pages and in the package READMEs alike. A guide to a library quotes
files that the build's own tests run: `ts/test/examples/*.mts`, which
`ts/test/examples.test.ts` runs and holds to their `Output` comments;
the `Example` functions of `go/example_test.go`; and
`rs/tests/library_examples/`, which `rs/tests/library_examples_test.rs`
calls. The example in `rs/README.md` is a doc test, which `rs/src/lib.rs`
takes in from that file.

`every_example_is_run_or_says_why_not` fails on a fence in a tutorial, a
how-to guide, or the reference that is neither a `console` fence nor
under one of these comments. A fence with no language is exempt.
`every_example_names_options_dmog_takes` fails on a `dmog` command that
names an option the usage does not. The build strips the comments from
the pages it publishes.

## Style

Every page and the READMEs follow `STYLE-GUIDE.md`, and the prose gate
and Vale hold them to it: `admin/scripts/prose-gate.json` lists the
pages, and `the_gates_read_every_section` fails when a section's
directory or a tutorial is missing from it. A published page cites
nothing internal, because its reader has dmog and not the repository.

The site is drawn as tabnas.dev is: `docs/style.css` carries tabnas.dev's
design tokens, and `docs/fonts/` its faces, as aless's site does, so a
page requests nothing from anywhere else.
