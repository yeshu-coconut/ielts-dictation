import { describe, expect, it } from 'vitest'
import { markSegments, splitParagraphs } from '../src/lib/reading.ts'

describe('reading helpers', () => {
  it('splits on blank lines and joins wrapped lines', () => {
    expect(splitParagraphs('A first\nline.\n\nB second.\n\n\nC')).toEqual(['A first line.', 'B second.', 'C'])
  })

  it('falls back to single line breaks', () => {
    expect(splitParagraphs('One.\nTwo.\r\nThree.')).toEqual(['One.', 'Two.', 'Three.'])
  })

  it('marks terms case-insensitively without overlaps', () => {
    const parts = markSegments('Bees help pollination. Pollination matters.', ['pollination', 'help pollination'])
    expect(parts.filter((p) => p.marked).map((p) => p.text)).toEqual(['help pollination', 'Pollination'])
    expect(parts.map((p) => p.text).join('')).toBe('Bees help pollination. Pollination matters.')
  })
})
