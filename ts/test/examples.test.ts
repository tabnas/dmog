/* Copyright (c) 2026 tabnas, MIT License */

// The examples the TypeScript library's how-to guide and the README quote,
// test/examples/*.mts, each run as a program of its own in a directory
// holding the site's example files (examples/), and held to the comment at
// its end: `// Output:` and the lines after it are what it prints, and
// `// NAME:` and the lines after it are what it leaves in the file NAME.

import { describe, it } from 'node:test'
import assert from 'node:assert'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SOURCES = join(__dirname, '..', 'test', 'examples')
const BUILT = join(__dirname, 'examples')
const FILES = join(__dirname, '..', '..', 'examples')

// What the comment at the end of an example says it writes: `output` for
// standard output, and a file's name for the file.
function expected(source: string): Map<string, string> {
  const blocks = new Map<string, string[]>()
  let block: string[] | undefined
  for (const line of source.split('\n')) {
    const header = /^\/\/ (Output|[\w-]+\.\w+):$/.exec(line)
    if (null !== header) {
      block = []
      blocks.set('Output' === header[1] ? 'output' : header[1], block)
    } else if (undefined !== block && line.startsWith('//')) {
      block.push(line.replace(/^\/\/ ?/, ''))
    } else {
      block = undefined
    }
  }
  return new Map([...blocks].map(([name, lines]) => [name, lines.join('\n').trimEnd()]))
}

describe('the library examples', () => {
  const names = readdirSync(SOURCES)
    .filter((name) => name.endsWith('.mts'))
    .sort()
  for (const name of names) {
    it(name, () => {
      const want = expected(readFileSync(join(SOURCES, name), 'utf8'))
      assert.ok(want.has('output'), `${name} has no // Output: comment`)
      const dir = mkdtempSync(join(tmpdir(), 'dmog-example-'))
      try {
        cpSync(FILES, dir, { recursive: true })
        const run = spawnSync(process.execPath, [join(BUILT, name.replace(/\.mts$/, '.mjs'))], {
          cwd: dir,
          encoding: 'utf8',
          timeout: 60_000,
        })
        assert.equal(run.status, 0, run.stderr)
        assert.equal(run.stderr, '')
        for (const [file, text] of want) {
          const got = 'output' === file ? run.stdout : readFileSync(join(dir, file), 'utf8')
          assert.equal(got.replace(/\r\n/g, '\n').trimEnd(), text, `${name}: ${file}`)
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }
})
