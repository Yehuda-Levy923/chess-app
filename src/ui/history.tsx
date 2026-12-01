import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChessComError, type ChessComGame } from '../chesscom/api'
import { factsOf, withPreGameRatings, type GameFacts } from '../insights/facts'
import { loadCachedHistory, loadHistory, readFacts, saveFacts } from '../insights/history'
import { getBook } from '../openings'
import type { Book } from '../openings/book'
import { allSummaries } from '../review/cache'
import type { GameSummary } from '../review/summary'

// The player's whole history, loaded once for every screen: the games from
// chess.com (past months come from a local cache), each reduced to facts, and
// a summary of every reviewed game. Home, Games, Practice and Insights all
// read from here instead of loading it themselves.

export type History = {
  games: ChessComGame[] | null
  facts: GameFacts[] | null
  summaries: GameSummary[]
  /** False until the summaries have been read once, so "none reviewed" isn't said too early */
  summariesLoaded: boolean
  /** Months fetched so far, while loading */
  progress: [number, number] | null
  error: string | null
  byUuid: Map<string, ChessComGame>
  summaryById: Map<string, GameSummary>
  /** Re-reads the review summaries, e.g. after an import or a batch review */
  refreshSummaries: () => Promise<void>
}

const empty: History = {
  games: null,
  facts: null,
  summaries: [],
  summariesLoaded: false,
  progress: null,
  error: null,
  byUuid: new Map(),
  summaryById: new Map(),
  refreshSummaries: async () => {},
}

const HistoryContext = createContext<History>(empty)

/**
 * Saved facts are only trusted from the build that made them. A production
 * build's bundle URL carries a hash of its code, so any change to how facts are
 * worked out (or to the opening book) starts a fresh set. The dev server's URLs
 * don't change with the code, so there facts aren't saved at all.
 */
const FACTS_BUILD = import.meta.env.DEV ? null : import.meta.url

/** Coming back to the window asks chess.com for new games no more often than this. */
const RECHECK_MS = 60_000

/** Same games in the same order: a refresh that found nothing new. */
function sameGames(a: ChessComGame[], b: ChessComGame[]): boolean {
  return a.length === b.length && a.every((g, i) => g.uuid === b[i].uuid)
}

export const useHistory = () => useContext(HistoryContext)

export function HistoryProvider({ username, children }: { username: string; children: ReactNode }) {
  const [games, setGames] = useState<ChessComGame[] | null>(null)
  const [facts, setFacts] = useState<GameFacts[] | null>(null)
  const [summaries, setSummaries] = useState<GameSummary[]>([])
  const [summariesLoaded, setSummariesLoaded] = useState(false)
  const [progress, setProgress] = useState<[number, number] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refreshSummaries = useCallback(async () => {
    try {
      setSummaries(await allSummaries())
    } catch (e) {
      console.error(e)
    }
    setSummariesLoaded(true)
  }, [])

  useEffect(() => {
    setGames(null)
    setFacts(null)
    setError(null)
    setProgress(null)
    if (!username) return
    const abort = new AbortController()
    // Draw from the cached months at once, then swap in chess.com's answer if it
    // adds anything. With a cached copy on screen a failed refresh keeps it.
    let fromCache = false
    let refreshed = false
    let loading = false
    let askedAt = 0
    loadCachedHistory(username).then((g) => {
      if (abort.signal.aborted || refreshed || !g?.length) return
      fromCache = true
      setGames(g)
    })
    const load = () => {
      loading = true
      askedAt = Date.now()
      loadHistory(username, (d, t) => !fromCache && !refreshed && setProgress([d, t]), abort.signal)
        .then((g) => {
          if (abort.signal.aborted) return
          refreshed = true
          setError(null)
          setGames((old) => (old && sameGames(old, g) ? old : g))
        })
        .catch((e) => {
          if (abort.signal.aborted) return
          if (fromCache || refreshed) console.error(e)
          else setError(e instanceof ChessComError ? e.message : String(e))
        })
        .finally(() => {
          loading = false
        })
    }
    load()
    // Games played while the app was left open: coming back to its window asks chess.com again.
    const onReturn = () => {
      if (document.visibilityState !== 'visible' || loading || Date.now() - askedAt < RECHECK_MS) return
      load()
    }
    window.addEventListener('focus', onReturn)
    document.addEventListener('visibilitychange', onReturn)
    return () => {
      abort.abort()
      window.removeEventListener('focus', onReturn)
      document.removeEventListener('visibilitychange', onReturn)
    }
  }, [username])

  // Facts already worked out, by game id, for this player: a refresh that adds
  // a few games reduces only those.
  const known = useRef<{ username: string; facts: Map<string, GameFacts> } | null>(null)

  // Reducing ten thousand PGNs takes about a second, so facts are kept per
  // build (see readFacts); yield first so the loading state paints.
  useEffect(() => {
    if (!games) return
    let live = true
    const t = setTimeout(async () => {
      if (known.current?.username !== username) {
        const saved = FACTS_BUILD ? await readFacts(username, FACTS_BUILD).catch(() => new Map<string, GameFacts>()) : new Map<string, GameFacts>()
        if (!live) return
        known.current = { username, facts: saved }
      }
      const memo = known.current.facts
      let book: Book | null = null
      const added: GameFacts[] = []
      const all = games.map((g) => {
        let f = memo.get(g.uuid)
        if (!f) {
          f = factsOf(g, username, (book ??= getBook()))
          memo.set(g.uuid, f)
          added.push(f)
        }
        return f
      })
      setFacts(withPreGameRatings(all))
      void refreshSummaries()
      if (FACTS_BUILD && added.length) void saveFacts(username, FACTS_BUILD, all, added)
    }, 30)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [games, username, refreshSummaries])

  const value = useMemo<History>(
    () => ({
      games,
      facts,
      summaries,
      summariesLoaded,
      progress,
      error,
      byUuid: new Map((games ?? []).map((g) => [g.uuid, g])),
      summaryById: new Map(summaries.map((s) => [s.gameId, s])),
      refreshSummaries,
    }),
    [games, facts, summaries, summariesLoaded, progress, error, refreshSummaries],
  )

  return <HistoryContext.Provider value={value}>{children}</HistoryContext.Provider>
}
