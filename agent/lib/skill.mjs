// The skill this package ships, and whether a project has it.
//
// Every other tool asks a question about a Figma file. This one asks about a
// directory, which is why it is answered here rather than in the plugin:
// `figma.*` has no part in it, and it has to work with the panel closed,
// because installing the skill is the sort of thing done before Figma is open.
//
// It hands the file back rather than writing it. The harness on the other end
// already asks its own user before it writes into their repository, and that is
// a better place for the question than an MCP server writing there quietly.

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Where the skill goes in a project, relative to its root. */
export const SKILL_PATH = '.claude/skills/figsnap/SKILL.md'

/** And where this package keeps the copy it ships. */
const PACKAGED = join(dirname(fileURLToPath(import.meta.url)), '../../skills/figsnap/SKILL.md')

const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12)

async function read(path) {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

/**
 * One scope's answer: missing, current, or modified by hand.
 *
 * `modified` carries more weight than it looks. A skill someone has edited is
 * theirs, and overwriting it because the packaged copy moved on would throw
 * their work away — so this reports which of the three it is and lets the
 * caller decide, rather than deciding for them.
 */
async function statusOf(path, packaged) {
  const found = await read(path)
  if (found === null) return { path, status: 'missing' }
  if (found === packaged) return { path, status: 'current', sha: digest(found) }
  return { path, status: 'modified', sha: digest(found), packagedSha: digest(packaged) }
}

const ACTIONS = ['check', 'install']

/**
 * Three places a directory can come from, in the order they win.
 *
 * `argument` is someone saying it outright. `caller` is the MCP bridge naming
 * its own directory, which is the project because the client spawned it there.
 * `daemon` is the last resort and usually wrong — it is wherever someone
 * happened to start the daemon — so the answer says which of the three it was
 * rather than leaving a status about the wrong directory looking authoritative.
 */
function whichDirectory(args, callerCwd) {
  if (args.projectDir !== undefined) return { projectDir: resolve(String(args.projectDir)), from: 'argument' }
  if (typeof callerCwd === 'string' && callerCwd !== '') return { projectDir: resolve(callerCwd), from: 'caller' }
  return { projectDir: resolve(process.cwd()), from: 'daemon' }
}

export async function skillTool(args = {}, { callerCwd } = {}) {
  const action = args.action === undefined ? 'check' : String(args.action)
  if (!ACTIONS.includes(action)) {
    throw new Error(`Unknown action: ${action}. Use one of: ${ACTIONS.join(', ')}.`)
  }

  const packaged = await read(PACKAGED)
  if (packaged === null) throw new Error(`This copy of figsnap-mcp ships no skill at ${PACKAGED}.`)

  const { projectDir, from } = whichDirectory(args, callerCwd)

  const answer = {
    path: SKILL_PATH,
    projectDir,
    projectDirFrom: from,
    project: await statusOf(join(projectDir, SKILL_PATH), packaged),
    // A skill installed here covers every project, so a caller that checks only
    // the project would install a second copy it did not need.
    user: await statusOf(join(homedir(), SKILL_PATH), packaged),
    bytes: Buffer.byteLength(packaged),
  }

  return action === 'check' ? answer : { ...answer, content: packaged }
}
