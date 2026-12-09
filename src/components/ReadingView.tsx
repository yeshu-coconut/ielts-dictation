import { useCallback, useEffect, useRef, useState } from 'react'
import { Highlighter, RefreshCw, X } from 'lucide-react'
import {
  markSegments,
  newPassageId,
  splitParagraphs,
  type ReadingNote,
  type ReadingState,
} from '../lib/reading.ts'
import { Button } from './ui/button.tsx'
import { cn } from '../lib/utils.ts'

// On Vercel the API sits next to the page; from GitHub Pages it is called across sites.
const API_BASE =
  import.meta.env.VITE_READING_API ??
  (typeof location !== 'undefined' && location.hostname.endsWith('github.io') ? 'https://ielts-dictation.vercel.app' : '')

const KEY_STORAGE = 'reading-key'
const STATE_STORAGE = 'reading-state'

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage can be unavailable (private mode); the page still works for this visit.
  }
}

type Sync = 'off' | 'saving' | 'saved' | 'error'

export function ReadingView() {
  const [key, setKey] = useState<string>(() => load(KEY_STORAGE, ''))
  const [keyDraft, setKeyDraft] = useState('')
  const [reading, setReading] = useState<ReadingState | null>(() => load<ReadingState | null>(STATE_STORAGE, null))
  const [notes, setNotes] = useState<ReadingNote[]>([])
  const [sync, setSync] = useState<Sync>('off')
  const [syncError, setSyncError] = useState('')
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [dirty, setDirty] = useState(0)
  const selection = useRef<{ text: string; paragraph: number } | null>(null)
  const [hasSelection, setHasSelection] = useState(false)

  const request = useCallback(
    async (method: 'GET' | 'POST', body?: unknown) => {
      const response = await fetch(`${API_BASE}/api/reading`, {
        method,
        headers: { 'Content-Type': 'application/json', 'x-reading-key': key },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error((data as { error?: string }).error || `出错了（${response.status}）`)
      return data as { state?: ReadingState | null; notes?: ReadingNote[] }
    },
    [key],
  )

  // Keep a local copy so the page works offline and survives reloads.
  useEffect(() => {
    save(STATE_STORAGE, reading)
  }, [reading])

  // Push her changes to the server, a moment after she stops.
  useEffect(() => {
    if (!dirty || !key || !reading) return
    setSync('saving')
    const timer = window.setTimeout(() => {
      request('POST', { state: reading })
        .then(() => {
          setSync('saved')
          setSyncError('')
        })
        .catch((error: Error) => {
          setSync('error')
          setSyncError(error.message)
        })
    }, 700)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty])

  // Pull Claude's notes (and, on first load, a passage started on another device).
  const pull = useCallback(
    async (adopt: boolean) => {
      if (!key) return
      try {
        const data = await request('GET')
        setNotes(Array.isArray(data.notes) ? data.notes : [])
        const remote = data.state
        if (adopt && remote && remote.paragraphs?.length) {
          setReading((local) => {
            if (!local || local.id !== remote.id) return remote
            return local
          })
        }
        setSync((current) => (current === 'saving' ? current : 'saved'))
        setSyncError('')
      } catch (error) {
        setSync('error')
        setSyncError((error as Error).message)
      }
    },
    [key, request],
  )

  useEffect(() => {
    void pull(true)
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void pull(false)
    }, 15000)
    return () => window.clearInterval(timer)
  }, [pull])

  // Remember the last text she selected inside a paragraph (tapping a button can clear the selection on phones).
  useEffect(() => {
    function onSelection() {
      const current = window.getSelection()
      const picked = current?.toString().replace(/\s+/g, ' ').trim() ?? ''
      const node = current?.anchorNode
      const element = node ? (node.nodeType === 1 ? (node as Element) : node.parentElement) : null
      const holder = element?.closest('[data-paragraph]')
      if (picked && holder && picked.length <= 80) {
        selection.current = { text: picked, paragraph: Number(holder.getAttribute('data-paragraph')) }
        setHasSelection(true)
      }
    }
    document.addEventListener('selectionchange', onSelection)
    return () => document.removeEventListener('selectionchange', onSelection)
  }, [])

  function update(change: (state: ReadingState) => ReadingState) {
    setReading((state) => (state ? change(state) : state))
    setDirty((n) => n + 1)
  }

  function startPassage() {
    const paragraphs = splitParagraphs(text)
    if (!paragraphs.length) return
    setReading({
      id: newPassageId(),
      title: title.trim(),
      paragraphs,
      current: 0,
      highlights: [],
      message: '',
      updatedAt: new Date().toISOString(),
    })
    setNotes([])
    setDirty((n) => n + 1)
    setTitle('')
    setText('')
  }

  function markSelection() {
    const picked = selection.current
    if (!picked) return
    update((state) =>
      state.highlights.some((h) => h.paragraph === picked.paragraph && h.text.toLowerCase() === picked.text.toLowerCase())
        ? state
        : { ...state, highlights: [...state.highlights, picked], current: picked.paragraph },
    )
    selection.current = null
    setHasSelection(false)
    window.getSelection()?.removeAllRanges()
  }

  function saveKey() {
    const value = keyDraft.trim()
    if (!value) return
    setKey(value)
    save(KEY_STORAGE, value)
    setKeyDraft('')
    setDirty((n) => n + 1)
  }

  const syncLabel = !key
    ? '未连接 Claude（只存在这台设备上）'
    : sync === 'saving'
      ? '同步中…'
      : sync === 'error'
        ? `同步失败：${syncError}`
        : sync === 'saved'
          ? 'Claude 能看到这一页'
          : '连接中…'

  const wholeNotes = notes.filter((note) => note.paragraph === null)

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>一起读</h1>
          <p>贴一篇雅思文章进来。点一段，告诉 Claude 你读到哪；选中不认识的词，点「标记」。Claude 留的笔记会出现在段落下面。</p>
        </div>
        {reading ? (
          <Button
            onClick={() => {
              setReading(null)
              setNotes([])
            }}
          >
            换一篇
          </Button>
        ) : null}
      </div>

      <div className={cn('reading-sync', sync === 'error' && 'is-error')}>
        <span>{syncLabel}</span>
        {key ? (
          <button type="button" className="icon-btn" aria-label="刷新 Claude 的笔记" onClick={() => void pull(false)}>
            <RefreshCw size={16} />
          </button>
        ) : null}
      </div>

      {!key ? (
        <div className="panel panel-pad reading-key">
          <h2>连接 Claude</h2>
          <p className="note">输入同步密码后，Claude 就能看到你在读什么。密码只存在这台设备上。</p>
          <div className="filters">
            <input
              className="field"
              type="password"
              value={keyDraft}
              onChange={(event) => setKeyDraft(event.target.value)}
              placeholder="同步密码"
              aria-label="同步密码"
              autoComplete="off"
            />
            <Button variant="solid" onClick={saveKey} disabled={!keyDraft.trim()}>
              连接
            </Button>
          </div>
        </div>
      ) : null}

      {!reading ? (
        <div className="panel panel-pad reading-new">
          <input
            className="field"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="标题（可选），比如 剑18 Test 1 Passage 2"
            aria-label="标题"
          />
          <textarea
            className="field reading-input"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="把文章粘贴在这里。段落之间空一行。"
            aria-label="文章"
            rows={10}
            autoCorrect="off"
            spellCheck={false}
          />
          <Button variant="solid" onClick={startPassage} disabled={!splitParagraphs(text).length}>
            开始阅读
          </Button>
        </div>
      ) : (
        <>
          {reading.title ? <h2 className="reading-title">{reading.title}</h2> : null}

          {wholeNotes.length ? (
            <ul className="reading-notes">
              {wholeNotes.map((note) => (
                <li key={note.at}>{note.text}</li>
              ))}
            </ul>
          ) : null}

          <article className="panel reading-passage">
            {reading.paragraphs.map((paragraph, index) => {
              const terms = reading.highlights.filter((h) => h.paragraph === index).map((h) => h.text)
              const paragraphNotes = notes.filter((note) => note.paragraph === index)
              return (
                <section key={index} className={cn('reading-para', index === reading.current && 'is-current')}>
                  <p
                    data-paragraph={index}
                    onClick={() => {
                      if (window.getSelection()?.toString().trim()) return
                      if (index !== reading.current) update((state) => ({ ...state, current: index }))
                    }}
                  >
                    <span className="reading-num">{index + 1}</span>
                    {markSegments(paragraph, terms).map((segment, i) =>
                      segment.marked ? <mark key={i}>{segment.text}</mark> : <span key={i}>{segment.text}</span>,
                    )}
                  </p>
                  {paragraphNotes.length ? (
                    <ul className="reading-notes">
                      {paragraphNotes.map((note) => (
                        <li key={note.at}>{note.text}</li>
                      ))}
                    </ul>
                  ) : null}
                </section>
              )
            })}
          </article>

          {reading.highlights.length ? (
            <div className="reading-chips">
              {reading.highlights.map((h, i) => (
                <span key={`${h.paragraph}-${h.text}`} className="chip">
                  {h.text}
                  <button
                    type="button"
                    aria-label={`取消标记 ${h.text}`}
                    onClick={() =>
                      update((state) => ({ ...state, highlights: state.highlights.filter((_, j) => j !== i) }))
                    }
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          <label className="reading-message">
            <span className="note">想问 Claude 的话（会一起同步过去）</span>
            <textarea
              className="field"
              rows={2}
              value={reading.message}
              onChange={(event) => {
                const value = event.target.value
                update((state) => ({ ...state, message: value }))
              }}
              placeholder="比如：第 3 段第二句怎么理解？"
            />
          </label>

          <div className="reading-mark">
            <Button
              variant="solid"
              disabled={!hasSelection}
              onPointerDown={(event) => event.preventDefault()}
              onClick={markSelection}
            >
              <Highlighter size={16} />
              标记选中的词
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
