import { Fail, Translation, closeWorkers } from '@tabnas/dmog'

const translation = Translation.compile({ from: 'csv', to: 'json' })

// Closing the workers stops the runs still under way: each fails with
// ABORTED.
const running = translation.runString('name\nAda\n').catch((err: unknown) => err)
await closeWorkers()
const stopped = await running
if (stopped instanceof Fail) console.log(stopped.code)

// A later run starts the workers again.
process.stdout.write(await translation.runString('name\nAlan\n'))

// Output:
// ABORTED
// [{"name":"Alan"}]
