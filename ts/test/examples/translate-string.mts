import { Translation } from '@tabnas/dmog'

const translation = Translation.compile({ from: 'yaml', to: 'json' })
const json = await translation.runString('name: Ada\nlanguages: [en, fr]\n')
process.stdout.write(json)

// Output:
// {"name":"Ada","languages":["en","fr"]}
