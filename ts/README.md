# @tabnas/dmog

The TypeScript build of `dmog`, a command that translates a document from
one data format into another as it reads it, and runs programs in the
[alchemy](https://github.com/tabnas/alchemy) language over JSON
documents. It reads and writes 22 formats, among them CSV, JSON, TOML,
XML, YAML, and the grammar notations ABNF, EBNF, and GBNF. The package
is also a library, which does the same for a Node.js program.

The documentation is at [dmog.tabnas.dev](https://dmog.tabnas.dev): a
tutorial, how-to guides, the reference, and explanation.

## Install

You need Node.js 24 or later:

```sh
npm install -g @tabnas/dmog
```

## Use

Translate a YAML file to TOML:

```sh
dmog translate --from yaml --to toml server.yaml
```

Run an alchemy program over a JSON document:

```sh
dmog run table.alc records.json
```

Every command and option is in the
[command-line reference](https://dmog.tabnas.dev/reference/command-line.html).
The TypeScript, Go, and Rust builds take the same command line and are
released together, at one version.

## Use as a library

Add the package to a project with `npm install @tabnas/dmog`. In an ES
module, a document held in a string translates like this:

<!-- test: quote ts/test/examples/translate-string.mts -->
```ts
import { Translation } from '@tabnas/dmog'

const translation = Translation.compile({ from: 'yaml', to: 'json' })
const json = await translation.runString('name: Ada\nlanguages: [en, fr]\n')
process.stdout.write(json)

// Output:
// {"name":"Ada","languages":["en","fr"]}
```

The run takes place on a worker thread, and the package's tests run this
example and check what it prints.
[Use the TypeScript library](https://dmog.tabnas.dev/how-to/use-the-typescript-library.html)
shows how to stream a file, run a program, read a failure, stop a run,
and run on the calling thread instead. The package's declarations,
`dist/index.d.ts`, are its API, and it may change in any release before
1.0.

## Licence

MIT. The source is at [github.com/tabnas/dmog](https://github.com/tabnas/dmog).
