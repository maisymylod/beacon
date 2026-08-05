import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import { Button, EmptyState, ErrorState, Skeleton } from '../components/states.js'
import { api, consumeSse, type Digest, type DigestSection } from '../lib/api.js'

/** Last Monday to this Monday, which is what "last week" means to a stakeholder. */
function lastWeek(): { start: string; end: string } {
  const end = new Date()
  const start = new Date(end.getTime() - 7 * 86_400_000)
  return { start: start.toISOString(), end: end.toISOString() }
}

export function DigestPage(): ReactNode {
  const queryClient = useQueryClient()
  const [selected, setSelected] = useState<string | null>(null)
  const [generating, setGenerating] = useState(false)
  const [genError, setGenError] = useState<string | null>(null)

  const digests = useQuery({ queryKey: ['digests'], queryFn: () => api.digests() })
  const current = digests.data?.items.find((d) => d.id === selected) ?? digests.data?.items[0]

  async function generate(): Promise<void> {
    setGenerating(true)
    setGenError(null)
    const { start, end } = lastWeek()

    await consumeSse(
      '/digests',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ periodStart: start, periodEnd: end, promptVersion: 'v3' }),
      },
      {
        onDone: () => {
          setGenerating(false)
          void queryClient.invalidateQueries({ queryKey: ['digests'] })
        },
        onError: (message) => {
          setGenerating(false)
          setGenError(message)
        },
      },
    )
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl">Digest</h1>
          <p className="text-ink-300 mt-1 text-sm">
            The week in plain English, for people who cannot read the board.
          </p>
        </div>
        <Button variant="primary" onClick={() => void generate()} disabled={generating}>
          {generating ? 'Writing the digest...' : 'Generate for last week'}
        </Button>
      </header>

      {genError !== null ? (
        <div className="panel border-danger-500/40 p-4" role="alert">
          <p className="text-danger-500 text-sm">{genError}</p>
          <p className="text-ink-500 mt-2 text-xs">
            Digest generation is the one part of Beacon that needs an Anthropic API key. Everything
            else runs without one.
          </p>
        </div>
      ) : null}

      {digests.isPending ? <Skeleton rows={3} /> : null}
      {digests.isError ? (
        <ErrorState error={digests.error} onRetry={() => void digests.refetch()} />
      ) : null}

      {digests.isSuccess && digests.data.items.length === 0 ? (
        <EmptyState
          title="No digests yet"
          description="Generate one for last week. It reads the ranked signals from that period and writes a summary a non-technical reader can act on."
          action={
            <Button variant="primary" onClick={() => void generate()} disabled={generating}>
              Generate for last week
            </Button>
          }
          hint="needs ANTHROPIC_API_KEY"
        />
      ) : null}

      {current !== undefined ? (
        <DigestView
          digest={current}
          all={digests.data?.items ?? []}
          onSelect={setSelected}
          onChanged={() => void queryClient.invalidateQueries({ queryKey: ['digests'] })}
        />
      ) : null}
    </div>
  )
}

function DigestView({
  digest,
  all,
  onSelect,
  onChanged,
}: {
  digest: Digest
  all: Digest[]
  onSelect: (id: string) => void
  onChanged: () => void
}): ReactNode {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={digest.id}
          onChange={(e) => onSelect(e.target.value)}
          className="bg-ink-900 border-ink-800 text-ink-100 rounded-md border px-3 py-1.5 text-sm"
          aria-label="Choose a digest"
        >
          {all.map((d) => (
            <option key={d.id} value={d.id}>
              {new Date(d.periodStart).toLocaleDateString()} to{' '}
              {new Date(d.periodEnd).toLocaleDateString()} ({d.promptVersion})
            </option>
          ))}
        </select>
        <span className="text-ink-500 text-xs">
          prompt {digest.promptVersion} · {digest.model} · {digest.status}
        </span>
      </div>

      {digest.sections.length === 0 ? (
        <EmptyState
          title="This digest has no sections"
          description="The model returned nothing usable for this period. That usually means the week had no signals in it at all."
        />
      ) : (
        <div className="space-y-3">
          {digest.sections.map((section) => (
            <SectionCard key={section.id} section={section} onChanged={onChanged} />
          ))}
        </div>
      )}
    </div>
  )
}

const SECTION_TITLES: Record<string, string> = {
  what_shipped: 'What shipped',
  what_broke: 'What broke',
  needs_decision: 'Needs a decision',
  at_risk: 'At risk',
}

function SectionCard({
  section,
  onChanged,
}: {
  section: DigestSection
  onChanged: () => void
}): ReactNode {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(section.body)
  const [regenerating, setRegenerating] = useState(false)

  const save = useMutation({
    mutationFn: () => api.editSection(section.digestId, section.key, draft),
    onSuccess: () => {
      setEditing(false)
      onChanged()
    },
  })

  async function regenerate(): Promise<void> {
    setRegenerating(true)
    setDraft('')
    await consumeSse(
      `/digests/${section.digestId}/sections/${section.key}/regenerate`,
      { method: 'POST' },
      {
        onDone: () => {
          setRegenerating(false)
          onChanged()
        },
        onError: () => setRegenerating(false),
      },
    )
  }

  return (
    <article className="panel p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-lg">{SECTION_TITLES[section.key] ?? section.heading}</h2>
          {section.editedByHuman ? (
            <p className="text-signal-400 mt-1 text-xs">
              Edited by hand. Regenerating replaces what you wrote.
            </p>
          ) : null}
        </div>
        <div className="flex gap-2">
          {editing ? (
            <>
              <Button onClick={() => save.mutate()} disabled={save.isPending}>
                {save.isPending ? 'Saving...' : 'Save'}
              </Button>
              <Button
                variant="quiet"
                onClick={() => {
                  setDraft(section.body)
                  setEditing(false)
                }}
              >
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button variant="quiet" onClick={() => setEditing(true)}>
                Edit
              </Button>
              <Button variant="quiet" onClick={() => void regenerate()} disabled={regenerating}>
                {regenerating ? 'Rewriting...' : 'Regenerate'}
              </Button>
            </>
          )}
        </div>
      </header>

      <div className="mt-4">
        {editing ? (
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={6}
            className="bg-ink-950 border-ink-800 text-ink-100 w-full rounded-md border p-3 text-sm leading-relaxed"
          />
        ) : section.body.trim() === '' ? (
          /* An empty section is the correct answer when nothing supports it.
             Saying so beats an empty box the reader reads as a bug. */
          <p className="text-ink-500 text-sm italic">
            Left empty on purpose. Nothing in this period supported this section.
          </p>
        ) : (
          <p className="text-ink-100 text-sm leading-relaxed whitespace-pre-wrap">{section.body}</p>
        )}
      </div>

      {section.signalIds.length > 0 ? (
        <footer className="text-ink-500 mt-4 text-xs">
          Grounded in {section.signalIds.length} signal
          {section.signalIds.length === 1 ? '' : 's'}
        </footer>
      ) : null}
    </article>
  )
}
