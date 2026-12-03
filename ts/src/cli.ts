/* Copyright (c) 2026 tabnas, MIT License */

// The `dmog` command (the Rust binary is rs/src/bin/dmog.rs), run by
// `bin/dmog`, over the library's synchronous functions (./index). This file
// parses the command line, reads files and standard input through
// descriptors, writes standard output, and turns a failure into its report
// and exit status.
//
//   dmog canon FILE       print the program in canonical form
//   dmog format FILE      print the program in layout form
//   dmog check FILE       parse, desugar, resolve, check and build the plan; print nothing and exit 0
//   dmog explain FILE     print the plan report
//   dmog run [--grammar FORMAT] [--render csv|json] [--max-output-bytes N] PROGRAM INPUT
//                         run the program over the JSON document INPUT; with --grammar, over
//                         the rule passes of INPUT parsed as FORMAT (a transducer part's input)
//   dmog translate --from FORMAT --to FORMAT [--path PATH] [--key KEY]
//                  [--with PROGRAM] [--max-output-bytes N] INPUT
//                         write INPUT, read as FORMAT, in another format
//   dmog formats          print the formats translate reads and writes, as JSON
//
// `FILE`, `PROGRAM` and `INPUT` may be `-` for standard input (one of them
// per run). Nothing but the answer goes to standard output. A failure is
// the `Fail` as one JSON object on standard error (`code`, `message`, and
// `path`, `limit`, `row`, `col` when they apply, and `output`: `"partial"`
// when bytes had reached standard output). The exit status follows the
// code: 2 for a program that does not read, resolve or check
// (`DSL_PARSE_ERROR`, `DSL_TYPE_ERROR`, `STREAM_REUSED`,
// `STREAMABILITY_UNKNOWN`), for a usage error and for an unreadable file; 1
// for an input or protocol failure (from `check` too, when building the
// plan reaches a `fail`); 5 for `RESOURCE_LIMIT_EXCEEDED`; 3 for
// `OUTPUT_FAILED`; 6 for `ABORTED`. A standard error that cannot be
// written loses the report, not the status.

import { closeSync, openSync, readFileSync, readSync, writeSync } from 'node:fs'

import { FdWriter } from '@tabnas/render'

import {
  Fail,
  Program,
  Translation,
  VERSION,
  canon,
  check,
  explain,
  format,
  formats,
  formatsJson,
  parsedFormats,
} from './index'
import type { SyncInput, TranslateOptions } from './index'

export { VERSION }

const USAGE =
  'usage: dmog canon|format|check|explain FILE\n' +
  '       dmog run [--grammar FORMAT] [--render csv|json] [--max-output-bytes N] PROGRAM INPUT\n' +
  '       dmog translate --from FORMAT --to FORMAT [--path PATH] [--key KEY] [--with PROGRAM] [--whole] [--max-output-bytes N] INPUT\n' +
  '       dmog formats\n' +
  '       (a FILE may be - for standard input)'

// A failure and the status it exits with: the code's, except that a usage
// error and an unreadable file exit 2 although their code is
// `INPUT_INVALID`, since they are the command line's fault, not the
// document's.
class Exit {
  constructor(
    readonly fail: Fail,
    readonly status: number,
  ) {}

  static of(fail: Fail): Exit {
    switch (fail.code) {
      case 'DSL_PARSE_ERROR':
      case 'DSL_TYPE_ERROR':
      case 'STREAM_REUSED':
      case 'STREAMABILITY_UNKNOWN':
        return new Exit(fail, 2)
      case 'RESOURCE_LIMIT_EXCEEDED':
        return new Exit(fail, 5)
      case 'OUTPUT_FAILED':
        return new Exit(fail, 3)
      case 'ABORTED':
        return new Exit(fail, 6)
      default:
        return new Exit(fail, 1)
    }
  }
}

function usage(): Exit {
  return new Exit(Fail.input(USAGE), 2)
}

// Write all of `text` to the descriptor, offering a non-blocking pipe the
// rest again when it answers `EAGAIN`.
function writeAll(fd: number, text: string): void {
  let bytes = Buffer.from(text, 'utf8')
  while (0 < bytes.length) {
    let n: number
    try {
      n = writeSync(fd, bytes)
    } catch (err: any) {
      if ('EAGAIN' === err?.code) continue
      throw err
    }
    bytes = bytes.subarray(n)
  }
}

// The failure as one JSON object on standard error. A standard error that
// cannot be written (a closed pipe) loses the report, not the status.
function report(fail: Fail): void {
  try {
    writeAll(2, JSON.stringify(fail.toJSON()) + '\n')
  } catch (_err) {
    // The status still says what happened.
  }
}

// One read of standard input into `buf`, waiting out a non-blocking
// descriptor's `EAGAIN`; 0 at its end. A closed or absent standard input
// reads as empty, as Rust's does.
function readStdinInto(buf: Uint8Array): number {
  for (;;) {
    try {
      return readSync(0, buf, 0, buf.length, null)
    } catch (err: any) {
      if ('EAGAIN' === err?.code) continue
      if ('EOF' === err?.code) return 0
      throw err
    }
  }
}

// Standard input as a reader, read once: what a parse reads a window of.
const STDIN: SyncInput = { read: readStdinInto }

const STDOUT = new FdWriter(1)

// All of standard input.
function readStdin(): Buffer {
  const chunks: Buffer[] = []
  const chunk = Buffer.alloc(64 * 1024)
  for (;;) {
    const n = readStdinInto(chunk)
    if (0 === n) break
    chunks.push(Buffer.from(chunk.subarray(0, n)))
  }
  return Buffer.concat(chunks)
}

// A leading byte order mark is kept, as Rust's `read_to_string` and Go's
// `os.ReadFile` keep it: whether a document may begin with one is its
// grammar's to say.
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

// A file's text, or standard input's for `-`; a file that cannot be read,
// or that is not UTF-8, is the command line's failure (status 2).
function read(file: string): string {
  let bytes: Buffer
  try {
    bytes = '-' === file ? readStdin() : readFileSync(file)
  } catch (err: any) {
    throw new Exit(Fail.input(`cannot read ${file}: ${err?.message ?? err}`), 2)
  }
  try {
    return UTF8.decode(bytes)
  } catch (_err) {
    throw new Exit(Fail.input(`cannot read ${file}: stream did not contain valid UTF-8`), 2)
  }
}

// The library's account of a document it could not read: the engine's
// code `unreadable` before why.
const UNREADABLE = 'unreadable: '

// A run's failure, where `file` could not be read as `read` reports one: a
// read that failed, or bytes that are not UTF-8, which a parse from a
// reader meets part way. It exits 2 and keeps the mark of any output
// written before it.
function unreadable(file: string, err: unknown): unknown {
  if (!(err instanceof Fail) || 'INPUT_INVALID' !== err.code || !err.message.startsWith(UNREADABLE)) return err
  const cannot = Fail.input(`cannot read ${file}: ${err.message.slice(UNREADABLE.length)}`)
  if (err.committedOutput) cannot.committed()
  return new Exit(cannot, 2)
}

// Run `run` over INPUT read through a reader: standard input for `-`, or
// the file, opened here and closed after the run.
function over(file: string, run: (input: SyncInput) => void): void {
  if ('-' === file) {
    try {
      run(STDIN)
    } catch (err) {
      throw unreadable(file, err)
    }
    return
  }
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch (err: any) {
    throw new Exit(Fail.input(`cannot read ${file}: ${err?.message ?? String(err)}`), 2)
  }
  try {
    run({ read: (buf: Uint8Array) => readSync(fd, buf, 0, buf.length, null) })
  } catch (err) {
    throw unreadable(file, err)
  } finally {
    closeSync(fd)
  }
}

type RunArgs = {
  grammar?: string
  render?: 'csv' | 'json'
  maxOutputBytes: number | null
  program: string
  input: string
}

const U64_MAX = 2n ** 64n - 1n

// The value of `--max-output-bytes`, as Rust reads a `u64`: digits, a
// leading `+` allowed, no larger than 2^64 - 1.
function outputLimit(n: string): number {
  if (!/^\+?[0-9]+$/.test(n) || BigInt(n) > U64_MAX) {
    throw new Exit(Fail.input(`--max-output-bytes takes a number of bytes, not ${JSON.stringify(n)}`), 2)
  }
  return Number(BigInt(n))
}

function parseRunArgs(args: ReadonlyArray<string>): RunArgs {
  let grammar: string | undefined
  let render: 'csv' | 'json' | undefined
  let maxOutputBytes: number | null = null
  const files: string[] = []
  let i = 0
  while (i < args.length) {
    const arg = args[i]
    if ('--grammar' === arg) {
      const name = args[i + 1]
      if (undefined === name) throw usage()
      const parsed = parsedFormats()
      if (!parsed.includes(name)) {
        throw new Exit(
          Fail.input(
            `--grammar takes a format whose documents are parsed (${namesOf(parsed)}), not ${JSON.stringify(name)}`,
          ),
          2,
        )
      }
      grammar = name
      i += 2
    } else if ('--render' === arg) {
      const name = args[i + 1]
      if (undefined === name) throw usage()
      if ('csv' !== name && 'json' !== name) {
        throw new Exit(Fail.input(`--render takes csv or json, not ${JSON.stringify(name)}`), 2)
      }
      render = name
      i += 2
    } else if ('--max-output-bytes' === arg) {
      const n = args[i + 1]
      if (undefined === n) throw usage()
      maxOutputBytes = outputLimit(n)
      i += 2
    } else if (arg.startsWith('--')) {
      throw usage()
    } else {
      files.push(arg)
      i += 1
    }
  }
  if (2 !== files.length) throw usage()
  const [program, input] = files
  if ('-' === program && '-' === input) {
    throw new Exit(Fail.input('only one of PROGRAM and INPUT may be - (standard input)'), 2)
  }
  return { grammar, render, maxOutputBytes, program, input }
}

type TranslateArgs = {
  from: string
  to: string
  path?: string
  key?: string
  program?: string
  whole: boolean
  maxOutputBytes: number | null
  input: string
}

// The formats' ids for a message: `abnf, c, ... or zon`.
function namesOf(ids: ReadonlyArray<string>): string {
  if (ids.length < 2) return ids.join('')
  return `${ids.slice(0, -1).join(', ')} or ${ids[ids.length - 1]}`
}

function parseTranslateArgs(args: ReadonlyArray<string>): TranslateArgs {
  const ids = formats().map((f) => f.id)
  const named = (flag: string, id: string): string => {
    if (!ids.includes(id)) throw new Exit(Fail.input(`${flag} takes ${namesOf(ids)}, not ${JSON.stringify(id)}`), 2)
    return id
  }
  let from: string | undefined
  let to: string | undefined
  let path: string | undefined
  let key: string | undefined
  let program: string | undefined
  let whole = false
  let maxOutputBytes: number | null = null
  const files: string[] = []
  let i = 0
  while (i < args.length) {
    const arg = args[i]
    const value = (): string => {
      const v = args[i + 1]
      if (undefined === v) throw usage()
      return v
    }
    if ('--whole' === arg) {
      whole = true
      i += 1
      continue
    }
    if ('--from' === arg) from = named('--from', value())
    else if ('--to' === arg) to = named('--to', value())
    else if ('--path' === arg) path = value()
    else if ('--key' === arg) key = value()
    else if ('--with' === arg) program = value()
    else if ('--max-output-bytes' === arg) maxOutputBytes = outputLimit(value())
    else if (arg.startsWith('--')) throw usage()
    else {
      files.push(arg)
      i += 1
      continue
    }
    i += 2
  }
  if (undefined === from || undefined === to || 1 !== files.length) throw usage()
  const input = files[0]
  if ('-' === program && '-' === input) {
    throw new Exit(Fail.input('only one of PROGRAM and INPUT may be - (standard input)'), 2)
  }
  return { from, to, path, key, program, whole, maxOutputBytes, input }
}

// A --path that names no value is the command line's fault, status 2, and
// is refused before PROGRAM is read. The library reads a path where it
// compiles a translation, so one from JSON to JSON, which refuses nothing
// else, is compiled over it and dropped.
function checkPath(path: string, limits: TranslateOptions['limits']): void {
  try {
    Translation.compile({ from: 'json', to: 'json', path, limits })
  } catch (err) {
    if (!(err instanceof Fail)) throw err
    throw new Exit(Fail.input(`--path takes a JSON array of keys and indexes, such as ["people",0], not ${path}`), 2)
  }
}

// The text to print for the command line. `run` and `translate` write their
// answer themselves and answer nothing here.
function command(args: ReadonlyArray<string>): string {
  // The command is judged before any file is read, so an unknown one is
  // the usage error whatever the files hold, and never waits on standard
  // input to say so.
  const [name, ...rest] = args
  switch (name) {
    case 'canon':
    case 'format':
    case 'check':
    case 'explain': {
      if (1 !== rest.length) throw usage()
      const file = rest[0]
      const source = { name: file, text: read(file) }
      switch (name) {
        case 'canon':
          return canon(source)
        case 'format':
          return format(source)
        case 'check':
          check(source)
          return ''
        default:
          return explain(source)
      }
    }
    case 'run': {
      const args = parseRunArgs(rest)
      // Compiling refuses a renderer the program cannot take, so the
      // refusal never waits on standard input or drains a large file.
      const program = Program.compile(
        { name: args.program, text: read(args.program) },
        { grammar: args.grammar, render: args.render, limits: { max_output_bytes: args.maxOutputBytes } },
      )
      over(args.input, (input) => program.runSync(input, STDOUT))
      return ''
    }
    case 'translate': {
      const args = parseTranslateArgs(rest)
      const limits = { max_output_bytes: args.maxOutputBytes }
      if (undefined !== args.path) checkPath(args.path, limits)
      const program = undefined === args.program ? undefined : { name: args.program, text: read(args.program) }
      // Compiled before the input is read, so a route that cannot be
      // composed never waits on standard input.
      const translation = Translation.compile({
        from: args.from,
        to: args.to,
        path: args.path,
        key: args.key,
        with: program,
        whole: args.whole,
        limits,
      })
      over(args.input, (input) => translation.runSync(input, STDOUT))
      return ''
    }
    case 'formats':
      if (0 !== rest.length) throw usage()
      return formatsJson() + '\n'
    default:
      throw usage()
  }
}

// The status of a defect of this package (anything thrown that is not a
// `Fail`): Rust's for a panic, so a script never reads one as an input
// failure.
const DEFECT = 101

// Run one command line and answer its exit status.
export function main(args: ReadonlyArray<string>): number {
  let text: string
  try {
    text = command(args)
  } catch (err) {
    const exit = err instanceof Exit ? err : err instanceof Fail ? Exit.of(err) : undefined
    if (undefined === exit) {
      try {
        writeAll(2, `alchemy: internal error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`)
      } catch (_err) {
        // The status still says what happened.
      }
      return DEFECT
    }
    report(exit.fail)
    return exit.status
  }
  try {
    writeAll(1, text)
  } catch (_err) {
    return 3
  }
  return 0
}
