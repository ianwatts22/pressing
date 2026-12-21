import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, Check, Copy } from 'lucide-react'
import type { Entry, PickerProps } from './connectedTypes'
import { DirectorySearch, findLists, services, useDirectory } from './SyncPicker'

export function SharePicker({ directory }: Pick<PickerProps, 'directory' | 'close'>) {
  const { lists, status } = useDirectory(directory)
  const publicLists = useMemo(
    () =>
      lists &&
      findLists(
        {
          ...lists,
          apple: lists.apple.filter((item) => item.shareUrl?.startsWith('https://music.apple.com/')),
          spotify: lists.spotify.filter((item) => item.shareUrl?.startsWith('https://open.spotify.com/')),
        },
        true,
      ),
    [lists],
  )
  const [pending, setPending] = useState(false)
  const [copied, setCopied] = useState<string>()
  const [manual, setManual] = useState<{ service: string; url: string }>()
  useEffect(() => {
    if (!copied) return
    const timeout = window.setTimeout(() => setCopied(undefined), 2500)
    return () => window.clearTimeout(timeout)
  }, [copied])

  async function copy(side: keyof typeof services, item: Entry) {
    if (!item.shareUrl || pending) return
    setCopied(undefined)
    setManual(undefined)
    setPending(true)
    try {
      await navigator.clipboard.writeText(item.shareUrl)
      setCopied(item.shareUrl)
    } catch {
      setManual({ service: services[side], url: item.shareUrl })
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="syncPicker" aria-label="Share a playlist">
      <div className="pairHeading">
        <h1>Share a playlist</h1>
        <a href="/studio?tracklist=1">
          Share a DJ tracklist <ArrowUpRight size={16} />
        </a>
      </div>
      {status}
      {manual && (
        <p className="pairManual" role="status">
          <label>
            Copy this {manual.service} link manually.
            <input value={manual.url} readOnly autoFocus onFocus={(e) => e.target.select()} />
          </label>
          <button className="pairChange" onClick={() => setManual(undefined)}>
            Done
          </button>
        </p>
      )}
      {publicLists &&
        (publicLists.choices.length ? (
          <>
            <p className="pairLead">Copy a link to a public playlist on Apple Music or Spotify.</p>
            <DirectorySearch
              {...publicLists}
              pick={copy}
              disabled={pending}
              action={(item) => (
                <span className="pairCopy" aria-live="polite">
                  {copied === item.shareUrl ? (
                    <>
                      <Check /> Copied
                    </>
                  ) : (
                    <>
                      <Copy /> Copy link
                    </>
                  )}
                </span>
              )}
            />
          </>
        ) : (
          <p className="pairEmpty" role="status">
            No public playlist links found in your connected accounts.
          </p>
        ))}
    </section>
  )
}
