/* Copyright (c) 2026 tabnas, MIT License */

// A worker of the pool in ./pool: it runs each job it is posted on the
// synchronous core, reading the job's input from the shared ring and
// posting its output back.

import { parentPort, receiveMessageOnPort } from 'node:worker_threads'
import type { MessagePort } from 'node:worker_threads'

import { Fail, isFail } from '@tabnas/alchemy/shared'
import type { Writer } from '@tabnas/alchemy/shared'

import {
  ABORT,
  ENDED,
  FAILED,
  INPUT,
  OUTPUT,
  PENDING,
  PENDING_MAX,
  RING,
  SEQ,
  SLOTS,
  TAKEN,
  WORKER_SEQ,
  WRITTEN,
} from './channel'
import type { FromWorker, Job, ToWorker, Work } from './channel'
import { CompiledProgram, CompiledTranslation, Stop } from './core'
import type { Document } from './core'
import type { Reader } from './translate'

const CACHED = 16

const cache = new Map<string, CompiledTranslation | CompiledProgram>()

function compiled(work: Work): CompiledTranslation | CompiledProgram {
  const key = `${work.kind}:${JSON.stringify(work.spec)}`
  let found = cache.get(key)
  if (undefined !== found) {
    cache.delete(key)
  } else {
    found = 'translate' === work.kind ? CompiledTranslation.compile(work.spec) : CompiledProgram.compile(work.spec)
    if (CACHED <= cache.size) cache.delete(cache.keys().next().value as string)
  }
  cache.set(key, found)
  return found
}

// Why the calling thread's input or output failed, which it posts before
// the slots say so.
class Inbox {
  private readonly reasons: { input?: string; output?: string } = {}

  constructor(private readonly port: MessagePort) {}

  reason(of: 'input' | 'output'): string {
    for (let got = receiveMessageOnPort(this.port); undefined !== got; got = receiveMessageOnPort(this.port)) {
      Object.assign(this.reasons, got.message as ToWorker)
    }
    return this.reasons[of] ?? `the ${of} failed`
  }
}

class RingReader implements Reader {
  private taken = 0

  constructor(
    private readonly ctrl: Int32Array,
    private readonly ring: Uint8Array,
    private readonly inbox: Inbox,
  ) {}

  read(buf: Uint8Array): number {
    for (;;) {
      const seq = Atomics.load(this.ctrl, SEQ)
      if (0 !== Atomics.load(this.ctrl, ABORT)) throw Fail.aborted()
      // The state is read before the count: the input is marked ended only
      // after its last bytes are counted, so an end seen here has none
      // left uncounted.
      const input = Atomics.load(this.ctrl, INPUT)
      const held = (Atomics.load(this.ctrl, WRITTEN) - this.taken) | 0
      if (0 < held) {
        const n = Math.min(held, buf.length)
        const at = this.taken & (RING - 1)
        const first = Math.min(n, RING - at)
        buf.set(this.ring.subarray(at, at + first), 0)
        if (first < n) buf.set(this.ring.subarray(0, n - first), first)
        this.taken = (this.taken + n) | 0
        Atomics.store(this.ctrl, TAKEN, this.taken)
        Atomics.add(this.ctrl, WORKER_SEQ, 1)
        Atomics.notify(this.ctrl, WORKER_SEQ)
        return n
      }
      if (ENDED === input) return 0
      if (FAILED === input) throw new Error(this.inbox.reason('input'))
      Atomics.wait(this.ctrl, SEQ, seq)
    }
  }
}

class PortWriter implements Writer {
  constructor(
    private readonly ctrl: Int32Array,
    private readonly port: MessagePort,
    private readonly inbox: Inbox,
  ) {}

  write(bytes: Uint8Array): number {
    for (;;) {
      const seq = Atomics.load(this.ctrl, SEQ)
      if (0 !== Atomics.load(this.ctrl, ABORT)) throw Fail.aborted()
      if (FAILED === Atomics.load(this.ctrl, OUTPUT)) throw new Error(this.inbox.reason('output'))
      if (Atomics.load(this.ctrl, PENDING) < PENDING_MAX) break
      Atomics.wait(this.ctrl, SEQ, seq)
    }
    // A copy in a buffer of its own, to transfer: `bytes` may be a view of
    // the writer's buffer or of Node's pool, and a Buffer's `slice` shares
    // its memory.
    const copy = new Uint8Array(bytes)
    Atomics.add(this.ctrl, PENDING, copy.length)
    const out: FromWorker = { type: 'out', bytes: copy }
    this.port.postMessage(out, [copy.buffer])
    return bytes.length
  }
}

function report(err: unknown): FromWorker {
  if (!isFail(err)) {
    return { type: 'defect', stack: err instanceof Error ? (err.stack ?? err.message) : String(err) }
  }
  const { code, message, path, limit, row, col, file } = err
  return { type: 'fail', fail: { code, message, path, limit, row, col, file, committed: err.committedOutput } }
}

function run(job: Job): void {
  const ctrl = new Int32Array(job.sab, 0, SLOTS)
  const inbox = new Inbox(job.port)
  const stop = new Stop(() => 0 !== Atomics.load(ctrl, ABORT))
  const document: Document =
    undefined !== job.text
      ? { text: job.text }
      : { reader: new RingReader(ctrl, new Uint8Array(job.sab, SLOTS * 4, RING), inbox) }
  let outcome: FromWorker = { type: 'done' }
  try {
    compiled(job).run(document, new PortWriter(ctrl, job.port, inbox), stop)
  } catch (err) {
    outcome = report(err)
  }
  job.port.postMessage(outcome)
  Atomics.add(ctrl, WORKER_SEQ, 1)
  Atomics.notify(ctrl, WORKER_SEQ)
}

parentPort?.on('message', run)
