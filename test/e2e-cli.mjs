// The `figsnap` command, end to end.
//
// The chain is the MCP server's, so e2e-mcp.mjs already covers what a tool
// answers. This covers what only the command does: it starts the daemon when
// there is none, reads flags as the types the schema gives them, writes a
// picture to a file, and fails with an exit code and a sentence.

import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { WebSocket } from 'ws'
import { toolManifest } from '../agent/lib/tools.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const out = []
const check = (name, ok, detail = '') => {
  out.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`)
}

const PORT = await new Promise((settle) => {
  const probe = createServer()
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address()
    probe.close(() => settle(port))
  })
})
const HOME = await mkdtemp(join(tmpdir(), 'figsnap-cli-suite-'))
const env = { ...process.env, HOME, FIGSNAP_MCP_URL: `http://127.0.0.1:${PORT}` }
delete env.FIGSNAP_MCP_TOKEN
delete env.FIGSNAP_MCP_ALLOW_EDITS

function figsnap(...args) {
  return new Promise((settle) => {
    const child = spawn(process.execPath, [join(root, 'agent/cli.mjs'), ...args], { env })
    const result = { stdout: '', stderr: '' }
    child.stdout.on('data', (chunk) => (result.stdout += chunk))
    child.stderr.on('data', (chunk) => (result.stderr += chunk))
    child.on('close', (code) => settle({ ...result, code }))
  })
}

const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(64, 88)])
const calls = []
function answer(command, params) {
  calls.push({ command, params })
  if (command === 'get_selection') return { page: 'Page 1', rows: [{ id: '1:2', name: 'CTA' }] }
  if (command === 'export_png') return { png: PNG.toString('base64') }
  return { command, params }
}

// ------------------------------------------------------------- no daemon yet

const names = toolManifest().map((tool) => tool.name.replace(/^fig(ma|snap)_/, ''))
check('no two tools share a short name, and none hides `status`',
  new Set(names).size === names.length && !names.includes('status'))

const help = await figsnap('--help')
check('--help lists every tool and starts nothing',
  help.code === 0 && names.every((name) => help.stdout.includes(`  ${name} `)) && help.stderr === '')

const typo = await figsnap('get_tree', '--dept', '2')
check('an argument the tool does not have is refused by name', typo.code === 1 && typo.stderr.includes('--dept'))
const word = await figsnap('get_tree', '--depth', 'deep')
check('and so is a value of the wrong type', word.code === 1 && word.stderr.includes('integer'), word.stderr.trim())

const elsewhere = await new Promise((settle) => {
  const child = spawn(process.execPath, [join(root, 'agent/cli.mjs'), 'status'],
    { env: { ...env, FIGSNAP_MCP_URL: 'http://figsnap.invalid:1' } })
  let stderr = ''
  child.stderr.on('data', (chunk) => (stderr += chunk))
  child.on('close', (code) => settle({ code, stderr }))
})
check('a daemon on another machine is never started here',
  elsewhere.code === 1 && elsewhere.stderr.includes('No figsnap-mcp daemon'), elsewhere.stderr.trim())

// ------------------------------------------------- it starts one, and finds it

const starting = figsnap('get_selection')
let token = ''
while (token === '') {
  token = (await readFile(join(HOME, '.figsnap-mcp/agent-token'), 'utf8').catch(() => '')).trim()
  await new Promise((settle) => setTimeout(settle, 50))
}

// A plugin that was already open in Figma redials until the daemon is back.
const panel = await new Promise((settle) => {
  const dial = () => {
    const socket = new WebSocket(`ws://127.0.0.1:${PORT}/panel?token=${encodeURIComponent(token)}`, { origin: 'null' })
    socket.on('open', () => settle(socket))
    socket.on('error', () => setTimeout(dial, 200))
  }
  dial()
})
panel.on('message', (raw) => {
  const message = JSON.parse(raw.toString())
  if (message.kind !== 'request') return
  panel.send(JSON.stringify({ kind: 'response', id: message.id, ok: true, data: answer(message.command, message.params) }))
})

const first = await starting
const pid = Number(/pid (\d+)/.exec(first.stderr)?.[1])
check('the first call starts the daemon, waits for the plugin, and answers',
  first.code === 0 && JSON.parse(first.stdout).rows[0].id === '1:2' && pid > 0, first.stderr.trim())

const status = await figsnap('status')
check('the next one finds it running', status.code === 0 && status.stderr === '' && JSON.parse(status.stdout).panelConnected === true)

// ------------------------------------------------------------------- answers

const picture = join(HOME, 'node.png')
const exported = await figsnap('export_png', '--nodeId', '1:2', '--scale', '3', '--out', picture)
check('a picture is written to --out, and its path is the answer',
  exported.stdout.trim() === picture && (await readFile(picture)).equals(PNG), exported.stdout.trim())
check('flags arrive as the types the schema gives them',
  calls.at(-1).params.nodeId === '1:2' && calls.at(-1).params.scale === 3, JSON.stringify(calls.at(-1)))

const unnamed = await figsnap('figma_export_png', '--nodeId', '1:2')
const temporary = unnamed.stdout.trim()
check('without --out it goes to a temporary file, and the full tool name works too',
  (await readFile(temporary)).equals(PNG), temporary)
await rm(temporary, { force: true })

const tree = join(HOME, 'tree.json')
const saved = await figsnap('get_selection', '--out', tree)
check('text goes to --out as well, so a large answer need not be printed',
  saved.stdout.trim() === tree && JSON.parse(await readFile(tree, 'utf8')).page === 'Page 1')

const write = await figsnap('set_text', '--nodeId', '1:2', '--text', 'Buy')
check('a write is still refused until the designer allows edits',
  write.code === 1 && write.stdout === '' && write.stderr.includes('Editing the file is switched off'))

panel.close()
let closed = await figsnap('get_selection')
for (let i = 0; i < 20 && closed.code === 0; i += 1) closed = await figsnap('get_selection')
check('and a closed plugin is said to be closed',
  closed.code === 1 && closed.stderr.includes('plugin is not open'), closed.stderr.trim().slice(0, 60))

process.kill(pid, 'SIGTERM')
await rm(HOME, { recursive: true, force: true })

const failed = out.filter((ok) => !ok).length
console.log(`\n${out.length - failed}/${out.length} passed`)
process.exit(failed === 0 ? 0 : 1)
