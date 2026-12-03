import { PassThrough } from 'node:stream'

import { Fail, Translation } from '@tabnas/dmog'

const translation = Translation.compile({ from: 'json', to: 'yaml' })

// An input that never ends, such as a client that stops sending.
const input = new PassThrough()
try {
  await translation.run(input, process.stdout, { signal: AbortSignal.timeout(100) })
} catch (err) {
  if (!(err instanceof Fail)) throw err
  console.log(err.code)
}

// A reader of a JSON array that never ends: [0,0,0,...
const encoder = new TextEncoder()
let pending = encoder.encode('[')
const endless = {
  read(buf: Uint8Array): number {
    if (pending.length === 0) pending = encoder.encode('0,'.repeat(1024))
    const n = Math.min(buf.length, pending.length)
    buf.set(pending.subarray(0, n))
    pending = pending.subarray(n)
    return n
  },
}
const discard = { write: (bytes: Uint8Array) => bytes.length }
try {
  translation.runSync(endless, discard, { deadline: Date.now() + 100 })
} catch (err) {
  if (!(err instanceof Fail)) throw err
  console.log(err.code)
}

// Output:
// ABORTED
// ABORTED
