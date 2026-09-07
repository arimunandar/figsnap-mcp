// Keep server.json's two version fields in step with package.json.
//
// The publish workflow refuses a release where the tag, package.json and
// server.json disagree, which is the right guard and fired on 0.2.0: `npm
// version` bumps package.json and knows nothing about the MCP registry
// manifest. So this runs as the `version` lifecycle script — after the bump,
// before the commit — and stages the result, which puts server.json in the
// version commit where it belongs.

import { readFile, writeFile } from 'node:fs/promises'

const version = JSON.parse(await readFile('package.json', 'utf8')).version
const path = 'server.json'
const manifest = JSON.parse(await readFile(path, 'utf8'))

const before = [manifest.version, manifest.packages?.[0]?.version]
manifest.version = version
if (manifest.packages?.[0] !== undefined) manifest.packages[0].version = version

await writeFile(path, JSON.stringify(manifest, null, 2) + '\n')
console.log(`server.json ${before.join(' / ')} -> ${version}`)
