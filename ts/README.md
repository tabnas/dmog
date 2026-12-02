# @tabnas/dmog

The TypeScript build of `dmog`, a command that translates a document from
one data format into another as it reads it, and runs programs in the
[alchemy](https://github.com/tabnas/alchemy) language over JSON
documents. It reads and writes 22 formats, among them CSV, JSON, TOML,
XML, YAML, and the grammar notations ABNF, EBNF, and GBNF.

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

## Licence

MIT. The source is at [github.com/tabnas/dmog](https://github.com/tabnas/dmog).
