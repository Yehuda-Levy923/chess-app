import { ChessComError, type ChessComGame } from '../chesscom/api'

// Where the games on screen come from: the copy cached on this computer at
// once, then chess.com's answer. chess.com can fail faster than the cached
// months are read, so a failure waits for them before it is reported.

/** Coming back to the window asks chess.com for new games no more often than this. */
const RECHECK_MS = 60_000

type Source = {
  cached: () => Promise<ChessComGame[] | null>
  fresh: (onProgress: (monthsDone: number, months: number) => void) => Promise<ChessComGame[]>
}

type Show = {
  games: (games: ChessComGame[]) => void
  progress: (monthsDone: number, months: number) => void
  /** Why chess.com's last answer didn't come, or null once one has. Games already shown stay. */
  error: (message: string | null) => void
}

export type HistoryFeed = {
  /** Asks chess.com now. Settles once it has answered or failed. */
  ask: () => Promise<void>
  /** Asks again unless it did a moment ago. */
  recheck: () => void
  stop: () => void
}

export function historyFeed(source: Source, show: Show): HistoryFeed {
  let stopped = false
  let shown = false
  let refreshed = false
  let asking: Promise<void> | null = null
  let askedAt = 0

  const cached = source
    .cached()
    .then((g) => {
      if (stopped || refreshed || !g?.length) return
      shown = true
      show.games(g)
    })
    .catch((e) => console.error(e))

  const load = async () => {
    askedAt = Date.now()
    // With nothing on screen, trying again goes back to the progress of the first load.
    if (!shown) show.error(null)
    try {
      const games = await source.fresh((done, months) => !shown && !stopped && show.progress(done, months))
      if (stopped) return
      shown = refreshed = true
      show.error(null)
      show.games(games)
    } catch (e) {
      await cached
      if (!stopped) show.error(e instanceof ChessComError ? e.message : String(e))
    }
  }
  const ask = () => (asking ??= load().finally(() => (asking = null)))

  void ask()
  return {
    ask,
    recheck: () => {
      if (Date.now() - askedAt >= RECHECK_MS) void ask()
    },
    stop: () => {
      stopped = true
    },
  }
}
