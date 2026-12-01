import { useEffect, useState } from 'react'
import { cachedTitles, loadTitles, type Titles } from '../insights/titles'

/**
 * chess.com's titled players: the saved lists at once, read again in the
 * background when they are a week old. `titles` is null until something is
 * known; `failed` when there is nothing saved and chess.com couldn't be read.
 */
export function useTitles(): { titles: Titles | null; failed: boolean } {
  const [state, setState] = useState<{ titles: Titles | null; failed: boolean }>({ titles: null, failed: false })
  useEffect(() => {
    const abort = new AbortController()
    void (async () => {
      const saved = await cachedTitles()
      if (abort.signal.aborted) return
      if (saved) setState({ titles: saved.titles, failed: false })
      if (saved && !saved.stale) return
      const fresh = await loadTitles(abort.signal)
      if (abort.signal.aborted) return
      if (fresh) setState({ titles: fresh, failed: false })
      else if (!saved) setState({ titles: null, failed: true })
    })()
    return () => abort.abort()
  }, [])
  return state
}
