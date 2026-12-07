import { Chess } from 'chess.js'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Arrow } from 'react-chessboard'
import type { ChessComGame } from '../../chesscom/api'
import type { GameFacts } from '../../insights/facts'
import { movesFromPgn } from '../../review/buildReview'
import { loadReview } from '../../review/cache'
import { reviewGame } from '../../review/reviewGame'
import { getEngine } from '../../stockfish/shared'
import { formatScoreFor } from '../../review/format'
import { colorAt, labelAt, type GameSummary } from '../../review/summary'
import type { Label, Review } from '../../review/types'
import { GameBoard } from '../../ui/GameBoard'
import { clockSeries, clocksFromPgn, formatClock, LOW_CLOCK, parseTimeControl } from '../../ui/gameInfo'
import { myResult, opponentOf, RESULT_TEXT, SCORE_TEXT, shortDate, sideOf, verdictText } from '../../ui/gameText'
import { findings } from '../../ui/findings'
import { useHistory } from '../../ui/history'
import { notForBoard, useBoardKeys } from '../../ui/keys'
import { GLYPH, LABEL_TEXT } from '../../ui/labels'
import { San } from '../../ui/notation'
import { loadProgress, loadSolved, PRACTICE_LABELS, saveProgress, saveSolved, withResult } from '../../ui/practice'
import { judge, type Attempt } from '../../ui/RetryPanel'
import type { View } from '../../ui/Sidebar'
import { playCue, playMove } from '../../ui/sound'
import { loadVisit, saveVisit, visitNow, type Seen } from '../../ui/visit'
import { Seg } from './Segments'
import './clock.css'

// A try at Home as a digital tournament clock: the page is the clock's case,
// everything measured is on its LCD, and the latest game is on the board. It
// opens by replaying that game to the move that cost the most and asks for a
// better one there.

type Props = {
  username: string
  onOpen: (game: ChessComGame, ply?: number) => void
  onView: (v: View) => void
  onSettings: () => void
  /** Engine depth for a game the page reviews itself */
  depth: number
}

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
const PAGES: [View, string][] = [
  ['home', 'Home'],
  ['games', 'Games'],
  ['practice', 'Practice'],
  ['insights', 'Insights'],
  ['play', 'Play'],
  ['analysis', 'Analysis'],
]
const DAY = 86400
// The move you played is drawn dark and the engine's light, so they differ in lightness and not only in hue.
const PLAYED_ARROW = '#15110f'
const BEST_ARROW = '#f6efe2'
/** The opening replay shows at most this many plies, so it never runs long. */
const REPLAY_PLIES = 16
const STEP_MS = 110
const ROW_PX = 31
const pct = (x: number) => `${Math.round(x * 100)}%`
const sentence = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}.`
const signed = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x)}`

/** The replay runs by itself once, on the first game put on the table after the page loads. */
let opened = false

/** Indexes of your moves in a reviewed game that are still to be found, costliest first. */
function openPositions(s: GameSummary, mine: 'w' | 'b', solved: Set<string>): number[] {
  const out: number[] = []
  for (let i = 0; i < s.labels.length; i++) {
    if (colorAt(s, i) === mine && PRACTICE_LABELS.includes(labelAt(s, i)) && !solved.has(`${s.gameId}:${i}`)) out.push(i)
  }
  return out.sort((a, b) => s.loss[b] - s.loss[a])
}

export function ClockHome({ username, onOpen, onView, onSettings, depth }: Props) {
  const { games, facts, summaryById, summariesLoaded, byUuid, refreshSummaries } = useHistory()
  const me = username.toLowerCase()
  const [tableId, setTableId] = useState<string | null>(() => {
    try {
      return localStorage.getItem('tryClockGame')
    } catch {
      return null
    }
  })
  const [solved, setSolved] = useState(loadSolved)
  // The run of answers shown in the rail; read again whenever one is given.
  const [progress, setProgress] = useState(loadProgress)
  const [rows, setRows] = useState(6)

  const rating = useMemo(() => (facts ? ratingNow(facts) : null), [facts])
  // What is costing the most over the last year, so an old habit since dropped doesn't lead.
  const top = useMemo(() => {
    if (!facts?.length) return null
    const since = facts[0].endTime - 365 * DAY
    return findings(facts.filter((f) => f.endTime >= since), {}, facts).weaknesses[0] ?? null
  }, [facts])
  const [seen, setSeen] = useState<Seen | null>(null)
  useEffect(() => {
    if (!facts?.length) return
    const visit = visitNow(loadVisit(), { latest: facts[0].endTime, rating: rating?.now ?? null }, Date.now())
    saveVisit(visit)
    setSeen(visit.base)
  }, [facts, rating])

  // As many of the latest games as the window has room for. The list is rebuilt with each game put on
  // the table, so the element is watched from its ref rather than from an effect.
  const watcher = useRef<ResizeObserver | null>(null)
  const listRef = useCallback((el: HTMLOListElement | null) => {
    watcher.current?.disconnect()
    watcher.current = null
    if (!el) return
    const fit = () => setRows(Math.max(3, Math.min(10, Math.floor(el.clientHeight / ROW_PX))))
    fit()
    watcher.current = new ResizeObserver(fit)
    watcher.current.observe(el)
  }, [])

  if (!games || !facts) {
    return (
      <main className="dgt dgt-wait">
        <div className="lcd dgt-wait-lcd">
          <Seg text="0:00" height={84} label="Loading your games" />
        </div>
      </main>
    )
  }

  const recent = games.slice(0, rows)
  const game = (tableId && byUuid.get(tableId)) || games[0]
  const show = (id: string) => {
    setTableId(id)
    try {
      localStorage.setItem('tryClockGame', id)
    } catch {
      // ignore
    }
  }
  const open = (g: ChessComGame) => {
    const s = summaryById.get(g.uuid)
    return s ? openPositions(s, sideOf(g, me) === 'white' ? 'w' : 'b', solved) : []
  }
  const at = recent.findIndex((g) => g.uuid === game.uuid)
  // The next of the latest games that still has a move to find, going down the list and round.
  const nextWithWork = [...recent.slice(at + 1), ...recent.slice(0, Math.max(0, at))].find((g) => open(g).length > 0) ?? null
  const gamesSince = seen ? facts.filter((f) => f.endTime > seen.latest).length : 0
  const ratingSince = seen?.rating != null && rating ? rating.now - seen.rating : 0

  return (
    <main className="dgt">
      <aside className="dgt-rail">
        <nav className="dgt-nav" aria-label="Pages">
          {PAGES.map(([v, name]) => (
            <button key={v} className={v === 'home' ? 'on' : ''} aria-current={v === 'home' ? 'page' : undefined} onClick={() => onView(v)}>
              {name}
            </button>
          ))}
        </nav>
        {rating && (
          <section className="dgt-standing">
            <p className="dgt-standing-now">
              <span className="dgt-standing-figure">{rating.now}</span> {rating.timeClass}
            </p>
            <RatingTrace points={rating.points} from={rating.from} since={seen?.latest ?? null} />
            <p className="dgt-legend">
              {rating.month !== 0 && (
                <>
                  {signed(rating.month)} in {new Date().toLocaleDateString(undefined, { month: 'long' })}
                  <br />
                </>
              )}
              {gamesSince > 0 && seen && (
                <>
                  {ratingSince !== 0 ? `${signed(ratingSince)} over ` : ''}
                  {gamesSince} {gamesSince === 1 ? 'game' : 'games'} since {shortDate(seen.latest)}
                </>
              )}
            </p>
          </section>
        )}
        {top && (
          <button className="dgt-leak" onClick={() => onView('insights')} title="Open Insights">
            <span className="dgt-legend">Costing you most</span>
            <span className="dgt-leak-title">{top.title}</span>
            <span className="dgt-leak-bar" aria-hidden>
              <i style={{ width: pct(top.actual) }} />
              <b style={{ left: pct(top.expected) }} />
            </span>
            <span className="dgt-legend">
              You score {pct(top.actual)}, your ratings say {pct(top.expected)}, over {top.games.toLocaleString()} games
            </span>
          </button>
        )}
        {progress.form.length > 0 && (
          <section className="dgt-form">
            <span className="dgt-legend">Your last {progress.form.length} answers</span>
            <span className="dgt-form-run" role="img" aria-label={`${progress.form.filter(Boolean).length} of the last ${progress.form.length} found first try`}>
              {progress.form.map((found, i) => (
                <i key={i} className={found ? 'found' : ''} />
              ))}
            </span>
            <span className="dgt-legend">
              {progress.streak > 0 ? `${progress.streak} found in a row` : 'The last one was shown or missed'}
              {progress.best > progress.streak ? `, best ${progress.best}` : ''}
            </span>
          </section>
        )}
        <span className="dgt-nav-gap" />
        <button className="dgt-settings" onClick={onSettings}>
          Settings
        </button>
      </aside>

      <Table
        key={summariesLoaded ? game.uuid : `${game.uuid}:wait`}
        hold={!summariesLoaded}
        game={game}
        me={me}
        summary={summaryById.get(game.uuid) ?? null}
        depth={depth}
        onReviewed={refreshSummaries}
        solved={solved}
        onSolved={(id, firstTry) => {
          const next = new Set(loadSolved()).add(id)
          saveSolved(next)
          const after = withResult(loadProgress(), id, firstTry)
          saveProgress(after)
          setProgress(after)
          setSolved(next)
        }}
        // Shown the answer: the move stays to be found, and practice brings it back.
        onShown={(id) => {
          const after = withResult(loadProgress(), id, false)
          saveProgress(after)
          setProgress(after)
        }}
        onOpen={onOpen}
        onStep={(by) => {
          const next = recent[Math.max(0, Math.min(recent.length - 1, at + by))]
          if (next) show(next.uuid)
        }}
        nextGame={nextWithWork ? () => show(nextWithWork.uuid) : null}
        list={
          <ol className="dgt-games" ref={listRef} aria-label="Latest games">
            {recent.map((g) => {
              const s = summaryById.get(g.uuid) ?? null
              const side = sideOf(g, me)
              const res = myResult(g, me)
              const opp = opponentOf(g, me)
              const left = open(g).length
              return (
                <li key={g.uuid}>
                  <button className={g.uuid === game.uuid ? 'on' : ''} onClick={() => (g.uuid === game.uuid ? onOpen(g) : show(g.uuid))} title={g.uuid === game.uuid ? 'Open the review (Enter)' : undefined}>
                    <span className="dgt-game-score" title={RESULT_TEXT[res]}>
                      {SCORE_TEXT[res]}
                    </span>
                    <span className="sr-only">{RESULT_TEXT[res]} against </span>
                    <span className="dgt-game-opp">
                      {opp.username} <span className="dgt-game-elo">{opp.rating}</span>
                    </span>
                    <MiniBars wins={s?.winPercent ?? null} mineWhite={side === 'white'} />
                    <span className="dgt-game-find">{left > 0 ? `${left} to find` : s || !summariesLoaded ? '' : 'not reviewed'}</span>
                    <span className="dgt-game-when">{shortDate(g.endTime, true)}</span>
                  </button>
                </li>
              )
            })}
          </ol>
        }
      />
    </main>
  )
}

type TableProps = {
  game: ChessComGame
  me: string
  summary: GameSummary | null
  /** The saved reviews haven't been read yet, so it isn't known whether this game has one */
  hold: boolean
  depth: number
  /** The page has just reviewed this game itself */
  onReviewed: () => void
  solved: Set<string>
  onSolved: (id: string, firstTry: boolean) => void
  /** The answer to this move was shown instead of found */
  onShown: (id: string) => void
  onOpen: (game: ChessComGame, ply?: number) => void
  onStep: (by: number) => void
  nextGame: (() => void) | null
  list: ReactNode
}

const NOTABLE: Label[] = ['brilliant', 'great', 'inaccuracy', 'mistake', 'miss', 'blunder']

/** One game on the table: the board, the clock that ran it, what to find in it and its landscape. */
function Table({ game, me, summary, hold, depth, onReviewed, solved, onSolved, onShown, onOpen, onStep, nextGame, list }: TableProps) {
  const root = useRef<HTMLDivElement>(null)
  const side = sideOf(game, me)
  const mine = side === 'white' ? 'w' : 'b'
  const opp = opponentOf(game, me)
  const moves = useMemo(() => {
    try {
      return movesFromPgn(game.pgn)
    } catch {
      return []
    }
  }, [game.pgn])
  const n = moves.length
  const clocks = useMemo(() => clocksFromPgn(game.pgn), [game.pgn])
  const base = parseTimeControl(game.timeControl)?.base ?? null
  const series = useMemo(() => (base && clocks.length ? clockSeries(clocks.slice(0, n), base) : null), [clocks, base, n])

  // The review, once there is one. A game nobody has reviewed is read by the engine here, while it replays.
  const [review, setReview] = useState<Review | null>(null)
  const [reading, setReading] = useState<[number, number] | null>(null)
  const [failed, setFailed] = useState(false)
  const r = review && review.moves.length === n ? review : null

  const autoplay = useRef(!opened)
  const [ply, setPly] = useState(autoplay.current ? 0 : n)
  const [playing, setPlaying] = useState(false)
  const stopAt = useRef(n)
  // True while the page is running the game up to a question by itself, which the lever skips rather than stops.
  const runUp = useRef(false)
  // The move being asked for, as an index into the game's moves.
  const [target, setTarget] = useState<number | null>(null)
  const [done, setDone] = useState<'solved' | 'revealed' | null>(null)
  const [attempt, setAttempt] = useState<Attempt | null>(null)
  const [tried, setTried] = useState<{ fen: string; from: string; to: string } | null>(null)
  const wrongs = useRef(0)
  const [faceWidth, setFaceWidth] = useState(460)
  const faceRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = faceRef.current
    if (!el) return
    const observer = new ResizeObserver(() => setFaceWidth(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  // Counts the questions put, so an engine answer that comes back after the question changed is dropped.
  const asked = useRef(0)

  const remaining = (r: Review) =>
    r.moves
      .map((m, i) => ({ m, i }))
      .filter(({ m, i }) => m.color === mine && PRACTICE_LABELS.includes(m.label) && m.bestUci && m.scoreBest && !solved.has(`${game.uuid}:${i}`))
      .sort((a, b) => b.m.loss - a.m.loss)
      .map(({ i }) => i)

  /** Runs the game from `from` up to `stop`, or just goes there when motion is off. */
  const runTo = (from: number, stop: number) => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || from >= stop) return setPly(stop)
    stopAt.current = stop
    setPly(from)
    setPlaying(true)
  }

  useEffect(() => {
    if (hold) return
    const abort = new AbortController()
    const first = autoplay.current
    opened = true
    // With the review in: the costliest move still to find becomes the question, and the game runs up to it.
    const arrived = (rev: Review, back: number) => {
      if (abort.signal.aborted) return
      setReview(rev)
      const t = rev.moves.length === n ? (remaining(rev)[0] ?? null) : null
      setTarget(t)
      // The engine takes a while to start; it is woken on the position now, so the first answer is judged at once.
      if (t !== null) void getEngine().analyse(rev.moves[t].fenBefore, 8).catch(() => undefined)
      const stop = t ?? n
      runUp.current = t !== null
      runTo(Math.max(0, stop - back), stop)
    }
    const read = () => {
      // Nothing to wait for: the game replays while the engine reads it.
      if (first) runTo(Math.max(0, n - REPLAY_PLIES), n)
      setReading([0, n + 1])
      reviewGame(game, depth, getEngine(), (d, total) => !abort.signal.aborted && setReading([d, total]), abort.signal)
        .then(({ review: rev }) => {
          if (abort.signal.aborted) return
          setReading(null)
          onReviewed()
          arrived(rev, 8)
        })
        .catch(() => {
          if (abort.signal.aborted) return
          setReading(null)
          setFailed(true)
        })
    }
    if (!summary) read()
    else
      loadReview(game.uuid, summary.depth).then((rev) => {
        if (abort.signal.aborted) return
        if (rev) arrived(rev, first ? REPLAY_PLIES : 0)
        else read()
      })
    return () => abort.abort()
  }, [game.uuid])

  useEffect(() => {
    if (!playing) return
    if (ply >= stopAt.current) {
      runUp.current = false
      setPlaying(false)
      if (ply > 0) playMove(moves[ply - 1].san)
      return
    }
    const t = setTimeout(() => setPly((p) => p + 1), STEP_MS)
    return () => clearTimeout(t)
  }, [playing, ply, moves])

  const go = (p: number) => {
    runUp.current = false
    setPlaying(false)
    setTried(null)
    setPly(Math.max(0, Math.min(n, p)))
  }
  /** The clock's lever: runs the game on from here to the next stop, or stops it. */
  const lever = () => {
    if (playing) {
      // On the way to a question the lever goes straight to it.
      if (runUp.current) setPly(stopAt.current)
      else setPlaying(false)
      return
    }
    runUp.current = false
    setTried(null)
    const from = ply >= n ? 0 : ply
    stopAt.current = target !== null && !done && from < target ? target : n
    setPly(from)
    setPlaying(true)
  }
  const ask = (i: number) => {
    asked.current++
    setPlaying(false)
    setTarget(i)
    setDone(null)
    setAttempt(null)
    setTried(null)
    wrongs.current = 0
    setPly(i)
  }

  const t = r && target !== null ? r.moves[target] : null
  const atTarget = t !== null && ply === target && !playing
  const asking = atTarget && !done && attempt?.state !== 'thinking'

  const tryMove = (from: string, to: string) => {
    if (!t || !asking || target === null) return false
    const chess = new Chess(t.fenBefore)
    let move
    try {
      move = chess.move({ from, to, promotion: 'q' })
    } catch {
      return false
    }
    playMove(move.san)
    const fen = chess.fen()
    setTried({ fen, from, to })
    setAttempt({ state: 'thinking', san: move.san })
    const question = ++asked.current
    judge(t, from, to).then((a) => {
      if (asked.current !== question) return
      setAttempt(a)
      if (a?.state === 'right') {
        playCue('right')
        setDone('solved')
        onSolved(`${game.uuid}:${target}`, wrongs.current === 0)
      } else {
        playCue('wrong')
        wrongs.current++
        // The wrong move sits long enough to read, then the position goes back.
        setTimeout(() => setTried((was) => (was?.fen === fen ? null : was)), 900)
      }
    })
    return true
  }
  const reveal = () => {
    if (!t || done || target === null) return
    asked.current++
    setTried(null)
    setAttempt(null)
    setDone('revealed')
    setPly(target)
    onShown(`${game.uuid}:${target}`)
  }
  const left = r ? remaining(r).filter((i) => i !== target || done !== 'solved') : []
  const next = () => {
    const more = left.filter((i) => i !== target)
    if (more.length) ask(more[0])
    else nextGame?.()
  }

  useBoardKeys(root, {
    back: () => go(ply - 1),
    forward: () => {
      if (ply < n) playMove(moves[ply].san)
      go(ply + 1)
    },
    first: () => go(0),
    last: () => go(n),
  })
  const keys = useRef({ lever, next, reveal, onStep, open: () => onOpen(game), done })
  keys.current = { lever, next, reveal, onStep, open: () => onOpen(game), done }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (notForBoard(e) || !root.current?.isConnected || root.current.closest('[hidden]') || document.querySelector('.sheet, .drawer')) return
      const k = keys.current
      const onButton = e.target instanceof HTMLButtonElement
      if (e.key === ' ' && !onButton) k.done ? k.next() : k.lever()
      else if (e.key === 'Enter' && !onButton) k.open()
      else if (e.key === 's' || e.key === 'S') k.reveal()
      else if (e.key === 'ArrowDown') k.onStep(1)
      else if (e.key === 'ArrowUp') k.onStep(-1)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // The board.
  const showingTry = atTarget && tried !== null
  const fen = showingTry ? tried.fen : ply === 0 ? START_FEN : moves[ply - 1].after
  const played = ply > 0 ? moves[ply - 1] : null
  const lastMove: [string, string] | null = showingTry ? [tried.from, tried.to] : played ? [played.from, played.to] : null
  const playedLabel = r && ply > 0 ? r.moves[ply - 1].label : null
  let mark: { square: string; label: Label } | null = null
  if (showingTry && (attempt?.state === 'right' || attempt?.state === 'wrong')) mark = { square: tried.to, label: attempt.state === 'right' ? 'best' : 'mistake' }
  else if (!showingTry && !atTarget && played && playedLabel && NOTABLE.includes(playedLabel)) mark = { square: played.to, label: playedLabel }
  const arrows: Arrow[] = []
  if (t && atTarget && !showingTry) {
    // What you played in the game stays on the board as the move not to make.
    arrows.push({ startSquare: t.uci.slice(0, 2), endSquare: t.uci.slice(2, 4), color: PLAYED_ARROW })
    if (done === 'revealed' && t.bestUci) arrows.push({ startSquare: t.bestUci.slice(0, 2), endSquare: t.bestUci.slice(2, 4), color: BEST_ARROW })
  }

  // The clock.
  const at = Math.min(ply, (series?.white.length ?? 1) - 1)
  const myTime = series ? (side === 'white' ? series.white[at] : series.black[at]) : null
  const theirTime = series ? (side === 'white' ? series.black[at] : series.white[at]) : null
  const whiteToMove = fen.split(' ')[1] === 'w'
  const myMove = whiteToMove === (side === 'white')
  const over = ply === n && !showingTry
  const flagged = over ? (game[side].result === 'timeout' ? 'me' : game[side === 'white' ? 'black' : 'white'].result === 'timeout' ? 'them' : null) : null
  // The figures are as tall as the display's width lets the longer of the two times be.
  const units = (text: string) => [...text].reduce((sum, c) => sum + (c === ':' || c === '.' ? 0.22 : 0.56), 0)
  const longest = Math.max(units(myTime === null ? '-:--' : formatClock(myTime)), units(theirTime === null ? '-:--' : formatClock(theirTime)))
  const segHeight = Math.max(36, Math.min(70, Math.floor((faceWidth - 36 - 24 - 60) / 2 / longest)))
  // The move being played now, as the line above the board counts it.
  const moveNo = Math.max(1, Math.min(Math.ceil(n / 2), Math.floor(ply / 2) + 1))

  const score = (s: Parameters<typeof formatScoreFor>[0]) => {
    const text = formatScoreFor(s, mine)
    // A level position reads 0.0 whichever side of nought it rounded from.
    return (text === '-0.0' || text === '+0.0' ? '0.0' : text).replace('-', '−')
  }
  // What the two lines under the clock are saying.
  const saying = !t || !atTarget ? (played ? 'move' : 'start') : attempt?.state === 'thinking' ? 'thinking' : done === 'solved' && attempt?.state === 'right' ? 'solved' : done === 'revealed' ? 'revealed' : attempt?.state === 'wrong' ? 'wrong' : 'ask'
  const wins = useMemo(() => (r ? [r.initialWinPercent, ...r.moves.map((m) => m.winPercentAfter)] : null), [r])
  const marks = useMemo(
    () =>
      r
        ? r.moves.flatMap((m, i) =>
            m.color === mine && PRACTICE_LABELS.includes(m.label) && m.bestUci && m.scoreBest ? [{ index: i, glyph: GLYPH[m.label] ?? '?', open: !solved.has(`${game.uuid}:${i}`) }] : [],
          )
        : [],
    [r, mine, solved, game.uuid],
  )

  return (
    <div className="dgt-table" ref={root}>
      <section className="dgt-board">
        <GameBoard
          fen={fen}
          orientation={side}
          lastMove={lastMove}
          mark={mark}
          arrows={arrows}
          allowDragging={asking && !tried}
          onPieceDrop={({ sourceSquare, targetSquare }) => !!targetSquare && tryMove(sourceSquare, targetSquare)}
        />
      </section>

      <section className="dgt-side">
        <div className={`dgt-clock ${myMove ? 'mine' : 'theirs'} ${over ? 'over' : ''}`}>
          <button className="dgt-lever" onClick={lever} title={playing ? 'Stop (Space)' : 'Run the game on from here (Space)'} aria-keyshortcuts="Space" aria-label={playing ? 'Stop the game' : 'Run the game on from here'}>
            <span className="dgt-lever-pivot" aria-hidden />
            <span className="dgt-lever-bar" aria-hidden>
              {playing ? <i className="stop" /> : <i className="run" />}
            </span>
          </button>
          <div className={`lcd dgt-face ${done === 'solved' && atTarget ? 'hit' : ''}`} ref={faceRef}>
            <LcdSide name="You" rating={game[side].rating} time={myTime} base={base} flagged={flagged === 'me'} height={segHeight} />
            <div className="dgt-face-mid">
              <span className="lcd-note">move</span>
              <Seg text={String(moveNo)} height={30} label={`Move ${moveNo}`} />
            </div>
            <LcdSide name={opp.username} rating={opp.rating} time={theirTime} base={base} flagged={flagged === 'them'} height={segHeight} right />
          </div>
          <div className="dgt-keys">
          {t && !done && (
            <>
              {!atTarget && <button onClick={() => ask(target!)}>Back to the move</button>}
              <button onClick={reveal} title="Show the move (S)" aria-keyshortcuts="S">
                Show the move
              </button>
            </>
          )}
          {done && (left.filter((i) => i !== target).length > 0 || nextGame) && (
            <button className="lead" onClick={next} title="Next move to find (Space)" aria-keyshortcuts="Space">
              {left.filter((i) => i !== target).length > 0 ? 'Next move to find' : 'Next game'}
            </button>
          )}
          <button className={!t || done ? (done ? '' : 'lead') : ''} onClick={() => onOpen(game)} title="Open the review (Enter)" aria-keyshortcuts="Enter">
            Open the review
          </button>
        </div>
        </div>

        <div className="dgt-coach" aria-live="polite">
          {/* Two rows that never change height: what happened, then what it was worth. */}
          <p className="dgt-line" key={`${saying}:${ply}`}>
            {saying === 'thinking' ? (
              <>
                Checking <San san={attempt!.san} />
              </>
            ) : saying === 'solved' ? (
              <>
                <San san={attempt!.san} /> holds
              </>
            ) : saying === 'revealed' ? (
              <>It was {t!.bestSan ? <San san={t!.bestSan} /> : 'the engine’s move'}</>
            ) : saying === 'wrong' ? (
              <>
                <San san={attempt!.san} /> is not it
              </>
            ) : saying === 'ask' ? (
              <>
                Move {Math.ceil((target! + 1) / 2)}: you played <San san={t!.san} />
              </>
            ) : played ? (
              <>
                Move {Math.ceil(ply / 2)}, <San san={played.san} />
              </>
            ) : (
              'The starting position'
            )}
          </p>
          <p className="dgt-worth" key={`w${saying}:${ply}`}>
            {saying === 'solved' && attempt?.state === 'right' ? (
              <>
                {score(attempt.score)}, against {score(t!.scoreAfter)} in the game.
              </>
            ) : saying === 'revealed' ? (
              <>
                {score(t!.scoreBest!)}, against {score(t!.scoreAfter)} in the game.
              </>
            ) : saying === 'wrong' && attempt?.state === 'wrong' ? (
              <>It leaves {score(attempt.score)}. Find better.</>
            ) : saying === 'ask' ? (
              <>
                {score(t!.scoreBest!)} became {score(t!.scoreAfter)}. Find better.
              </>
            ) : saying === 'move' && playedLabel && NOTABLE.includes(playedLabel) ? (
              sentence(LABEL_TEXT[playedLabel].phrase)
            ) : (
              ' '
            )}
          </p>
          <p className="dgt-sub">
            {verdictText(game, side) ?? RESULT_TEXT[myResult(game, me)]}, {game.timeClass}
            {r ? `, accuracy ${r.accuracy[mine].toFixed(1)}` : ''}
            {reading ? `, the engine is reading it: ${reading[0]} of ${reading[1]}` : failed ? ', the engine could not read it' : !r ? '' : left.length ? `, ${left.length} to find` : ', nothing left to find'}
          </p>
        </div>

        {list}
      </section>

      <LcdLand wins={wins} mineWhite={side === 'white'} series={series} n={n} ply={ply} onPly={go} marks={marks} target={done ? null : target} onMark={ask} reading={reading} />
    </div>
  )
}

function LcdSide({ name, rating, time, base, flagged, height, right }: { name: string; rating: number; time: number | null; base: number | null; flagged: boolean; height: number; right?: boolean }) {
  const BLOCKS = 16
  const lit = time !== null && base ? Math.max(0, Math.min(BLOCKS, Math.ceil((time / base) * BLOCKS))) : 0
  const low = time !== null && base !== null && time / base < LOW_CLOCK
  return (
    <div className={`dgt-half ${right ? 'right' : ''}`}>
      <span className="dgt-half-name">
        <span className="dgt-half-who">{name}</span> {rating}
        {flagged && <span className="dgt-flag"> flag fell</span>}
      </span>
      <Seg text={time === null ? '-:--' : formatClock(time)} height={height} label={time === null ? 'No clock' : `${formatClock(time)} left`} />
      <span className={`dgt-fuel ${low ? 'low' : ''}`} aria-hidden>
        {Array.from({ length: BLOCKS }, (_, i) => (
          <i key={i} className={i < lit ? 'on' : ''} />
        ))}
      </span>
    </div>
  )
}

type LandProps = {
  /** White's win percent before the first move and after each ply; null for a game not reviewed */
  wins: number[] | null
  mineWhite: boolean
  series: { white: number[]; black: number[] } | null
  n: number
  ply: number
  onPly: (ply: number) => void
  marks: { index: number; glyph: string; open: boolean }[]
  target: number | null
  onMark: (index: number) => void
  /** How far the engine has got through a game it is reading now */
  reading: [number, number] | null
}

/**
 * The game as an LCD bar display, a column a move: above the line while you
 * were ahead, below it while you were behind, with both clocks running down
 * underneath. Columns the board hasn't reached yet are faint. Drag to replay.
 */
function LcdLand({ wins, mineWhite, series, n, ply, onPly, marks, target, onMark, reading }: LandProps) {
  const ref = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const [width, setWidth] = useState(1000)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  // Each mark sits over its move; where two moves are too close for that, the later one is moved along.
  const MARK_GAP = 27
  const places: number[] = []
  for (const m of marks) {
    const at = ((m.index + 0.5) / Math.max(1, n)) * width
    places.push(Math.max(at, (places[places.length - 1] ?? -MARK_GAP) + MARK_GAP))
  }
  const plyAt = (clientX: number) => {
    const rect = ref.current!.getBoundingClientRect()
    return Math.round(Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * n)
  }
  // One layout whether or not the game has been reviewed: the room for the columns is kept empty until it is.
  const EVAL = 68
  const mid = EVAL / 2
  const top = series ? Math.max(1, ...series.white, ...series.black) : 1
  const band = 12
  const mineY = 73
  const theirY = 88
  const mineClock = series ? (mineWhite ? series.white : series.black) : null
  const theirClock = series ? (mineWhite ? series.black : series.white) : null

  return (
    <section className="lcd dgt-land">
      <div className="dgt-land-key" aria-hidden>
        <span style={{ top: '8%' }}>you ahead</span>
        <span style={{ top: '50%' }}>behind</span>
        {series && <span style={{ top: '75%' }}>your clock</span>}
        {series && <span style={{ top: '90%' }}>their clock</span>}
      </div>
      <div
        className="dgt-land-plot"
        ref={ref}
        role="slider"
        tabIndex={-1}
        aria-label="Move of the game on the board"
        aria-valuemin={0}
        aria-valuemax={n}
        aria-valuenow={ply}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          dragging.current = true
          onPly(plyAt(e.clientX))
        }}
        onPointerMove={(e) => dragging.current && onPly(plyAt(e.clientX))}
        onPointerUp={() => (dragging.current = false)}
        onPointerCancel={() => (dragging.current = false)}
      >
        {n > 0 && (
          <svg viewBox={`0 0 ${n} 100`} preserveAspectRatio="none" aria-hidden>
            <rect className="line" x={0} width={n} y={mid - 0.4} height={0.8} />
            {Array.from({ length: n }, (_, k) => {
              const i = k + 1
              const cls = i <= ply ? 'on' : 'off'
              const v = wins ? ((mineWhite ? wins[i] : 100 - wins[i]) - 50) / 50 : 0
              const h = Math.max(1.2, Math.abs(v) * (mid - 2))
              const mt = mineClock ? (mineClock[i] / top) * band : 0
              const tt = theirClock ? (theirClock[i] / top) * band : 0
              return (
                <g key={i} className={cls}>
                  {wins && <rect x={k + 0.14} width={0.72} y={v >= 0 ? mid - h : mid} height={h} />}
                  {mineClock && <rect x={k + 0.14} width={0.72} y={mineY + band - mt} height={Math.max(0.6, mt)} />}
                  {theirClock && <rect className="theirs" x={k + 0.14} width={0.72} y={theirY + band - tt} height={Math.max(0.6, tt)} />}
                </g>
              )
            })}
          </svg>
        )}
        {reading && <div className="dgt-land-reading" style={{ width: `${(reading[0] / Math.max(1, reading[1])) * 100}%` }} aria-hidden />}
        {marks.map((m, i) => (
          <button
            key={m.index}
            className={`dgt-land-mark ${m.open ? 'open' : ''} ${m.index === target ? 'on' : ''}`}
            style={{ left: places[i] }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onMark(m.index)}
            title={`Move ${Math.ceil((m.index + 1) / 2)}: ${m.open ? 'find a better move' : 'found'}`}
          >
            {m.glyph}
          </button>
        ))}
        {n > 0 && (
          <div className="dgt-land-now" style={{ left: `${(ply / n) * 100}%` }} aria-hidden>
            <span style={{ transform: `translateX(${ply / n > 0.94 ? -100 : ply / n < 0.06 ? 0 : -50}%)` }}>{ply === 0 ? 'start' : `${Math.ceil(ply / 2)}${ply % 2 ? '.' : '...'}`}</span>
          </div>
        )}
      </div>
    </section>
  )
}

/** A game's landscape in its line of the list: the same columns, small. */
function MiniBars({ wins, mineWhite }: { wins: number[] | null; mineWhite: boolean }) {
  if (!wins || wins.length < 2) return <span className="dgt-mini none" aria-hidden />
  const n = wins.length - 1
  return (
    <svg className="dgt-mini" viewBox={`0 0 ${n} 100`} preserveAspectRatio="none" aria-hidden>
      <rect x={0} width={n} y={49} height={2} />
      {wins.slice(1).map((w, k) => {
        const v = ((mineWhite ? w : 100 - w) - 50) / 50
        const h = Math.max(3, Math.abs(v) * 46)
        return <rect key={k} x={k + 0.12} width={0.76} y={v >= 0 ? 50 - h : 50} height={h} />
      })}
    </svg>
  )
}

type Point = { t: number; r: number }

/**
 * The rating over the last thirty days, a step a game. The stretch since the last visit is drawn
 * heavier, and the highest and lowest it reached are printed at their levels.
 */
function RatingTrace({ points, from, since }: { points: Point[]; from: number; since: number | null }) {
  if (points.length < 2) return null
  const W = 168
  const H = 62
  const PAD = 7
  const to = Math.max(Date.now() / 1000, points[points.length - 1].t)
  const high = Math.max(...points.map((p) => p.r))
  const low = Math.min(...points.map((p) => p.r))
  const x = (t: number) => ((t - from) / Math.max(1, to - from)) * W
  const y = (r: number) => PAD + (1 - (r - low) / Math.max(1, high - low)) * (H - 2 * PAD)
  const path = points.map((p, i) => (i === 0 ? `M0,${y(p.r).toFixed(1)}` : `H${x(p.t).toFixed(1)}V${y(p.r).toFixed(1)}`)).join('') + `H${W}`
  const cut = since !== null && since > from ? x(since) : null
  return (
    <div className="dgt-trace">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Rating over the last thirty days, between ${low} and ${high}`}>
        <path d={path} className="was" />
        {cut !== null && (
          <>
            <clipPath id="dgt-since">
              <rect x={cut} y={0} width={W - cut} height={H} />
            </clipPath>
            <path d={path} className="since" clipPath="url(#dgt-since)" />
          </>
        )}
      </svg>
      <span className="dgt-trace-high">{high}</span>
      <span className="dgt-trace-low">{low}</span>
    </div>
  )
}

/** The rating in the time control you've played most in the last 90 days, how it moved this month, and its last thirty days. */
function ratingNow(facts: GameFacts[]) {
  if (!facts.length) return null
  const since = facts[0].endTime - 90 * DAY
  const counts = new Map<string, number>()
  for (const f of facts) if (f.endTime >= since) counts.set(f.timeClass, (counts.get(f.timeClass) ?? 0) + 1)
  const timeClass = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? facts[0].timeClass
  const mine = facts.filter((f) => f.timeClass === timeClass && f.rated)
  if (!mine.length) return null
  const now = mine[0].myRating
  const monthStart = new Date()
  monthStart.setDate(1)
  monthStart.setHours(0, 0, 0, 0)
  const thisMonth = mine.filter((f) => f.endTime * 1000 >= monthStart.getTime())
  const from = Date.now() / 1000 - 30 * DAY
  const window = mine.filter((f) => f.endTime >= from).reverse()
  const before = mine.find((f) => f.endTime < from)
  const points: Point[] = [{ t: from, r: before?.myRating ?? window[0]?.myRatingBefore ?? now }, ...window.map((f) => ({ t: f.endTime, r: f.myRating }))]
  return { timeClass, now, month: thisMonth.length ? now - thisMonth[thisMonth.length - 1].myRatingBefore : 0, points, from }
}
