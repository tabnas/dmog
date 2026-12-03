/* Copyright (c) 2026 tabnas, MIT License */

// The exported VERSION must equal package.json "version". A release that
// bumps one and forgets the other fails here instead of shipping a package
// that misstates its own version. Mirrors go/cmd/dmog/version_test.go and
// rs/tests/version_test.rs.

import { describe, it } from 'node:test'
import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The package as a consumer loads it: ts/, whose main is the library,
// dist/index.js. This file runs from ts/dist-test, one level below.
const api: { VERSION: unknown } = require('..')
// The command's module, as the package exports it.
const cli: { VERSION: unknown; main: unknown } = require('@tabnas/dmog/cli')
const pkg: { name: string; version: string } = JSON.parse(
  readFileSync(join(__dirname, '..', 'package.json'), 'utf8'),
)

describe('version', () => {
  it('VERSION matches package.json', () => {
    assert.equal(
      api.VERSION,
      pkg.version,
      `VERSION drift: ${pkg.name} exports ${String(api.VERSION)} but package.json is ` +
        `${pkg.version}. Both are rewritten by admin/publish.sh at release; ` +
        `if you bumped one by hand, bump the other.`,
    )
  })

  it('the package name resolves to the library, as main does', () => {
    assert.strictEqual(require('@tabnas/dmog'), api)
  })

  it("the command's module exports main and the same VERSION", () => {
    assert.equal(typeof cli.main, 'function')
    assert.equal(cli.VERSION, pkg.version)
  })

  it('VERSION is exported and looks like a semver', () => {
    assert.equal(typeof api.VERSION, 'string', 'VERSION must be exported as a string')
    assert.match(String(api.VERSION), /^\d+\.\d+\.\d+$/, 'VERSION must be x.y.z')
  })
})
