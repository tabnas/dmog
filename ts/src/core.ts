/* Copyright (c) 2026 tabnas, MIT License */

// The library's synchronous core: the formats, translations and programs
// compiled from validated options, and the program commands. index.ts runs
// it on the calling thread, and worker.ts on a worker of the pool.

import * as alchemy from '@tabnas/alchemy'
import type { CompileOptions, Renderer } from '@tabnas/alchemy'
import { AbortFlag, Fail, Metrics, isFail } from '@tabnas/alchemy/shared'
import type { Limits, ParserSink, Writer } from '@tabnas/alchemy/shared'
import { routers } from '@tabnas/transduce'

import type { FormatInfo, Source } from './index'
import * as translate from './translate'

export type TranslateSpec = {
  readonly from: string
  readonly to: string
  readonly path?: string
  readonly key?: string
  readonly with?: Source
  readonly whole: boolean
  readonly limits: Limits
}

export type ProgramSpec = {
  readonly source: Source
  readonly render?: 'csv' | 'json'
  readonly grammar?: string
  readonly limits: Limits
}

export type Document = { readonly text: string } | { readonly reader: translate.Reader }

const OPTIONS: CompileOptions = { routers, renderers: translate.renderers }

// The stages poll the flag at every parse step and every event, so asking
// `requested` at each poll would cost a clock read or an atomic load each.
const POLLS_PER_ASK = 64

// The abort flag of one run, raised once `requested` answers true.
export class Stop extends AbortFlag {
  private polls = 0

  constructor(readonly requested: () => boolean) {
    super()
  }

  isAborted(): boolean {
    if (!this.aborted && 0 === this.polls++ % POLLS_PER_ASK && this.requested()) this.abort()
    return this.aborted
  }
}

export function formats(): FormatInfo[] {
  return translate.formats().map((f) => {
    const part = f.part
    const render = part.render
    return {
      id: part.id,
      reads: [...part.reads],
      writes: part.writes,
      root: part.root,
      schema: part.schema ?? null,
      whole: part.whole ?? null,
      lift: part.lift?.entry ?? null,
      embed: part.embed?.entry ?? null,
      render: 'alc' === render.kind ? render.alc.entry : render.kind,
      transduce: f.transducer?.entry ?? null,
      loss: [...part.loss],
    }
  })
}

export function formatsJson(): string {
  return translate.formatsJson()
}

export function parsedFormats(): string[] {
  return translate
    .formats()
    .filter((f) => f.parses())
    .map((f) => f.id)
}

function named(option: string, id: string): translate.Format {
  const found = translate.format(id)
  if (undefined === found) throw Fail.input(`${option} takes ${translate.names()}, not ${JSON.stringify(id)}`)
  return found
}

export class CompiledTranslation {
  private constructor(
    private readonly request: translate.Request,
    private readonly compiled: translate.Compiled,
  ) {}

  static compile(spec: TranslateSpec): CompiledTranslation {
    const from = named('TranslateOptions.from', spec.from)
    const to = named('TranslateOptions.to', spec.to)
    const path =
      undefined === spec.path ? undefined : translate.parsePath(spec.path, spec.limits, 'TranslateOptions.path')
    const request: translate.Request = {
      from,
      to,
      path,
      options: { key: spec.key ?? alchemy.translate.Options.default().key },
      program: undefined === spec.with ? undefined : { file: spec.with.name, text: spec.with.text },
      whole: spec.whole,
      limits: spec.limits,
    }
    return new CompiledTranslation(request, translate.compile(request))
  }

  run(document: Document, out: Writer, stop: Stop): void {
    const metrics = new Metrics()
    settled(metrics, stop, () => translate.runDocument(this.request, this.compiled, document, out, metrics, stop))
  }
}

const NOWHERE: Writer = { write: (bytes) => bytes.length }

export class CompiledProgram {
  private constructor(
    private readonly program: alchemy.Program,
    private readonly grammar: translate.Format | undefined,
    private readonly render: Renderer | undefined,
    private readonly limits: Limits,
  ) {}

  static compile(spec: ProgramSpec): CompiledProgram {
    const grammar = undefined === spec.grammar ? undefined : parsed(spec.grammar)
    const render = undefined === spec.render ? undefined : renderer(spec.render)
    const { name, text } = spec.source
    const options = undefined === grammar ? OPTIONS : { ...OPTIONS, input: 'ParserEvents/1' as const }
    const compiled = new CompiledProgram(alchemy.compile(text, name, options), grammar, render, spec.limits)
    // A renderer the program cannot take is refused here, before any input
    // is read.
    compiled.sink(compiled.program, NOWHERE, new Metrics())
    return compiled
  }

  private sink(program: alchemy.Program, out: Writer, metrics: Metrics): ParserSink {
    if (undefined !== this.grammar) return program.parserSink(out, this.render, this.limits, metrics)
    const events = program.sink(out, this.render, this.limits, metrics)
    return jsonPart().withAbort(program.abort).parserSinkInto(events, this.limits, metrics)
  }

  run(document: Document, out: Writer, stop: Stop): void {
    const metrics = new Metrics()
    settled(metrics, stop, () => {
      const head = this.sink(this.program.withAbort(stop), out, metrics)
      const grammar = this.grammar ?? json()
      const { source, close } = grammar.passesOf(document)
      try {
        grammar.pruned(source).limits(this.limits).metrics(metrics).abort(stop).run(head)
      } finally {
        close()
      }
    })
  }
}

function parsed(id: string): translate.Format {
  const found = translate.format(id)
  if (undefined === found || !found.parses()) {
    throw Fail.input(
      `ProgramOptions.grammar takes a format whose documents are parsed (${translate.parserNames()}), ` +
        `not ${JSON.stringify(id)}`,
    )
  }
  return found
}

function renderer(name: string): Renderer {
  const found = alchemy.rendererNamed(name)
  if (undefined === found) throw Fail.input(`ProgramOptions.render takes csv or json, not ${JSON.stringify(name)}`)
  return found
}

function json(): translate.Format {
  const found = translate.format('json')
  if (undefined === found) throw Fail.input('no JSON grammar to read the input')
  return found
}

function jsonPart(): alchemy.Program {
  const part = json().transducerProgram()
  if (undefined === part) throw Fail.input('the JSON grammar ships no transducer part')
  return part
}

const UNREADABLE = 'unreadable: '
const ENGINE_UNREADABLE = 'unreadable: the source could not be read: '

// Run `run`, and give its failure the run's account: `ABORTED` once the run
// was asked to stop, a document that could not be read in the same words
// whichever route read it, and the mark of output already written.
function settled(metrics: Metrics, stop: Stop, run: () => void): void {
  try {
    run()
  } catch (err) {
    const fail = stop.isAborted() || stop.requested() ? Fail.aborted() : err
    if (isFail(fail)) {
      if ('INPUT_INVALID' === fail.code && fail.message.startsWith(ENGINE_UNREADABLE)) {
        fail.message = UNREADABLE + fail.message.slice(ENGINE_UNREADABLE.length)
      }
      if (0 < metrics.output_bytes && !fail.committedOutput) fail.committed()
    }
    throw fail
  }
}

export function canon(source: Source): string {
  const text = alchemy.canonical(alchemy.parseFile(source.text, source.name))
  return '' === text ? text : text + '\n'
}

export function format(source: Source): string {
  return alchemy.format(alchemy.parseFile(source.text, source.name))
}

export function check(source: Source): void {
  alchemy.compile(source.text, source.name, OPTIONS)
}

export function explain(source: Source): string {
  return alchemy.compile(source.text, source.name, OPTIONS).explain()
}

export function explainJson(source: Source): string {
  return JSON.stringify(alchemy.compile(source.text, source.name, OPTIONS).explainJson())
}
