#!/usr/bin/env node
// figsnap — the Figma file the designer has open, from a terminal.
//
// The same tools as the MCP server and the same route into the daemon, for a
// caller that has a shell and no MCP client: a subagent, a script, a session
// that started before the server was registered. Two things differ because a
// terminal is on the other end. A picture is written to a file, since base64 on
// stdout is no use to anybody, and the daemon is started when it is not running,
// since there is no client configuration to have gone wrong.
//
//   figsnap ios_spec --nodeId 21:10314

import { spawn } from 'node:child_process'
import { mkdir, open, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { BASE, DAEMON, callTool } from './lib/client.mjs'
import { TOKEN_FILE } from './lib/paths.mjs'
import { toolManifest } from './lib/tools.mjs'
import { VERSION } from './lib/version.mjs'

const TOOLS = toolManifest()
const LOG_FILE = join(dirname(TOKEN_FILE), 'daemon.log')

/** The panel's longest wait between two attempts to reconnect; MAX_RETRY_MS in src/ui/bridge.ts. */
const PANEL_RETRY_MS = 15_000

const shortName = (tool) => tool.name.replace(/^fig(ma|snap)_/, '')

function fail(message) {
  console.error(message)
  process.exit(1)
}

// --------------------------------------------------------------------- help

function overview() {
  const width = Math.max(...TOOLS.map((tool) => shortName(tool).length))
  const rows = TOOLS.map((tool) => `  ${shortName(tool).padEnd(width)}  ${tool.description.split(/(?<=\.)\s/)[0]}`)
  return (
    `figsnap ${VERSION} — the open Figma file, from a terminal.\n\n` +
    '  figsnap <tool> [--argument value …] [--out file]\n' +
    '  figsnap <tool> --help      what it answers, and its arguments\n' +
    '  figsnap status             is the daemon running, is the plugin open\n\n' +
    'It starts the daemon when it is not running. The Figsnap MCP plugin has to be open in Figma.\n\n' +
    `${rows.join('\n')}`
  )
}

function describe(tool) {
  const required = tool.inputSchema.required ?? []
  const rows = Object.entries(tool.inputSchema.properties ?? {}).map(
    ([name, { type, enum: choices, description }]) =>
      `  --${name} <${choices?.join('|') ?? type}>${required.includes(name) ? ' (required)' : ''}\n      ${description ?? ''}`,
  )
  return (
    `figsnap ${shortName(tool)}\n\n${tool.description}\n\n` +
    `${rows.join('\n')}\n  --out <file>\n      Write the answer there and print the path. A picture goes to a temporary file without it.\n\n` +
    'An array or an object is written as JSON: --urls \'["https://…"]\''
  )
}

// ---------------------------------------------------------------- arguments

/** Flags named as the tool's own schema names them, read as the type it gives them. */
function parse(tool, argv) {
  const properties = tool.inputSchema.properties ?? {}
  const args = {}
  let out
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i].startsWith('--') ? argv[i].slice(2) : ''
    const type = name === 'out' ? 'string' : properties[name]?.type
    if (type === undefined) fail(`No such argument: ${argv[i]}. See: figsnap ${shortName(tool)} --help`)

    const next = argv[i + 1]
    if (type === 'boolean' && (next === undefined || next.startsWith('--'))) {
      args[name] = true
      continue
    }
    if (next === undefined) fail(`--${name} needs a value.`)
    i += 1
    if (name === 'out') out = next
    else if (type === 'string') args[name] = next
    else {
      try {
        args[name] = JSON.parse(next)
      } catch {
        fail(`--${name} is of type ${type}${type === 'array' || type === 'object' ? ', written as JSON' : ''}, not: ${next}`)
      }
    }
  }
  return { args, out }
}

// --------------------------------------------------------------- the daemon

async function health() {
  const response = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2_000) }).catch(() => null)
  return response?.ok ? response.json() : null
}

async function until(condition, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await condition()) return true
    await new Promise((settle) => setTimeout(settle, 200))
  }
  return false
}

/** Starts the daemon if nothing answers, and gives a plugin that is already open time to find it. */
async function ensureDaemon() {
  if ((await health()) !== null) return
  const { hostname, port } = new URL(BASE)
  if (!['127.0.0.1', 'localhost'].includes(hostname)) fail(`No figsnap-mcp daemon at ${BASE}.`)

  await mkdir(dirname(LOG_FILE), { recursive: true })
  const log = await open(LOG_FILE, 'a')
  const daemon = spawn(process.execPath, [DAEMON], {
    detached: true,
    stdio: ['ignore', log.fd, log.fd],
    env: { ...process.env, FIGSNAP_MCP_PORT: port },
  })
  daemon.unref()
  if (!(await until(async () => (await health()) !== null, 10_000))) fail(`The daemon did not start. Read ${LOG_FILE}.`)
  await log.close()
  console.error(`Started figsnap-mcp-daemon (pid ${daemon.pid}, log ${LOG_FILE}).`)
  await until(async () => (await health())?.panelConnected === true, PANEL_RETRY_MS + 1_000)
}

// ---------------------------------------------------------------------- run

const [command, ...rest] = process.argv.slice(2)

if (command === undefined || command === '--help' || command === '-h') {
  console.log(overview())
  process.exit(0)
}
if (command === '--version' || command === '-v') {
  console.log(VERSION)
  process.exit(0)
}
if (command === 'status') {
  await ensureDaemon()
  console.log(JSON.stringify(await health(), null, 2))
  process.exit(0)
}

const tool = TOOLS.find((entry) => entry.name === command || shortName(entry) === command)
if (tool === undefined) fail(`No such tool: ${command}. See: figsnap --help`)
if (rest.includes('--help') || rest.includes('-h')) {
  console.log(describe(tool))
  process.exit(0)
}

const { args, out } = parse(tool, rest)
await ensureDaemon()
const answer = await callTool(tool.name, args)
if (answer.error !== undefined) fail(answer.error)

const text = answer.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n')
const image = answer.content.find((block) => block.type === 'image')
if (image !== undefined) {
  const path = resolve(out ?? join(tmpdir(), `figsnap-${Date.now()}.png`))
  await writeFile(path, Buffer.from(image.data, 'base64'))
  if (text !== '') console.log(text)
  console.log(path)
} else if (out !== undefined) {
  await writeFile(out, text + '\n')
  console.log(resolve(out))
} else {
  console.log(text)
}
