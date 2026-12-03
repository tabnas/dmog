/* Copyright (c) 2026 tabnas, MIT License */

// The library (src/index.ts), as a program that embeds it calls it: every
// case of test/library.json, the cases the three builds' libraries share,
// in every form the library runs it, and the asynchronous forms'
// cancellation, backpressure and worker pool.

import { after, describe, it } from 'node:test'
import assert from 'node:assert'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough, Readable, Writable } from 'node:stream'

import {
  Fail,
  Program,
  Translation,
  canon,
  check,
  closeWorkers,
  explain,
  explainJson,
  format,
  formats,
  formatsJson,
  parsedFormats,
  translate,
  translateSync,
} from '../dist/index'
import type { ProgramOptions, Source, SyncInput, SyncOutput, TranslateOptions } from '../dist/index'

type Case = {
  name: string
  call: 'translate' | 'program' | 'canon' | 'format' | 'check' | 'explain' | 'explain-json' | 'formats'
  options?: Record<string, unknown>
  source?: Source
  input?: string
  output?: string
  fail?: { code: string; message?: string; partial?: string }
  count?: number
}

const CASES: Case[] = JSON.parse(readFileSync(join(__dirname, '..', '..', 'test', 'library.json'), 'utf8')).cases

// What a form of a run wrote, and how it failed, if it did.
type Ran = { out: string; error?: unknown }

// A case's options as the library takes them: `max_output_bytes` is the
// one limit a case sets.
function optionsOf<T>(options: Record<string, unknown> | undefined): T {
  const { max_output_bytes, ...rest } = options ?? {}
  return (undefined === max_output_bytes ? rest : { ...rest, limits: { max_output_bytes } }) as T
}

function compiled(c: Case): Translation | Program {
  return 'translate' === c.call
    ? Translation.compile(optionsOf<TranslateOptions>(c.options))
    : Program.compile(c.source as Source, optionsOf<ProgramOptions>(c.options))
}

// The input a few bytes at a time, so that a read stops inside a token.
const PIECE = 7

function reader(text: string): SyncInput {
  const bytes = Buffer.from(text, 'utf8')
  let at = 0
  return {
    read(buf: Uint8Array): number {
      const n = Math.min(PIECE, buf.length, bytes.length - at)
      buf.set(bytes.subarray(at, at + n))
      at += n
      return n
    },
  }
}

function pieces(text: string): Buffer[] {
  const bytes = Buffer.from(text, 'utf8')
  const all: Buffer[] = []
  for (let at = 0; at < bytes.length; at += PIECE) all.push(bytes.subarray(at, at + PIECE))
  return all
}

class Gathered implements SyncOutput {
  readonly chunks: Uint8Array[] = []

  write(bytes: Uint8Array): number {
    this.chunks.push(Buffer.from(bytes))
    return bytes.length
  }

  text(): string {
    return Buffer.concat(this.chunks).toString('utf8')
  }
}

function collecting(): { stream: Writable; text(): string } {
  const chunks: Buffer[] = []
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk)
      done()
    },
  })
  return { stream, text: () => Buffer.concat(chunks).toString('utf8') }
}

async function caught(run: () => unknown, out: () => string): Promise<Ran> {
  try {
    await run()
  } catch (error) {
    return { out: out(), error }
  }
  return { out: out() }
}

// Each form of a run, and whether it shows what was written before a
// failure.
const FORMS: Array<[string, boolean, (c: Case) => Promise<Ran>]> = [
  [
    'runStringSync',
    false,
    (c) => {
      let out = ''
      return caught(
        () => (out = compiled(c).runStringSync(c.input ?? '')),
        () => out,
      )
    },
  ],
  [
    'runSync with a reader and a writer',
    true,
    (c) => {
      const out = new Gathered()
      return caught(
        () => compiled(c).runSync(reader(c.input ?? ''), out),
        () => out.text(),
      )
    },
  ],
  [
    'run with Node streams',
    true,
    (c) => {
      const out = collecting()
      return caught(
        () => compiled(c).run(Readable.from(pieces(c.input ?? '')), out.stream),
        () => out.text(),
      )
    },
  ],
  [
    'runString',
    false,
    (c) => {
      let out = ''
      return caught(
        async () => (out = await compiled(c).runString(c.input ?? '')),
        () => out,
      )
    },
  ],
]

// The one-call forms of a translation.
const ONE_CALL: Array<[string, boolean, (c: Case) => Promise<Ran>]> = [
  [
    'translateSync',
    true,
    (c) => {
      const out = new Gathered()
      return caught(
        () => translateSync(reader(c.input ?? ''), out, optionsOf<TranslateOptions>(c.options)),
        () => out.text(),
      )
    },
  ],
  [
    'translate',
    true,
    (c) => {
      const out = collecting()
      return caught(
        () => translate(Readable.from(pieces(c.input ?? '')), out.stream, optionsOf<TranslateOptions>(c.options)),
        () => out.text(),
      )
    },
  ],
]

function isFail(code: string): (err: unknown) => boolean {
  return (err) => err instanceof Fail && code === err.code
}

function hold(c: Case, form: string, shows: boolean, ran: Ran): void {
  const fail = c.fail
  if (undefined === fail) {
    if (undefined !== ran.error) throw ran.error
    assert.equal(ran.out, c.output, form)
    return
  }
  assert.ok(ran.error instanceof Fail, `${form}: a Fail, not ${String(ran.error)}, after ${JSON.stringify(ran.out)}`)
  assert.equal(ran.error.code, fail.code, `${form}: ${ran.error.message}`)
  if (undefined !== fail.message) assert.equal(ran.error.message, fail.message, form)
  if (undefined !== fail.partial && shows) assert.equal(ran.out, fail.partial, form)
}

// A call that answers text, or fails.
function answer(c: Case, call: () => string | void): void {
  hold(c, c.call, false, (() => {
    try {
      return { out: call() ?? '' }
    } catch (error) {
      return { out: '', error }
    }
  })())
}

after(() => closeWorkers())

describe('the shared library cases', () => {
  for (const c of CASES) {
    switch (c.call) {
      case 'translate':
      case 'program':
        for (const [form, shows, run] of 'translate' === c.call ? [...FORMS, ...ONE_CALL] : FORMS) {
          it(`${c.name}: ${form}`, async () => hold(c, form, shows, await run(c)))
        }
        break
      case 'canon':
        it(c.name, () => answer(c, () => canon(c.source as Source)))
        break
      case 'format':
        it(c.name, () => answer(c, () => format(c.source as Source)))
        break
      case 'check':
        it(c.name, () => answer(c, () => check(c.source as Source)))
        break
      case 'explain':
        it(c.name, () => answer(c, () => explain(c.source as Source)))
        break
      case 'explain-json':
        it(c.name, () => answer(c, () => explainJson(c.source as Source)))
        break
      case 'formats':
        it(c.name, () => {
          const listed = formats()
          assert.equal(listed.length, c.count)
          assert.deepStrictEqual(listed, JSON.parse(formatsJson()))
        })
        break
      default:
        it(c.name, () => assert.fail(`${c.name} makes the call ${String(c.call)}, which the library has not`))
    }
  }
})

describe('the options', () => {
  // A program over the json grammar's rule passes, as its package's part
  // spells it.
  const transducer: Source = {
    name: 'transducer.alc',
    text:
      'def export [input]\n  transduce-tree\n    record\n' +
      '      entry :map (record (entry :container :object))\n' +
      '      entry :list (record (entry :container :array))\n' +
      '      entry :pair (record (entry :key 0))\n' +
      '      entry :val (record (entry :scalar 0))\n    input\n',
  }

  it('parsedFormats is the formats a program reads the rule passes of, as formats lists them', () => {
    const parsed = parsedFormats()
    const ids = formats().map((f) => f.id)
    assert.deepStrictEqual(
      parsed,
      ids.filter((id) => parsed.includes(id)),
    )
    assert.ok(parsed.includes('json') && !parsed.includes('expr'), parsed.join(', '))
    for (const id of ids.filter((id) => !parsed.includes(id))) {
      assert.throws(() => Program.compile(transducer, { grammar: id }), isFail('INPUT_INVALID'), id)
    }
    const doc = '{"a":[1,2.50,"x",{"b":null}],"c":{},"e":1e21}'
    assert.equal(Program.compile(transducer, { grammar: 'json' }).runStringSync(doc), `${doc}\n`)
  })

  it('an empty key is a key, and none is the default', async () => {
    const empty = Translation.compile({ from: 'json', to: 'toml', key: '' })
    assert.equal(empty.runStringSync('42'), '"" = 42\n')
    assert.equal(await empty.runString('42'), '"" = 42\n')
    assert.equal(Translation.compile({ from: 'json', to: 'toml' }).runStringSync('42'), '"items" = 42\n')
  })

  it('a bad option fails with INPUT_INVALID, naming the option', () => {
    for (const [options, message] of [
      [{ from: 'nope', to: 'json' }, /^TranslateOptions\.from takes abnf, .* or zon, not "nope"$/],
      [{ from: 'json', to: 'json', path: 'people' }, /^TranslateOptions\.path takes a JSON array/],
      [{ from: 'json', to: 'json', limits: { max_ouput_bytes: 5 } }, /^TranslateOptions\.limits takes max_depth, /],
      [{ from: 'json', to: 'json', limits: { max_depth: -1 } }, /^TranslateOptions\.limits\.max_depth takes a whole/],
    ] as Array<[TranslateOptions, RegExp]>) {
      assert.throws(
        () => Translation.compile(options),
        (err: unknown) => isFail('INPUT_INVALID')(err) && message.test((err as Fail).message),
        message.source,
      )
    }
    assert.throws(
      () => Program.compile(transducer, { render: 'xml' as 'csv' }),
      (err: unknown) => isFail('INPUT_INVALID')(err) && (err as Fail).message.startsWith('ProgramOptions.render takes'),
    )
  })
})

describe('the program commands', () => {
  it("explainJson answers explain's report as one JSON object", () => {
    const table = CASES.find((c) => 'explain' === c.call)?.source as Source
    const report = JSON.parse(explainJson(table))
    assert.equal(report.entry, 'export')
    assert.ok(explain(table).includes(`Protocol:              ${report.protocol.join(' → ')}\n`), explain(table))
    assert.throws(() => explainJson({ name: 'x.alc', text: 'def x 1' }), isFail('DSL_TYPE_ERROR'))
  })
})

describe('the asynchronous runs', () => {
  it('an AbortSignal stops a run with ABORTED', async () => {
    const input = new PassThrough()
    input.write('[1,2,')
    const controller = new AbortController()
    const run = Translation.compile({ from: 'json', to: 'json' }).run(input, collecting().stream, {
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 100)
    await assert.rejects(run, isFail('ABORTED'))
  })

  it('a signal aborted already refuses the run', async () => {
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(
      translate('{}', collecting().stream, { from: 'json', to: 'json', signal: controller.signal }),
      isFail('ABORTED'),
    )
  })

  // The output is written a slow chunk at a time, far slower than the
  // worker makes it: what waits for the stream stays within what the
  // worker may have in flight, and the stream still gets all of it.
  it('a slow output gets the whole output, its backlog held flat', async () => {
    const doc = `[${Array.from({ length: 30000 }, (_, i) => `{"id":${i},"name":"n${i}"}`).join(',')}]`
    const translation = Translation.compile({ from: 'json', to: 'json', whole: true })
    const want = translation.runStringSync(doc)
    const chunks: Buffer[] = []
    let backlog = 0
    const slow = new Writable({
      highWaterMark: 1024,
      write(chunk: Buffer, _encoding, done) {
        chunks.push(chunk)
        backlog = Math.max(backlog, this.writableLength)
        setTimeout(done, 100)
      },
    })
    await translation.run(Readable.from([Buffer.from(doc)]), slow)
    assert.equal(Buffer.concat(chunks).toString('utf8'), want)
    assert.ok(want.length > 4 * 128 * 1024, `${want.length} bytes is long enough to need the backpressure`)
    assert.ok(backlog <= 256 * 1024, `${backlog} bytes waited on the output`)
  })

  it('an output that fails rejects the run with OUTPUT_FAILED', async () => {
    const failing = new Writable({
      write(_chunk, _encoding, done) {
        done(new Error('the disk is full'))
      },
    })
    await assert.rejects(
      Translation.compile({ from: 'json', to: 'json' }).run('[1,2,3]', failing),
      (err: unknown) =>
        isFail('OUTPUT_FAILED')(err) && (err as Fail).message === 'writing the output failed: the disk is full',
    )
  })

  it('an input that fails rejects the run with INPUT_INVALID', async () => {
    async function* failing(): AsyncGenerator<Buffer> {
      yield Buffer.from('[1,')
      throw new Error('the disk went away')
    }
    await assert.rejects(
      Translation.compile({ from: 'json', to: 'json' }).run(failing(), collecting().stream),
      (err: unknown) => isFail('INPUT_INVALID')(err) && (err as Fail).message === 'unreadable: the disk went away',
    )
  })

  // Twice as many runs as the pool has workers at most: the rest wait for
  // a worker, and each gets its own output.
  it('runs beyond the pool wait their turn', async () => {
    const translation = Translation.compile({ from: 'yaml', to: 'json' })
    const outs = await Promise.all(Array.from({ length: 8 }, (_, i) => translation.runString(`n: ${i}\n`)))
    assert.deepStrictEqual(
      outs,
      Array.from({ length: 8 }, (_, i) => `{"n":${i}}\n`),
    )
  })

  it('an idle pool does not keep the process alive', () => {
    const index = join(__dirname, '..', 'dist', 'index.js')
    const script =
      `require(${JSON.stringify(index)}).Translation.compile({ from: 'yaml', to: 'json' })` +
      `.runString('a: 1\\n').then((out) => process.stdout.write(out))`
    const child = spawnSync(process.execPath, ['-e', script], { timeout: 60000 })
    assert.equal(child.status, 0, `${child.signal ?? ''} ${child.stderr}`)
    assert.equal(child.stdout.toString(), '{"a":1}\n')
  })

  it('closeWorkers resolves, and a later run starts the pool again', async () => {
    const translation = Translation.compile({ from: 'yaml', to: 'json' })
    assert.equal(await translation.runString('a: 1\n'), '{"a":1}\n')
    await closeWorkers()
    assert.equal(await translation.runString('a: 2\n'), '{"a":2}\n')
    await closeWorkers()
    await closeWorkers()
  })
})

describe('the synchronous runs', () => {
  it('a deadline in the past fails a run with ABORTED', () => {
    const translation = Translation.compile({ from: 'json', to: 'json' })
    const past = Date.now() - 1
    assert.throws(() => translation.runStringSync('{}', { deadline: past }), isFail('ABORTED'))
    assert.throws(() => translation.runSync(reader('{}'), new Gathered(), { deadline: past }), isFail('ABORTED'))
    assert.throws(
      () => translateSync('{}', new Gathered(), { from: 'json', to: 'json', deadline: past }),
      isFail('ABORTED'),
    )
    const program = Program.compile({ name: 'echo.alc', text: 'def export [input] input\n' })
    assert.throws(() => program.runStringSync('[1]', { deadline: past }), isFail('ABORTED'))
  })

  // Each read waits 10 ms, so the whole document would take some 4 s.
  it('a deadline that passes during a run stops it with ABORTED', () => {
    const doc = Buffer.from(`[${Array.from({ length: 50000 }, () => '1').join(',')}]`)
    const sleep = new Int32Array(new SharedArrayBuffer(4))
    let at = 0
    const slow = {
      read(buf: Uint8Array): number {
        Atomics.wait(sleep, 0, 0, 10)
        const n = Math.min(256, buf.length, doc.length - at)
        buf.set(doc.subarray(at, at + n))
        at += n
        return n
      },
    }
    const started = Date.now()
    assert.throws(
      () => Translation.compile({ from: 'json', to: 'json' }).runSync(slow, new Gathered(), { deadline: started + 200 }),
      isFail('ABORTED'),
    )
    assert.ok(Date.now() - started < 2000, `stopped after ${Date.now() - started} ms`)
  })
})
