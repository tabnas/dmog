import { closeSync, openSync, readSync, writeSync } from 'node:fs'

import { Translation, translateSync } from '@tabnas/dmog'

// A document held in a string.
const translation = Translation.compile({ from: 'csv', to: 'json' })
process.stdout.write(translation.runStringSync('title,year\nNotes on Formats,2021\n'))

// A reader and a writer over files, read and written as the run goes.
const input = openSync('books.csv', 'r')
const output = openSync('books.yaml', 'w')
try {
  translateSync(
    { read: (buf) => readSync(input, buf) },
    { write: (bytes) => writeSync(output, bytes) },
    { from: 'csv', to: 'yaml' },
  )
} finally {
  closeSync(input)
  closeSync(output)
}

// Output:
// [{"title":"Notes on Formats","year":"2021"}]
//
// books.yaml:
// - "title": "A Book of Examples"
//   "author": "A. N. Author"
//   "year": "1999"
// - "title": "Notes on Formats"
//   "author": "B. Writer"
//   "year": "2021"
