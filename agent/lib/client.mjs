// The way into the daemon, for everything that is not the daemon.
//
// The MCP server and the `figsnap` command both ask the same questions down the
// same `POST /tool` route, and what is worth sharing is less the request than the
// wording: which of the four things went wrong, and what fixes it.

import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_AGENT_URL, TOKEN_FILE } from './paths.mjs'

export const BASE = (process.env.FIGSNAP_MCP_URL ?? DEFAULT_AGENT_URL).replace(/\/+$/, '')

/** The daemon's own entry point, so advice for starting it can name the real path. */
export const DAEMON = join(dirname(fileURLToPath(import.meta.url)), '..', 'index.mjs')

/**
 * How long to wait on the daemon before giving up on one call.
 *
 * Longer than the daemon's own 30s wait for the panel, so its answer — which
 * names which of the three things went wrong — wins the race and the caller is
 * told something useful. Without any timeout at all, a daemon that accepted the
 * connection and then stopped answering hangs the MCP client for ever: there is
 * no cancellation on a tool call, so the session simply stops.
 */
const CALL_TIMEOUT_MS = 45_000

/**
 * The daemon's own token file, so a client on this machine needs no setup. Read
 * on every call: the file may not exist until the daemon's first start, and
 * `--new-token` replaces it under a client that is already running.
 */
async function resolveToken() {
  const fromEnv = process.env.FIGSNAP_MCP_TOKEN
  if (typeof fromEnv === 'string' && fromEnv !== '') return fromEnv
  const stored = await readFile(TOKEN_FILE, 'utf8').catch(() => null)
  return stored === null ? '' : stored.trim()
}

/** Why a call could not even be attempted, in words the caller can act on. */
function unreachable(error) {
  const why = error instanceof Error ? error.message : String(error)
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return (
      `The figsnap-mcp daemon at ${BASE} accepted the request and did not answer within ` +
      `${Math.round(CALL_TIMEOUT_MS / 1000)}s. It is probably wedged — restart it, and check the Figma ` +
      'plugin is still open.'
    )
  }
  const refused = why.includes('ECONNREFUSED') || why.includes('fetch failed') || why.includes('ECONNRESET')
  return refused
    ? `No figsnap-mcp daemon at ${BASE}. Start it with \`figsnap-mcp-daemon\` on the machine running Figma ` +
        `(or \`node ${DAEMON}\`), then open the plugin so it has a file to reach.`
    : `The figsnap-mcp daemon is not answering: ${why}`
}

/**
 * Every call — a tool the agent chose, or a resource a client is reading —
 * leaves through the one `POST /tool` route. Answering with `{error}` rather
 * than throwing, because which of the three things went wrong is the useful
 * part and each has a different fix.
 */
export async function callTool(name, args) {
  let answer
  try {
    const response = await fetch(`${BASE}/tool`, {
      method: 'POST',
      // This process was started by the caller, so its directory is the
      // project. The daemon's own may be anywhere — it is started by hand, often
      // long before and somewhere else — so a tool that answers about a
      // directory needs to be told which one rather than guessing.
      headers: {
        'content-type': 'application/json',
        'x-figsnap-token': await resolveToken(),
        'x-figsnap-cwd': process.cwd(),
      },
      body: JSON.stringify({ name, arguments: args ?? {} }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    })
    // A daemon answering something that is not JSON is a different fault from
    // one refusing the call, and "Unexpected token < in JSON" says neither.
    answer = await response.json().catch(() => null)
    if (answer === null) {
      return { error: `The figsnap-mcp daemon answered ${response.status} with something that is not JSON.` }
    }
  } catch (error) {
    // The daemon going away mid-run is the common case: the designer quit it,
    // or the machine slept. Say so rather than returning a protocol error, so
    // the agent can tell the user instead of retrying into the void.
    return { error: unreachable(error) }
  }

  if (answer.error === 'Bad or missing agent token') {
    return {
      error:
        'The figsnap-mcp daemon rejected the token. It writes one to ~/.figsnap-mcp/agent-token; ' +
        'read it with `cat ~/.figsnap-mcp/agent-token` and set FIGSNAP_MCP_TOKEN to that value, or run ' +
        '`figsnap-mcp-daemon` to create it.',
    }
  }
  // The third way this fails, and the one that used to arrive as a timeout: the
  // daemon is up and paired, but the plugin is closed, so there is no `figma.*`
  // on the other end.
  if (typeof answer.error === 'string' && answer.error.includes('panel is not connected')) {
    return {
      error:
        'The Figsnap MCP plugin is not open in Figma. The daemon is running, but the Figma Plugin API only exists ' +
        'while the plugin does. Ask the designer to open the file and run Plugins > Development > Figsnap MCP.',
    }
  }

  if (answer.error !== undefined) return { error: String(answer.error) }
  if (!Array.isArray(answer.content)) return { error: 'The figsnap-mcp daemon answered with no content.' }
  return { content: answer.content }
}
