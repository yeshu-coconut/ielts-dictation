export type Highlight = { text: string; paragraph: number }

export type ReadingState = {
  id: string
  title: string
  paragraphs: string[]
  current: number
  highlights: Highlight[]
  message: string
  updatedAt: string
}

export type ReadingNote = { text: string; paragraph: number | null; at: string }

/** Split pasted text into paragraphs: blank lines first, single line breaks if there are none. */
export function splitParagraphs(text: string): string[] {
  const normalised = text.replace(/\r\n?/g, '\n').trim()
  if (!normalised) return []
  const byBlank = normalised.split(/\n\s*\n+/)
  const parts = byBlank.length > 1 ? byBlank : normalised.split(/\n+/)
  return parts.map((part) => part.replace(/\s*\n\s*/g, ' ').replace(/\s{2,}/g, ' ').trim()).filter(Boolean)
}

export type Segment = { text: string; marked: boolean }

/** Cut a paragraph into plain and marked pieces. Case-insensitive, longest terms first, no overlaps. */
export function markSegments(text: string, terms: string[]): Segment[] {
  const wanted = [...new Set(terms.map((term) => term.trim()).filter(Boolean))].sort((a, b) => b.length - a.length)
  if (!wanted.length) return [{ text, marked: false }]
  const lower = text.toLowerCase()
  const taken: [number, number][] = []
  for (const term of wanted) {
    const needle = term.toLowerCase()
    let from = 0
    while (from <= lower.length) {
      const at = lower.indexOf(needle, from)
      if (at === -1) break
      const end = at + needle.length
      if (!taken.some(([s, e]) => at < e && end > s)) taken.push([at, end])
      from = at + Math.max(1, needle.length)
    }
  }
  taken.sort((a, b) => a[0] - b[0])
  const segments: Segment[] = []
  let cursor = 0
  for (const [start, end] of taken) {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), marked: false })
    segments.push({ text: text.slice(start, end), marked: true })
    cursor = end
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), marked: false })
  return segments
}

export function newPassageId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}
