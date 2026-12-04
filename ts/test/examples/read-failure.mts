import { Code, Fail, Translation } from '@tabnas/dmog'

const translation = Translation.compile({ from: 'json', to: 'yaml' })
try {
  await translation.runString('{"a":')
} catch (err) {
  if (!(err instanceof Fail)) throw err
  if (err.code === Code.INPUT_INVALID) console.log('not JSON, at line', err.row)
  console.log(err.committedOutput)
  console.log(JSON.stringify(err))
}

// Output:
// not JSON, at line 1
// false
// {"code":"INPUT_INVALID","message":"unexpected: unexpected character(s):","row":1,"col":6,"output":"none"}
