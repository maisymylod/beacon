import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Audience } from '@beacon/shared'

import { consumeSse, type Signal } from '../lib/api.js'
import { Button } from './states.js'

/**
 * "Translate this for me."
 *
 * The source signal stays on screen beside the explanation on purpose. A
 * plain-language summary the reader cannot check against anything is exactly the
 * liability this product exists to avoid, so the evidence sits next to the claim.
 */

const AUDIENCES: { value: Audience; label: string; question: string }[] = [
  { value: 'ceo', label: 'CEO', question: 'What does this cost us?' },
  { value: 'sales', label: 'Sales', question: 'What can I safely promise?' },
  { value: 'support', label: 'Support', question: 'What do I tell the customer?' },
]

export function TranslateDrawer({
  signal,
  onClose,
}: {
  signal: Signal
  onClose: () => void
}): ReactNode {
  const [audience, setAudience] = useState<Audience>('ceo')
  const [text, setText] = useState('')
  const [status, setStatus] = useState<'idle' | 'streaming' | 'done' | 'error'>('idle')
  const [error, setError] = useState<string | null>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    closeRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function translate(): Promise<void> {
    setText('')
    setError(null)
    setStatus('streaming')

    await consumeSse(
      '/translate',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ signalId: signal.id, audience }),
      },
      {
        onToken: (chunk) => setText((current) => current + chunk),
        onDone: () => setStatus('done'),
        onError: (message) => {
          setError(message)
          setStatus('error')
        },
      },
    )
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50"
      role="dialog"
      aria-modal="true"
      aria-label="Translate this item"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="bg-ink-900 border-ink-800 flex h-full w-full max-w-xl flex-col overflow-y-auto border-l">
        <header className="border-ink-800 flex items-start justify-between gap-4 border-b p-5">
          <div>
            <h2 className="font-display text-xl">Translate</h2>
            <p className="text-ink-500 mt-1 text-xs">Escape closes this</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="text-ink-300 hover:text-ink-100 rounded-md px-2 py-1 text-sm"
          >
            Close
          </button>
        </header>

        <section className="border-ink-800 border-b p-5">
          <h3 className="text-ink-500 text-xs uppercase tracking-wide">The original</h3>
          <p className="text-ink-100 mt-2 text-sm">{signal.title}</p>
          {signal.body !== null ? (
            <p className="text-ink-300 mt-2 text-sm leading-relaxed">{signal.body}</p>
          ) : (
            <p className="text-ink-500 mt-2 text-sm italic">No further detail was recorded.</p>
          )}
        </section>

        <section className="p-5">
          <h3 className="text-ink-500 text-xs uppercase tracking-wide">Explain it for</h3>
          <div className="mt-3 flex flex-wrap gap-2">
            {AUDIENCES.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setAudience(option.value)}
                className={
                  audience === option.value
                    ? 'bg-signal-600 text-ink-950 rounded-md px-3 py-2 text-left text-sm'
                    : 'bg-ink-850 text-ink-300 hover:bg-ink-800 rounded-md px-3 py-2 text-left text-sm'
                }
              >
                <span className="block font-medium">{option.label}</span>
                <span className="mt-0.5 block text-xs opacity-80">{option.question}</span>
              </button>
            ))}
          </div>

          <div className="mt-4">
            <Button
              variant="primary"
              onClick={() => void translate()}
              disabled={status === 'streaming'}
            >
              {status === 'streaming' ? 'Writing...' : 'Explain this'}
            </Button>
          </div>

          <div className="mt-5" aria-live="polite">
            {status === 'idle' ? (
              <p className="text-ink-500 text-sm">
                Pick who is asking, then press explain. Each audience gets a different answer, not
                the same answer in a different tone.
              </p>
            ) : null}

            {status === 'error' ? (
              <div className="border-danger-500/40 rounded-md border p-4" role="alert">
                <p className="text-danger-500 text-sm">{error}</p>
                <div className="mt-3">
                  <Button onClick={() => void translate()}>Try again</Button>
                </div>
              </div>
            ) : null}

            {text !== '' ? (
              <div className="text-ink-100 space-y-3 text-sm leading-relaxed whitespace-pre-wrap">
                {text}
                {status === 'streaming' ? (
                  <span className="bg-signal-500 ml-0.5 inline-block h-4 w-2 animate-pulse align-middle" />
                ) : null}
              </div>
            ) : null}

            {status === 'streaming' && text === '' ? (
              <p className="text-ink-500 text-sm">Thinking...</p>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  )
}
