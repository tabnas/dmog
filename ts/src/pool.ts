/* Copyright (c) 2026 tabnas, MIT License */

// The workers the asynchronous functions run the synchronous core on, and
// the calling thread's half of each run: its input copied into the shared
// ring, its output written to the stream as the worker posts it, and its
// cancellation.

import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { MessageChannel, Worker } from 'node:worker_threads'
import type { MessagePort } from 'node:worker_threads'

import { Fail } from '@tabnas/alchemy/shared'
import type { Code } from '@tabnas/alchemy/shared'

import {
  ABORT,
  ENDED,
  FAILED,
  INPUT,
  OUTPUT,
  PENDING,
  RING,
  SEQ,
  SLOTS,
  TAKEN,
  WORKER_SEQ,
  WRITTEN,
} from './channel'
import type { FromWorker, Job, ToWorker, WireFail, Work } from './channel'

const SIZE = Math.max(1, Math.min(4, availableParallelism()))

// ES2024's `Atomics.waitAsync`, which Node has and this build's target
// library does not declare.
const waitAsync = (
  Atomics as unknown as {
    waitAsync(on: Int32Array, at: number, value: number): { async: false; value: string } | { async: true; value: Promise<string> }
  }
).waitAsync

const WORKER = join(__dirname, 'worker.js')

type Feed = { readonly text: string } | { readonly chunks: Iterable<unknown> | AsyncIterable<unknown> }

interface Destination {
  write(bytes: Uint8Array, done: (err?: Error | null) => void): void
  // Listens for the destination's own failure while a run lasts, and
  // answers how to stop listening.
  watch(failed: (err: Error) => void): () => void
}

type Slot = { readonly worker: Worker; run?: Run }

let slots: Slot[] = []
const queue: Run[] = []

class Run {
  readonly done: Promise<void>
  private readonly ctrl: Int32Array
  private readonly ring: Uint8Array
  private resolve!: () => void
  private reject!: (err: unknown) => void
  private ending!: () => void
  private readonly over: Promise<void>
  private port: MessagePort | undefined
  private unwatch: (() => void) | undefined
  slot: Slot | undefined
  private outcome: { readonly error: unknown } | undefined
  private writing = 0
  private written = 0
  private outputError: Error | undefined
  private settledRun = false

  constructor(
    private readonly work: Work,
    private readonly feed: Feed,
    private readonly destination: Destination,
    private readonly signal: AbortSignal | undefined,
  ) {
    const sab = new SharedArrayBuffer(SLOTS * 4 + ('text' in feed ? 0 : RING))
    this.ctrl = new Int32Array(sab, 0, SLOTS)
    this.ring = new Uint8Array(sab, SLOTS * 4)
    this.done = new Promise((resolve, reject) => {
      this.resolve = resolve
      this.reject = reject
    })
    this.over = new Promise((resolve) => (this.ending = resolve))
    signal?.addEventListener('abort', this.aborted)
    this.unwatch = destination.watch((err) => this.outputFailed(err))
  }

  start(slot: Slot): void {
    this.slot = slot
    const { port1, port2 } = new MessageChannel()
    this.port = port1
    port1.on('message', (msg: FromWorker) => this.message(msg))
    const text = 'text' in this.feed ? this.feed.text : undefined
    const job: Job = { ...this.work, sab: this.ctrl.buffer as SharedArrayBuffer, port: port2, text }
    slot.worker.postMessage(job, [port2])
    if ('chunks' in this.feed) void this.pump(this.feed.chunks)
  }

  private readonly aborted = (): void => {
    if (undefined === this.slot) {
      const at = queue.indexOf(this)
      if (-1 !== at) queue.splice(at, 1)
      this.report(Fail.aborted())
      return
    }
    Atomics.store(this.ctrl, ABORT, 1)
    this.bump()
  }

  // Wake the worker to look at the slots again.
  private bump(): void {
    Atomics.add(this.ctrl, SEQ, 1)
    Atomics.notify(this.ctrl, SEQ)
  }

  private message(msg: FromWorker): void {
    switch (msg.type) {
      case 'out':
        this.out(msg.bytes)
        return
      case 'done':
        this.finished(undefined)
        return
      case 'fail':
        this.finished(fromWire(msg.fail))
        return
      case 'defect':
        this.finished(defect(msg.stack))
        return
    }
  }

  private out(bytes: Uint8Array): void {
    if (this.settledRun || undefined !== this.outputError) {
      this.ack(bytes.length)
      return
    }
    this.writing++
    let called = false
    const done = (err?: Error | null): void => {
      if (called) return
      called = true
      this.writing--
      if (null != err) this.outputFailed(err)
      else this.written += bytes.length
      this.ack(bytes.length)
      this.settle()
    }
    try {
      this.destination.write(bytes, done)
    } catch (err) {
      done(err instanceof Error ? err : new Error(String(err)))
    }
  }

  private ack(n: number): void {
    Atomics.sub(this.ctrl, PENDING, n)
    this.bump()
  }

  private outputFailed(err: Error): void {
    if (undefined !== this.outputError) return
    this.outputError = err
    this.tell({ output: err.message })
    Atomics.store(this.ctrl, OUTPUT, FAILED)
    this.bump()
  }

  private tell(msg: ToWorker): void {
    if (!this.settledRun) this.port?.postMessage(msg)
  }

  // The worker's report: it is free for the next run.
  private finished(error: unknown): void {
    const slot = this.slot
    this.slot = undefined
    this.report(error)
    if (undefined !== slot) release(slot)
  }

  report(error: unknown): void {
    if (undefined !== this.outcome) return
    this.outcome = { error }
    this.ending()
    this.settle()
  }

  // A run that succeeded or failed settles once every output write has
  // called back, so the stream holds what was written before the end; an
  // aborted one does not wait on a stream that may never drain.
  private settle(): void {
    const outcome = this.outcome
    if (this.settledRun || undefined === outcome) return
    const aborted = outcome.error instanceof Fail && 'ABORTED' === outcome.error.code
    if (0 < this.writing && !aborted) return
    this.settledRun = true
    this.port?.close()
    this.signal?.removeEventListener('abort', this.aborted)
    // A stream emits its failure after the write's callback has had it, so
    // the listener stays for a stream that failed.
    if (undefined === this.outputError) this.unwatch?.()
    let error = outcome.error
    if (undefined === error && undefined !== this.outputError) {
      const fail = Fail.output(`writing the output failed: ${this.outputError.message}`)
      error = 0 < this.written ? fail.committed() : fail
    }
    if (undefined === error) this.resolve()
    else this.reject(error)
  }

  // Copy the input into the ring as the worker makes room, and say how it
  // ended: at its end, or failed, with why.
  private async pump(chunks: Iterable<unknown> | AsyncIterable<unknown>): Promise<void> {
    const it: AsyncIterator<unknown> | Iterator<unknown> =
      Symbol.asyncIterator in chunks
        ? (chunks as AsyncIterable<unknown>)[Symbol.asyncIterator]()
        : (chunks as Iterable<unknown>)[Symbol.iterator]()
    let ended = false
    try {
      for (;;) {
        const next = await Promise.race([it.next(), this.over.then(() => undefined)])
        if (undefined === next || undefined !== this.outcome) return
        if (next.done) {
          ended = true
          Atomics.store(this.ctrl, INPUT, ENDED)
          this.bump()
          return
        }
        let bytes = asBytes(next.value)
        while (0 < bytes.length) {
          const room = await this.room()
          if (0 === room) return
          const written = Atomics.load(this.ctrl, WRITTEN)
          const n = Math.min(room, bytes.length)
          const at = written & (RING - 1)
          const first = Math.min(n, RING - at)
          this.ring.set(bytes.subarray(0, first), at)
          if (first < n) this.ring.set(bytes.subarray(first, n), 0)
          Atomics.store(this.ctrl, WRITTEN, (written + n) | 0)
          this.bump()
          bytes = bytes.subarray(n)
        }
      }
    } catch (err) {
      ended = true
      this.tell({ input: err instanceof Error ? err.message : String(err) })
      Atomics.store(this.ctrl, INPUT, FAILED)
      this.bump()
    } finally {
      if (!ended && 'function' === typeof it.return) {
        Promise.resolve(it.return()).catch(() => undefined)
      }
    }
  }

  // The bytes the ring has room for, once it has some; 0 once the run is
  // over.
  private async room(): Promise<number> {
    for (;;) {
      if (undefined !== this.outcome) return 0
      const seq = Atomics.load(this.ctrl, WORKER_SEQ)
      const held = (Atomics.load(this.ctrl, WRITTEN) - Atomics.load(this.ctrl, TAKEN)) | 0
      if (held < RING) return RING - held
      const wait = waitAsync(this.ctrl, WORKER_SEQ, seq)
      if (wait.async) await Promise.race([wait.value, this.over])
    }
  }

  // The run ends without its worker: closed, or the worker was lost.
  cancel(error: unknown): void {
    this.slot = undefined
    Atomics.store(this.ctrl, ABORT, 1)
    this.bump()
    this.report(error)
    Atomics.notify(this.ctrl, WORKER_SEQ)
  }
}

function asBytes(chunk: unknown): Uint8Array {
  if (chunk instanceof Uint8Array) return chunk
  if ('string' === typeof chunk) return Buffer.from(chunk, 'utf8')
  throw new Error(`the input gave ${null === chunk ? 'null' : typeof chunk}, not bytes or text`)
}

function fromWire(wire: WireFail): Fail {
  const fail = new Fail(wire.code as Code, wire.message)
  if (undefined !== wire.path) fail.path = wire.path
  if (undefined !== wire.limit) fail.limit = { name: wire.limit.name, value: wire.limit.value }
  if (undefined !== wire.row) fail.row = wire.row
  if (undefined !== wire.col) fail.col = wire.col
  if (undefined !== wire.file) fail.file = wire.file
  return wire.committed ? fail.committed() : fail
}

function defect(stack: string): Error {
  const err = new Error(stack.split('\n', 1)[0])
  err.stack = stack
  return err
}

function submit(run: Run): void {
  const idle = slots.find((s) => undefined === s.run)
  if (undefined !== idle) start(idle, run)
  else if (slots.length < SIZE) start(spawn(), run)
  else queue.push(run)
}

function start(slot: Slot, run: Run): void {
  slot.run = run
  slot.worker.ref()
  run.start(slot)
}

function release(slot: Slot): void {
  if (!slots.includes(slot)) return
  slot.run = undefined
  slot.worker.unref()
  const next = queue.shift()
  if (undefined !== next) start(slot, next)
}

function spawn(): Slot {
  const slot: Slot = { worker: new Worker(WORKER) }
  slot.worker.unref()
  const lost = (err: unknown): void => {
    if (!slots.includes(slot)) return
    slots = slots.filter((s) => s !== slot)
    slot.run?.cancel(err)
    slot.run = undefined
    const next = queue.shift()
    if (undefined !== next) submit(next)
  }
  slot.worker.on('error', lost)
  slot.worker.on('exit', (code) => lost(new Error(`a dmog worker stopped with exit code ${code}`)))
  slots.push(slot)
  return slot
}

export function runOn(work: Work, feed: Feed, destination: Destination, signal: AbortSignal | undefined): Promise<void> {
  const run = new Run(work, feed, destination, signal)
  if (true === signal?.aborted) run.report(Fail.aborted())
  else submit(run)
  return run.done
}

export function stream(output: NodeJS.WritableStream): Destination {
  return {
    write: (bytes, done) => {
      output.write(bytes, done)
    },
    watch: (failed) => {
      output.on('error', failed)
      return () => output.removeListener('error', failed)
    },
  }
}

export class Collector implements Destination {
  private readonly chunks: Uint8Array[] = []

  write(bytes: Uint8Array, done: () => void): void {
    this.chunks.push(bytes)
    done()
  }

  watch(): () => void {
    return () => undefined
  }

  text(): string {
    return Buffer.concat(this.chunks).toString('utf8')
  }
}

export async function closeWorkers(): Promise<void> {
  const closing = slots
  slots = []
  for (const run of queue.splice(0)) run.report(Fail.aborted())
  await Promise.all(
    closing.map((slot) => {
      slot.run?.cancel(Fail.aborted())
      slot.run = undefined
      return slot.worker.terminate()
    }),
  )
}
