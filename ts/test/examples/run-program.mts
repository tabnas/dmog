import { createReadStream, readFileSync } from 'node:fs'

import { Program } from '@tabnas/dmog'

const source = { name: 'table.alc', text: readFileSync('table.alc', 'utf8') }
const program = Program.compile(source, { render: 'json' })
await program.run(createReadStream('records.json'), process.stdout)

// Output:
// [{"Identifier":123,"Full name":"Alice","Balance":50.25},{"Identifier":456,"Full name":"Bob","Balance":72}]
