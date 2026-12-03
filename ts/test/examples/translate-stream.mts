import { createReadStream } from 'node:fs'

import { translate } from '@tabnas/dmog'

await translate(createReadStream('server.yaml'), process.stdout, { from: 'yaml', to: 'toml' })

// Output:
// "server" = { "host" = "example.com", "port" = 8080, "tls" = true }
// "paths" = [ "/api", "/health" ]
