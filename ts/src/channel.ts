/* Copyright (c) 2026 tabnas, MIT License */

// What the calling thread and a worker share for one asynchronous run: the
// slots of the Int32Array at the start of the run's SharedArrayBuffer, the
// ring of input bytes after them, and the messages the run's port carries.

import type { MessagePort } from 'node:worker_threads'

import type { ProgramSpec, TranslateSpec } from './core'

export const SEQ = 0
export const WORKER_SEQ = 1
export const ABORT = 2
export const INPUT = 3
export const WRITTEN = 4
export const TAKEN = 5
export const PENDING = 6
export const OUTPUT = 7
export const SLOTS = 8

export const OPEN = 0
export const ENDED = 1
export const FAILED = 2

// A power of two, so that a byte count that wraps past 2^32 still indexes
// the ring.
export const RING = 128 * 1024

export const PENDING_MAX = 128 * 1024

export type Work = { readonly kind: 'translate'; readonly spec: TranslateSpec } | { readonly kind: 'program'; readonly spec: ProgramSpec }

// A run's input is its text, or the ring.
export type Job = Work & {
  readonly sab: SharedArrayBuffer
  readonly port: MessagePort
  readonly text?: string
}

export type WireFail = {
  readonly code: string
  readonly message: string
  readonly path?: string
  readonly limit?: { readonly name: string; readonly value: number }
  readonly row?: number
  readonly col?: number
  readonly file?: string
  readonly committed: boolean
}

// What a worker posts: an output chunk, and then the run's end, a failure,
// or a defect's stack.
export type FromWorker =
  | { readonly type: 'out'; readonly bytes: Uint8Array }
  | { readonly type: 'done' }
  | { readonly type: 'fail'; readonly fail: WireFail }
  | { readonly type: 'defect'; readonly stack: string }

// Why the input or the output failed, posted before the slot says so.
export type ToWorker = { readonly input: string } | { readonly output: string }
