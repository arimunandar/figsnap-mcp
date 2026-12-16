#!/usr/bin/env node
// figsnap-mcp — the Figma file the designer has open, as MCP tools.
//
// Every tool here proxies to the daemon over loopback HTTP, which forwards it
// down the panel's WebSocket into `figma.*`. Resources ride the same route, for
// the handful of things a client would rather `@`-mention than call a tool for.
//
// Anything that speaks MCP can spawn this — Claude Code in a terminal, an
// editor, a script — which is the point: the designs are wherever the designer
// is working, not only inside Figma.
//
//   claude mcp add figsnap-mcp -- node <this repo>/agent/mcp-stdio.mjs
//
// Nothing needs configuring beyond that, because both defaults are knowable: the
// daemon listens on a fixed port and writes its token to a fixed file. Set
// FIGSNAP_MCP_URL or FIGSNAP_MCP_TOKEN to override either.
//
// stdio rather than HTTP because it is the variant every MCP client has to
// support, and this server has nothing to gain from being reachable remotely.

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { callTool } from './lib/client.mjs'
import { toolManifest } from './lib/tools.mjs'
import { VERSION } from './lib/version.mjs'

if (process.argv.includes('--version') || process.argv.includes('-v')) {
  console.log(VERSION)
  process.exit(0)
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(
    `figsnap-mcp ${VERSION} — the open Figma file, as MCP tools.\n\n` +
      'This is an MCP server: it speaks the protocol on stdin and stdout, so it is spawned by a\n' +
      'client rather than run by hand.\n\n' +
      '  claude mcp add figsnap-mcp -s user -- npx -y figsnap-mcp\n\n' +
      'It needs figsnap-mcp-daemon running on the machine with Figma open, and reads that\n' +
      "daemon's token from ~/.figsnap-mcp/agent-token. Set FIGSNAP_MCP_URL or FIGSNAP_MCP_TOKEN\n" +
      'to override either.',
  )
  process.exit(0)
}

const server = new Server(
  { name: 'figsnap-mcp', version: '0.1.0' },
  // Resources as well as tools: a client that can @-mention context should not
  // have to spend a tool call to get the obvious things. See RESOURCES below.
  { capabilities: { tools: {}, resources: {} } },
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolManifest() }))

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const answer = await callTool(request.params.name, request.params.arguments ?? {})
  return answer.error === undefined
    ? { content: answer.content }
    : { isError: true, content: [{ type: 'text', text: answer.error }] }
})

// ------------------------------------------------------------------ resources
//
// The same designs, addressable rather than called for. A client that can
// @-mention a resource should not have to spend a turn deciding to call a tool
// for the three things a question about a Figma file almost always needs: what
// is selected, what is on the page, and what the design system holds.
//
// Each one is a tool that already exists, so there is no second path into the
// daemon and nothing here can drift from what the tools answer.

const RESOURCES = [
  {
    uri: 'figma://selection',
    name: 'Selection',
    description: 'Every layer the designer has selected right now, extracted as HTML and figmaCss.',
    mimeType: 'application/json',
    read: () => ['figma_extract', { selection: true }],
  },
  {
    uri: 'figma://page',
    name: 'Current page',
    description: 'The layer tree of the page the designer is looking at, three levels deep.',
    mimeType: 'application/json',
    read: () => ['figma_get_tree', { depth: 3 }],
  },
  {
    uri: 'figma://library',
    name: 'Design system',
    description: 'The components, styles and variables this file has, with their ids.',
    mimeType: 'application/json',
    read: () => ['figma_list_library', {}],
  },
]

const NODE_TEMPLATE = {
  uriTemplate: 'figma://node/{nodeId}',
  name: 'One node',
  description: 'The extraction of a single layer, by Figma node id — figma://node/21:10314.',
  mimeType: 'application/json',
}

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: RESOURCES.map(({ uri, name, description, mimeType }) => ({ uri, name, description, mimeType })),
}))

server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
  resourceTemplates: [NODE_TEMPLATE],
}))

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const uri = String(request.params.uri ?? '')
  const fixed = RESOURCES.find((resource) => resource.uri === uri)
  const node = /^figma:\/\/node\/(.+)$/.exec(uri)
  if (fixed === undefined && node === null) throw new Error(`No Figsnap resource at ${uri}`)

  const [name, args] = fixed !== undefined ? fixed.read() : ['figma_extract', { nodeId: decodeURIComponent(node[1]) }]
  const answer = await callTool(name, args)
  // A resource read has no isError, so a failure has to be an error: a client
  // that pasted the text of a refusal into the prompt as though it were the
  // design would be worse than one that reported the read failed.
  if (answer.error !== undefined) throw new Error(answer.error)

  const text = answer.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
  return { contents: [{ uri, mimeType: fixed?.mimeType ?? NODE_TEMPLATE.mimeType, text }] }
})

await server.connect(new StdioServerTransport())
