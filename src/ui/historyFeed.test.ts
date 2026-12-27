import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChessComError, type ChessComGame } from '../chesscom/api'
import { historyFeed } from './historyFeed'

const OFFLINE = "Couldn't reach chess.com. Check your connection."
const games = (...ids: string[]) => ids.map((uuid) => ({ uuid }) as ChessComGame)
function later<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((a, b) => ([resolve, reject] = [a, b]))
  return { promise, resolve, reject }
}
const settle = () => new Promise((r) => setTimeout(r, 0))

/** What the screens would be showing, with chess.com and the cache answering when told to. */
function screen() {
  const shown = { games: null as string[] | null, error: null as string | null, progress: null as number | null }
  const cache = later<ChessComGame[] | null>()
  const asks: (ReturnType<typeof later<ChessComGame[]>> & { progress: (done: number, months: number) => void })[] = []
  const feed = historyFeed(
    {
      cached: () => cache.promise,
      fresh: (progress) => {
        const ask = { ...later<ChessComGame[]>(), progress }
        asks.push(ask)
        return ask.promise
      },
    },
    {
      games: (g) => (shown.games = g.map((x) => x.uuid)),
      error: (e) => (shown.error = e),
      progress: (done) => (shown.progress = done),
    },
  )
  return { shown, cache, asks, feed }
}

afterEach(() => vi.useRealTimers())

describe('historyFeed', () => {
  it('shows the cached games when chess.com fails before they are read', async () => {
    const { shown, cache, asks } = screen()
    asks[0].reject(new ChessComError(OFFLINE))
    await settle()
    expect(shown).toEqual({ games: null, error: null, progress: null })
    cache.resolve(games('a', 'b'))
    await settle()
    expect(shown).toMatchObject({ games: ['a', 'b'], error: OFFLINE })
  })

  it('says why there is nothing to show when nothing is cached either', async () => {
    const { shown, cache, asks } = screen()
    cache.resolve(null)
    asks[0].reject(new ChessComError(OFFLINE))
    await settle()
    expect(shown).toMatchObject({ games: null, error: OFFLINE })
  })

  it('keeps the failure on screen beside the games until chess.com answers', async () => {
    const { shown, cache, asks, feed } = screen()
    cache.resolve(games('a'))
    asks[0].reject(new ChessComError(OFFLINE))
    await settle()
    const again = feed.ask()
    asks[1].progress(3, 20)
    expect(shown).toEqual({ games: ['a'], error: OFFLINE, progress: null })
    asks[1].resolve(games('b', 'a'))
    await again
    expect(shown).toMatchObject({ games: ['b', 'a'], error: null })
  })

  it('goes back to the progress of a first load when trying again with nothing cached', async () => {
    const { shown, cache, asks, feed } = screen()
    cache.resolve(null)
    asks[0].reject(new ChessComError(OFFLINE))
    await settle()
    void feed.ask()
    asks[1].progress(3, 20)
    expect(shown).toEqual({ games: null, error: null, progress: 3 })
  })

  it('never puts the cached copy over a newer answer', async () => {
    const { shown, cache, asks } = screen()
    asks[0].resolve(games('b', 'a'))
    await settle()
    cache.resolve(games('a'))
    await settle()
    expect(shown.games).toEqual(['b', 'a'])
  })

  it('asks once at a time, and rechecks no more than once a minute', async () => {
    vi.useFakeTimers()
    const { cache, asks, feed } = screen()
    cache.resolve(games('a'))
    void feed.ask()
    expect(asks).toHaveLength(1)
    asks[0].resolve(games('a'))
    await vi.advanceTimersByTimeAsync(59_000)
    feed.recheck()
    expect(asks).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    feed.recheck()
    expect(asks).toHaveLength(2)
  })

  it('says nothing more once stopped', async () => {
    const { shown, cache, asks, feed } = screen()
    feed.stop()
    cache.resolve(games('a'))
    asks[0].reject(new ChessComError(OFFLINE))
    await settle()
    expect(shown).toEqual({ games: null, error: null, progress: null })
  })
})
