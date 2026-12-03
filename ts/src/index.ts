/* Copyright (c) 2026 tabnas, MIT License */

// The dmog library: a document translated from any tabnas format into any
// other, the formats, and alchemy programs checked, explained and run. The
// synchronous functions run on the calling thread; the asynchronous ones
// run the same core on a pool of worker threads (./pool).

import { Code, Fail, LIMIT_NAMES, Limits } from '@tabnas/alchemy/shared'

import type * as Core from './core'
import type { ProgramSpec, TranslateSpec } from './core'
import { Collector, closeWorkers as closePool, runOn, stream } from './pool'

export { Code, Fail, Limits }

// VERSION is this package's version. It MUST equal package.json "version":
// admin/publish.sh rewrites both, and test/version.test.ts fails the build
// if they drift. Mirrors `const VERSION` in go/cmd/dmog/main.go and
// `VERSION` in rs/src/bin/dmog.rs.
export const VERSION = '0.4.0'

export type Source = { name: string; text: string }

export type FormatInfo = {
  id: string
  reads: string[]
  writes: string
  root: string
  schema: string | null
  whole: string | null
  lift: string | null
  embed: string | null
  render: string | null
  transduce: string | null
  loss: string[]
}

export type TranslateOptions = {
  from: string
  to: string
  path?: string
  key?: string
  with?: Source
  whole?: boolean
  limits?: Partial<Limits>
}

export type ProgramOptions = {
  render?: 'csv' | 'json'
  grammar?: string
  limits?: Partial<Limits>
}

export type Input = NodeJS.ReadableStream | AsyncIterable<Uint8Array> | string | Uint8Array

/** The stream is not ended: a run resolves once the stream has taken all it wrote. */
export type Output = NodeJS.WritableStream

/** A reader answers how many bytes it wrote into `buf`, 0 at the end. */
export type SyncInput = string | Uint8Array | { read(buf: Uint8Array): number }

export type SyncOutput = { write(bytes: Uint8Array): number; flush?(): void }

// The core loads every format's package, so it is loaded on first use, and
// a caller of `translate` alone leaves it to the workers.
let loaded: typeof Core | undefined

function core(): typeof Core {
  if (undefined === loaded) loaded = require('./core') as typeof Core
  return loaded
}

export function defaultLimits(): Limits {
  return Limits.default()
}

export function formats(): FormatInfo[] {
  return core().formats()
}

export function formatsJson(): string {
  return core().formatsJson()
}

/** The ids of the formats whose documents are parsed: what `ProgramOptions.grammar` takes. */
export function parsedFormats(): string[] {
  return core().parsedFormats()
}

export class Translation {
  private constructor(
    private readonly spec: TranslateSpec,
    private readonly compiled: Core.CompiledTranslation,
  ) {}

  static compile(options: TranslateOptions): Translation {
    const spec = translateSpec(options)
    return new Translation(spec, core().CompiledTranslation.compile(spec))
  }

  async run(input: Input, output: Output, opts?: { signal?: AbortSignal }): Promise<void> {
    return runOn({ kind: 'translate', spec: this.spec }, feed(input), destination(output), signalOf(opts))
  }

  async runString(input: string, opts?: { signal?: AbortSignal }): Promise<string> {
    const collector = new Collector()
    await runOn({ kind: 'translate', spec: this.spec }, { text: text(input) }, collector, signalOf(opts))
    return collector.text()
  }

  runSync(input: SyncInput, output: SyncOutput, opts?: { deadline?: number }): void {
    runSync(this.compiled, input, output, opts)
  }

  runStringSync(input: string, opts?: { deadline?: number }): string {
    const out = new Gathered()
    this.runSync(text(input), out, opts)
    return out.text()
  }
}

export async function translate(
  input: Input,
  output: Output,
  options: TranslateOptions & { signal?: AbortSignal },
): Promise<void> {
  return runOn({ kind: 'translate', spec: translateSpec(options) }, feed(input), destination(output), signalOf(options))
}

export function translateSync(
  input: SyncInput,
  output: SyncOutput,
  options: TranslateOptions & { deadline?: number },
): void {
  Translation.compile(options).runSync(input, output, options)
}

export class Program {
  private constructor(
    private readonly spec: ProgramSpec,
    private readonly compiled: Core.CompiledProgram,
  ) {}

  static compile(source: Source, options?: ProgramOptions): Program {
    const spec = programSpec(source, options ?? {})
    return new Program(spec, core().CompiledProgram.compile(spec))
  }

  async run(input: Input, output: Output, opts?: { signal?: AbortSignal }): Promise<void> {
    return runOn({ kind: 'program', spec: this.spec }, feed(input), destination(output), signalOf(opts))
  }

  async runString(input: string, opts?: { signal?: AbortSignal }): Promise<string> {
    const collector = new Collector()
    await runOn({ kind: 'program', spec: this.spec }, { text: text(input) }, collector, signalOf(opts))
    return collector.text()
  }

  runSync(input: SyncInput, output: SyncOutput, opts?: { deadline?: number }): void {
    runSync(this.compiled, input, output, opts)
  }

  runStringSync(input: string, opts?: { deadline?: number }): string {
    const out = new Gathered()
    this.runSync(text(input), out, opts)
    return out.text()
  }
}

export function canon(source: Source): string {
  return core().canon(sourceOf(source, 'source'))
}

export function format(source: Source): string {
  return core().format(sourceOf(source, 'source'))
}

export function check(source: Source): void {
  core().check(sourceOf(source, 'source'))
}

export function explain(source: Source): string {
  return core().explain(sourceOf(source, 'source'))
}

export function explainJson(source: Source): string {
  return core().explainJson(sourceOf(source, 'source'))
}

export function closeWorkers(): Promise<void> {
  return closePool()
}

class Gathered implements SyncOutput {
  private readonly chunks: Uint8Array[] = []

  write(bytes: Uint8Array): number {
    this.chunks.push(bytes)
    return bytes.length
  }

  text(): string {
    return Buffer.concat(this.chunks).toString('utf8')
  }
}

function shown(value: unknown): string {
  if ('string' === typeof value) return JSON.stringify(value)
  if (null === value || 'object' !== typeof value) return String(value)
  return Array.isArray(value) ? 'an array' : 'an object'
}

function text(value: unknown): string {
  if ('string' !== typeof value) throw Fail.input(`the input takes a string, not ${shown(value)}`)
  return value
}

function optionalText(value: unknown, option: string): string | undefined {
  if (undefined === value || 'string' === typeof value) return value
  throw Fail.input(`${option} takes a string, not ${shown(value)}`)
}

function requiredText(value: unknown, option: string): string {
  if ('string' === typeof value) return value
  throw Fail.input(`${option} takes a string, not ${shown(value)}`)
}

function sourceOf(value: unknown, option: string): Source {
  const given = value as Partial<Source> | null | undefined
  if (null == given || 'object' !== typeof given) {
    throw Fail.input(`${option} takes a source, { name, text }, not ${shown(value)}`)
  }
  return { name: requiredText(given.name, `${option}.name`), text: requiredText(given.text, `${option}.text`) }
}

function optionsOf<T>(value: T | undefined): T {
  if (undefined === value) return {} as T
  if (null === value || 'object' !== typeof value) throw Fail.input(`the options take an object, not ${shown(value)}`)
  return value
}

function limitsOf(value: unknown, option: string): Limits {
  const limits = Limits.default()
  if (undefined === value) return limits
  if (null === value || 'object' !== typeof value) throw Fail.input(`${option} takes an object, not ${shown(value)}`)
  for (const [name, n] of Object.entries(value)) {
    if (undefined === n) continue
    if (!(LIMIT_NAMES as ReadonlyArray<string>).includes(name)) {
      throw Fail.input(`${option} takes ${LIMIT_NAMES.join(', ')}, not ${JSON.stringify(name)}`)
    }
    const unlimited = null === n && 'max_output_bytes' === name
    if (!unlimited && !('number' === typeof n && Number.isInteger(n) && 0 <= n)) {
      throw Fail.input(`${option}.${name} takes a whole number of at least 0, not ${shown(n)}`)
    }
    ;(limits as Record<string, number | null>)[name] = n
  }
  return limits
}

function translateSpec(options: TranslateOptions): TranslateSpec {
  const o = optionsOf(options)
  const whole = o.whole
  if (undefined !== whole && 'boolean' !== typeof whole) {
    throw Fail.input(`TranslateOptions.whole takes true or false, not ${shown(whole)}`)
  }
  return {
    from: requiredText(o.from, 'TranslateOptions.from'),
    to: requiredText(o.to, 'TranslateOptions.to'),
    path: optionalText(o.path, 'TranslateOptions.path'),
    key: optionalText(o.key, 'TranslateOptions.key'),
    with: undefined === o.with ? undefined : sourceOf(o.with, 'TranslateOptions.with'),
    whole: true === whole,
    limits: limitsOf(o.limits, 'TranslateOptions.limits'),
  }
}

function programSpec(source: Source, options: ProgramOptions): ProgramSpec {
  const o = optionsOf(options)
  const render = optionalText(o.render, 'ProgramOptions.render')
  if (undefined !== render && 'csv' !== render && 'json' !== render) {
    throw Fail.input(`ProgramOptions.render takes csv or json, not ${JSON.stringify(render)}`)
  }
  return {
    source: sourceOf(source, 'source'),
    render,
    grammar: optionalText(o.grammar, 'ProgramOptions.grammar'),
    limits: limitsOf(o.limits, 'ProgramOptions.limits'),
  }
}

function signalOf(opts: { signal?: AbortSignal } | undefined): AbortSignal | undefined {
  const signal = optionsOf(opts).signal
  if (undefined === signal || signal instanceof AbortSignal) return signal
  throw Fail.input(`signal takes an AbortSignal, not ${shown(signal)}`)
}

// A run on the calling thread. A deadline is also asked at every read and
// write, since the engine may read a window ahead before its next poll.
function runSync(
  compiled: Core.CompiledTranslation | Core.CompiledProgram,
  input: SyncInput,
  output: SyncOutput,
  opts: { deadline?: number } | undefined,
): void {
  const deadline = optionsOf(opts).deadline
  if (undefined === deadline) {
    compiled.run(documentOf(input), writer(output), new (core().Stop)(() => false))
    return
  }
  if ('number' !== typeof deadline || Number.isNaN(deadline)) {
    throw Fail.input(`deadline takes a time in milliseconds since the epoch, not ${shown(deadline)}`)
  }
  const passed = (): boolean => Date.now() >= deadline
  if (passed()) throw Fail.aborted()
  compiled.run(documentOf(input, passed), writer(output, passed), new (core().Stop)(passed))
}

function bytesReader(bytes: Uint8Array): { read(buf: Uint8Array): number } {
  let at = 0
  return {
    read(buf: Uint8Array): number {
      const n = Math.min(buf.length, bytes.length - at)
      buf.set(bytes.subarray(at, at + n))
      at += n
      return n
    },
  }
}

function documentOf(input: SyncInput, passed?: () => boolean): Core.Document {
  if ('string' === typeof input) return { text: input }
  let reader: { read(buf: Uint8Array): number }
  if (input instanceof Uint8Array) reader = bytesReader(input)
  else if (null != input && 'function' === typeof (input as { read?: unknown }).read) reader = input
  else throw Fail.input(`the input takes a string, bytes or a reader, not ${shown(input)}`)
  if (undefined === passed) return { reader }
  return {
    reader: {
      read(buf: Uint8Array): number {
        if (passed()) throw Fail.aborted()
        return reader.read(buf)
      },
    },
  }
}

function writer(output: SyncOutput, passed?: () => boolean): SyncOutput {
  if (null == output || 'function' !== typeof output.write) {
    throw Fail.input(`the output takes a writer, { write(bytes) }, not ${shown(output)}`)
  }
  if (undefined === passed) return output
  return {
    write(bytes: Uint8Array): number {
      if (passed()) throw Fail.aborted()
      return output.write(bytes)
    },
    flush: undefined === output.flush ? undefined : () => output.flush?.(),
  }
}

function feed(input: Input): { text: string } | { chunks: Iterable<unknown> | AsyncIterable<unknown> } {
  if ('string' === typeof input) return { text: input }
  if (input instanceof Uint8Array) return { chunks: [input] }
  if (null != input && 'function' === typeof (input as AsyncIterable<unknown>)[Symbol.asyncIterator]) {
    return { chunks: input as AsyncIterable<unknown> }
  }
  throw Fail.input(`the input takes a string, bytes, a readable stream or an async iterable, not ${shown(input)}`)
}

function destination(output: Output): ReturnType<typeof stream> {
  if (null != output && 'function' === typeof output.write && 'function' === typeof output.on) return stream(output)
  throw Fail.input(`the output takes a writable stream, not ${shown(output)}`)
}
