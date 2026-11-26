import { useEffect, useRef } from 'react'

/** Keys in the order they're read, and what they do. */
export type Shortcut = [keys: string[], what: string]

/**
 * Every keyboard shortcut on one sheet, opened with "?". Controls don't print
 * their keys; each names its key in its tooltip and this sheet lists them all.
 */
export function ShortcutSheet({ groups, onClose }: { groups: [title: string, list: Shortcut[]][]; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== '?') return
      // Stop the page underneath from also reading Esc as "leave the line".
      e.stopImmediatePropagation()
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return (
    <div className="sheet-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="sheet shortcuts" role="dialog" aria-modal aria-label="Keyboard shortcuts">
        <header className="sheet-head">
          <h2>Keyboard shortcuts</h2>
          <button ref={closeRef} className="sheet-close" onClick={onClose} aria-label="Close" title="Close (Esc)">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
              <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        {groups.map(([title, list]) => (
          <section key={title} className="shortcut-group">
            {groups.length > 1 && <h3>{title}</h3>}
            <dl className="shortcut-list">
              {list.map(([keys, what]) => (
                <div key={what}>
                  <dt>
                    {keys.map((k) => (
                      <kbd key={k}>{k}</kbd>
                    ))}
                  </dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </aside>
    </div>
  )
}
