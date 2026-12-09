// A small MCP server (Streamable HTTP, JSON responses, no SSE) so Claude can
// read along on the 阅读 page.
// Connector URL: https://<site>/api/mcp?key=<READING_KEY>
// Tools:
//   get_reading       – the passage she is reading, where she is, the words she marked, her message
//   add_reading_note  – leave a note that shows up on her page (optionally under one paragraph)

const STATE_KEY = 'reading:state'
const NOTES_KEY = 'reading:notes'
const SERVER_INFO = { name: 'ielts-reading', version: '1.0.0' }
const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']

type Highlight = { text: string; paragraph: number }
type ReadingState = {
  id: string
  title: string
  paragraphs: string[]
  current: number
  highlights: Highlight[]
  message: string
  updatedAt: string
}
type Note = { text: string; paragraph: number | null; at: string }

function redisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN
  return url && token ? { url, token } : null
}

async function redis(command: (string | number)[]): Promise<unknown> {
  const config = redisConfig()
  if (!config) throw new Error('Storage is not connected yet (Upstash Redis).')
  const response = await fetch(config.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  })
  const data = (await response.json()) as { result?: unknown; error?: string }
  if (!response.ok || data.error) throw new Error(data.error || `redis ${response.status}`)
  return data.result
}

async function readJson<T>(key: string, fallback: T): Promise<T> {
  const raw = await redis(['GET', key])
  if (typeof raw !== 'string') return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

const tools = [
  {
    name: 'get_reading',
    title: 'See what she is reading',
    description:
      'Get the IELTS passage Yeshu is reading on her 阅读 page right now: the title, every paragraph (numbered from 1, the one she is on marked with ▶), the words or phrases she marked as unknown, any message she left for Claude, and the notes Claude already left. Call this whenever she says she is reading, asks about "this paragraph", or asks what a marked word means.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'add_reading_note',
    title: 'Leave a note on her page',
    description:
      'Leave a short note that appears on her 阅读 page, under a paragraph if one is given. Use it for word explanations, a paragraph summary, or a hint for a question. Write it so it is readable on a phone: short, Chinese explanation with the English kept as is.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The note. Plain text, a few sentences at most.' },
        paragraph: {
          type: 'integer',
          minimum: 1,
          description: 'Paragraph number (from 1) to show the note under. Leave out for a note about the whole passage.',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
]

function describe(state: ReadingState | null, notes: Note[]) {
  if (!state || state.paragraphs.length === 0) {
    return 'She has not opened a passage on the 阅读 page yet. Ask her to paste one there, or read along with what she sends in chat.'
  }
  const lines: string[] = []
  lines.push(`Title: ${state.title || '(no title)'}`)
  lines.push(`Last updated: ${state.updatedAt}`)
  lines.push(`She is on paragraph ${state.current + 1} of ${state.paragraphs.length}.`)
  lines.push('')
  state.paragraphs.forEach((text, index) => {
    lines.push(`${index === state.current ? '▶ ' : ''}[${index + 1}] ${text}`)
  })
  lines.push('')
  if (state.highlights.length) {
    lines.push('Words/phrases she marked:')
    for (const h of state.highlights) lines.push(`- "${h.text}" (paragraph ${h.paragraph + 1})`)
  } else {
    lines.push('She has not marked any words yet.')
  }
  if (state.message.trim()) {
    lines.push('')
    lines.push(`Her message to Claude: ${state.message.trim()}`)
  }
  if (notes.length) {
    lines.push('')
    lines.push('Notes Claude already left:')
    for (const n of notes) lines.push(`- ${n.paragraph === null ? '(whole passage)' : `(paragraph ${n.paragraph + 1})`} ${n.text}`)
  }
  return lines.join('\n')
}

async function callTool(name: string, args: Record<string, unknown>) {
  if (name === 'get_reading') {
    const [state, notes] = await Promise.all([
      readJson<ReadingState | null>(STATE_KEY, null),
      readJson<Note[]>(NOTES_KEY, []),
    ])
    return { content: [{ type: 'text', text: describe(state, notes) }] }
  }
  if (name === 'add_reading_note') {
    const text = typeof args.text === 'string' ? args.text.trim().slice(0, 2000) : ''
    if (!text) return { content: [{ type: 'text', text: 'The note is empty.' }], isError: true }
    const state = await readJson<ReadingState | null>(STATE_KEY, null)
    let paragraph: number | null = null
    if (typeof args.paragraph === 'number' && Number.isInteger(args.paragraph)) {
      const count = state?.paragraphs.length ?? 0
      if (args.paragraph < 1 || args.paragraph > count) {
        return { content: [{ type: 'text', text: `There is no paragraph ${args.paragraph}; the passage has ${count}.` }], isError: true }
      }
      paragraph = args.paragraph - 1
    }
    const notes = await readJson<Note[]>(NOTES_KEY, [])
    notes.push({ text, paragraph, at: new Date().toISOString() })
    await redis(['SET', NOTES_KEY, JSON.stringify(notes.slice(-100))])
    return { content: [{ type: 'text', text: 'Note saved. It shows on her page within a few seconds.' }] }
  }
  return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true }
}

type RpcRequest = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }

async function handle(message: RpcRequest) {
  const id = message.id ?? null
  const isNotification = message.id === undefined
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result })
  const fail = (code: number, text: string) => ({ jsonrpc: '2.0', id, error: { code, message: text } })

  switch (message.method) {
    case 'initialize': {
      const requested = typeof message.params?.protocolVersion === 'string' ? message.params.protocolVersion : ''
      return ok({
        protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          'Read along with Yeshu on her IELTS 阅读 page. Use get_reading to see the passage and the words she marked; use add_reading_note to leave explanations on her page.',
      })
    }
    case 'ping':
      return ok({})
    case 'tools/list':
      return ok({ tools })
    case 'tools/call': {
      const name = typeof message.params?.name === 'string' ? message.params.name : ''
      const args = (message.params?.arguments ?? {}) as Record<string, unknown>
      try {
        return ok(await callTool(name, args))
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error)
        return ok({ content: [{ type: 'text', text }], isError: true })
      }
    }
    default:
      if (isNotification) return null
      return fail(-32601, `Method not found: ${message.method}`)
  }
}

function authorised(request: Request) {
  const expected = process.env.READING_KEY
  if (!expected) return false
  const url = new URL(request.url)
  if (url.searchParams.get('key') === expected) return true
  return request.headers.get('authorization') === `Bearer ${expected}`
}

const jsonHeaders = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }

export async function POST(request: Request) {
  if (!authorised(request)) {
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized' } }), {
      status: 401,
      headers: jsonHeaders,
    })
  }
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }), {
      status: 400,
      headers: jsonHeaders,
    })
  }
  const batch = Array.isArray(body)
  const messages = (batch ? body : [body]) as RpcRequest[]
  const replies = (await Promise.all(messages.map(handle))).filter((reply) => reply !== null)
  if (replies.length === 0) return new Response(null, { status: 202 })
  return new Response(JSON.stringify(batch ? replies : replies[0]), { status: 200, headers: jsonHeaders })
}

export function GET() {
  // No server-initiated stream; clients fall back to plain POST.
  return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST' } })
}

export function DELETE() {
  return new Response(null, { status: 405, headers: { Allow: 'POST' } })
}
