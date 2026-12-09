// Reading sync for the 阅读 page.
// GET  -> { state, notes }   (the passage she is reading, plus Claude's notes)
// POST -> { state }          (save what she is reading; notes are left alone)
// Protected by READING_KEY, sent as the x-reading-key header.
// Storage: Upstash Redis over its REST API (no npm package needed).

const STATE_KEY = 'reading:state'
const NOTES_KEY = 'reading:notes'

function redisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN
  return url && token ? { url, token } : null
}

async function redis(command: (string | number)[]): Promise<unknown> {
  const config = redisConfig()
  if (!config) throw new Error('storage-missing')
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

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-reading-key',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors },
  })
}

function authorised(request: Request) {
  const expected = process.env.READING_KEY
  if (!expected) return false
  return request.headers.get('x-reading-key') === expected
}

function failure(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  if (message === 'storage-missing') return json({ error: '还没有接上存储（Upstash Redis）' }, 503)
  return json({ error: message }, 500)
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: cors })
}

export async function GET(request: Request) {
  if (!authorised(request)) return json({ error: '密码不对' }, 401)
  try {
    const [state, notes] = await Promise.all([readJson(STATE_KEY, null), readJson(NOTES_KEY, [])])
    return json({ state, notes })
  } catch (error) {
    return failure(error)
  }
}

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

function clean(input: unknown): ReadingState | null {
  if (!input || typeof input !== 'object') return null
  const value = input as Record<string, unknown>
  const paragraphs = Array.isArray(value.paragraphs)
    ? value.paragraphs.filter((item): item is string => typeof item === 'string').slice(0, 80)
    : []
  const highlights = Array.isArray(value.highlights)
    ? value.highlights
        .filter((item): item is Highlight => {
          const h = item as Highlight
          return !!h && typeof h.text === 'string' && typeof h.paragraph === 'number'
        })
        .slice(0, 200)
    : []
  return {
    id: typeof value.id === 'string' ? value.id.slice(0, 64) : '',
    title: typeof value.title === 'string' ? value.title.slice(0, 200) : '',
    paragraphs,
    current: typeof value.current === 'number' ? value.current : 0,
    highlights,
    message: typeof value.message === 'string' ? value.message.slice(0, 2000) : '',
    updatedAt: new Date().toISOString(),
  }
}

export async function POST(request: Request) {
  if (!authorised(request)) return json({ error: '密码不对' }, 401)
  let body: { state?: unknown }
  try {
    body = (await request.json()) as { state?: unknown }
  } catch {
    return json({ error: 'bad json' }, 400)
  }
  const state = clean(body.state)
  if (!state) return json({ error: 'missing state' }, 400)
  try {
    const previous = await readJson<ReadingState | null>(STATE_KEY, null)
    // A new passage starts with a clean set of notes.
    if (previous && previous.id !== state.id) await redis(['DEL', NOTES_KEY])
    await redis(['SET', STATE_KEY, JSON.stringify(state)])
    return json({ ok: true, updatedAt: state.updatedAt })
  } catch (error) {
    return failure(error)
  }
}
