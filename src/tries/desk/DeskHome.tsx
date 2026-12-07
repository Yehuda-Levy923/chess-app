import { Chess, type Move } from 'chess.js'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Arrow } from 'react-chessboard'
import type { ChessComGame } from '../../chesscom/api'
import type { GameFacts } from '../../insights/facts'
import { movesFromPgn } from '../../review/buildReview'
import { loadReview } from '../../review/cache'
import { winPercentFor } from '../../review/accuracy'
import { formatScoreFor, uciToSan } from '../../review/format'
import { colorAt, labelAt, moveNumberAt, pieceAt, type GameSummary } from '../../review/summary'
import type { Label, Review, ReviewedMove, Score } from '../../review/types'
import { GameBoard } from '../../ui/GameBoard'
import { clockSeries, clocksFromPgn, formatClock, LOW_CLOCK, parseTimeControl } from '../../ui/gameInfo'
import { myResult, opponentOf, RESULT_TEXT, SCORE_TEXT, shortDate, sideOf, verdictText } from '../../ui/gameText'
import { findings } from '../../ui/findings'
import { useHistory } from '../../ui/history'
import { notForBoard, useBoardKeys } from '../../ui/keys'
import { GLYPH, LABEL_TEXT } from '../../ui/labels'
import { San } from '../../ui/notation'
import { usePageVisible } from '../../ui/pageVisible'
import { loadProgress, loadSolved, PRACTICE_LABELS, saveProgress, saveSolved, withResult } from '../../ui/practice'
import type { View } from '../../ui/Sidebar'
import { playCue, playMove } from '../../ui/sound'
import { loadVisit, saveVisit, visitNow, type Seen } from '../../ui/visit'
import { decisive, fullReview, readStarts, rest, startAhead, startNow, startOf, wake, wakeQuick, weigh, weighOne, winsOf, worthAsking, type Ask, type Start, type Weighed } from './read'
import './desk.css'

// A second try at Home, with nothing dressed as an object: a light page, black
// bands for what is measured, and one yellow for the question. The latest game
// is on the board; the page opens on the move that cost the most and asks for
// a better one there, then says why.

type Props = {
  username: string
  onOpen: (game: ChessComGame, ply?: number) => void
  onView: (v: View) => void
  onSettings: () => void
  onShortcuts: () => void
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
const PLAYED_ARROW = '#0f131a'
const BEST_ARROW = '#ffd42a'
const STEP_MS = 90
const ROW_PX = 31
const RECORD_ROW_PX = 28
const PIECE_FIGURE: Record<string, string> = { p: '♙', n: '♘', b: '♗', r: '♖', q: '♕', k: '♔' }
const pct = (x: number) => `${Math.round(x * 100)}%`
const sentence = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}.`
const moved = (x: number) => `${x > 0 ? 'up' : 'down'} ${Math.abs(x)}`

/** The replay runs by itself once, on the first game put on the table after the page loads. */
let opened = false

/** Indexes of your moves in a reviewed game that are still to be found, costliest first. */
function openPositions(s: GameSummary, mine: 'w' | 'b', solved: Set<string>): number[] {
  const out: number[] = []
  for (let i = 0; i < s.labels.length; i++) {
    if (colorAt(s, i) !== mine || !PRACTICE_LABELS.includes(labelAt(s, i)) || solved.has(`${s.gameId}:${i}`)) continue
    if (decisive(s.winPercent[i], s.winPercent[i + 1], mine, i)) out.push(i)
  }
  return out.sort((a, b) => s.loss[b] - s.loss[a])
}

/** How far a move may fall short of the engine's, in win percent, and be as good. */
const TOLERANCE = 2
/** A move that falls short by less than this is not one the page would have asked about. */
const CLOSE = 10
/** Every answer is searched ahead of time; one is judged once that search is this deep. */
const JUDGE_FROM = 10

type Attempt =
  | { state: 'thinking'; san: string }
  /**
   * `right` is as good as the engine's move. `better` wins back most of what the move played in the game gave
   * away, and counts as found. `reply` is the move that answers it best: in SAN, and as UCI for the board;
   * `line` is how that reply goes on. `lan` is the move itself in UCI.
   */
  | { state: 'right' | 'better' | 'wrong'; san: string; lan: string; score: Score; reply: string | null; replyUci: string | null; line: string[] }

const isFound = (a: Attempt | null): a is Extract<Attempt, { score: Score }> => a?.state === 'right' || a?.state === 'better'

/**
 * Judges a candidate move against the best move and the move played in the game. All three are the mover's win
 * percent and must come from one search, or from searches of like depth.
 */
function verdict(best: number, played: number | null, m: { score: Score; win: number; line: string[] }, san: string, lan: string, fenAfter: string): Attempt {
  const short = best - m.win
  const lost = played === null ? 0 : best - played
  const gained = played === null ? 0 : m.win - played
  const state = short <= TOLERANCE ? 'right' : short < CLOSE && lost >= CLOSE && gained >= lost / 2 ? 'better' : 'wrong'
  const reply = m.line[0] ?? null
  return { state, san, lan, score: m.score, reply: reply ? uciToSan(fenAfter, reply) : null, replyUci: reply, line: m.line }
}

/** Looks a candidate move up in the search of every answer to the question. */
function judge(table: Weighed, target: ReviewedMove, lan: string, san: string, fenAfter: string): Attempt | null {
  const m = table.moves.get(lan)
  return m ? verdict(table.best, table.moves.get(target.uci)?.win ?? null, m, san, lan, fenAfter) : null
}

const PIECE_NAME: Record<string, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen' }
const PIECE_WORTH: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 }

/**
 * What a line of UCI moves wins for the side that starts it, in words: "wins the queen for a knight", "mates".
 * It goes by the captures in the line's first plies, and on through any exchange still under way there.
 * Null when the line wins no material.
 */
function spoils(fen: string, line: string[], plies = 5): string | null {
  let chess: Chess
  try {
    chess = new Chess(fen)
  } catch {
    return null
  }
  const mover = chess.turn()
  const won: string[] = []
  const lost: string[] = []
  for (let i = 0; i < Math.min(line.length, 8); i++) {
    let m
    try {
      m = chess.move({ from: line[i].slice(0, 2), to: line[i].slice(2, 4), promotion: line[i][4] })
    } catch {
      break
    }
    // A pawn that queens changes the count in ways a capture list doesn't follow: nothing is claimed.
    if (m.promotion) return null
    // Past the plies asked for, only an exchange still going on is followed.
    if (i >= plies && !m.captured) break
    if (m.captured) (m.color === mover ? won : lost).push(m.captured)
    if (chess.isCheckmate()) return m.color === mover ? 'mates' : null
  }
  const worth = (xs: string[]) => xs.reduce((sum, x) => sum + PIECE_WORTH[x], 0)
  if (!won.length || worth(won) <= worth(lost)) return null
  // The largest piece on each side says it; the pawns that went with it are in the figures.
  const largest = (xs: string[]) => PIECE_NAME[[...xs].sort((a, b) => PIECE_WORTH[b] - PIECE_WORTH[a])[0]]
  return `wins ${won.includes('q') ? 'the queen' : `a ${largest(won)}`}${lost.length ? ` for a ${largest(lost)}` : ''}`
}

/** The first plies of a line of UCI moves from `fen`, in SAN. */
function lineSan(fen: string, uci: string[], plies: number): string[] {
  const chess = new Chess(fen)
  const out: string[] = []
  for (const u of uci.slice(0, plies)) {
    try {
      out.push(chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san)
    } catch {
      break
    }
  }
  return out
}

/** One answer given on this page, kept for the record in the rail. */
type Answer = { id: string; gameId: string; index: number; opponent: string; moveNo: number; played: string; found: string | null; shown: boolean }
/** The game the page opens on next time, the newest with a move to find, kept whole with its review, so its question is drawn without reading anything else. */
const LAST_KEY = 'tryDeskLast'
/** `moves` is the game's score already read, which takes longer than everything else the page does to open. */
type Last = { game: ChessComGame; depth: number; latest: string; review?: Review; moves?: Move[] }
const ANSWERS_KEY = 'tryDeskAnswers'
const ANSWERS_MAX = 30

function loadAnswers(): Answer[] {
  try {
    return JSON.parse(localStorage.getItem(ANSWERS_KEY) ?? '[]') as Answer[]
  } catch {
    return []
  }
}

export function DeskHome({ username, onOpen, onView, onSettings, onShortcuts, depth }: Props) {
  const { games, facts, summaryById, summariesLoaded, byUuid, refreshSummaries } = useHistory()
  const me = username.toLowerCase()
  // The game picked for the table, with the latest game there was when it was picked: once newer games
  // have come in, the pick is dropped and the page opens on them. A pick lasts the visit: the page always
  // opens on the newest game with a move to find.
  const [picked, setPicked] = useState<{ id: string; latest: string } | null>(null)
  const [solved, setSolved] = useState(loadSolved)
  // The run of answers shown in the rail; read again whenever one is given.
  const [progress, setProgress] = useState(loadProgress)
  const [answers, setAnswers] = useState(loadAnswers)
  // A move picked from the record: the game goes on the table and that move is asked again.
  const [want, setWant] = useState<{ gameId: string; index: number; nonce: number } | null>(null)
  // The work list can be narrowed to the games behind what is costing most.
  const [leakOnly, setLeakOnly] = useState(false)
  const record = (a: Answer) => {
    const next = [a, ...loadAnswers().filter((x) => x.id !== a.id)].slice(0, ANSWERS_MAX)
    setAnswers(next)
    try {
      localStorage.setItem(ANSWERS_KEY, JSON.stringify(next))
    } catch {
      // ignore
    }
  }
  const [rows, setRows] = useState(6)
  // The question on the table, as `game:move`, so the rail's list can mark it.
  const [asking, setAsking] = useState<string | null>(null)
  useEffect(() => {
    document.querySelector('.dsk-record li.on')?.scrollIntoView({ block: 'nearest' })
  }, [asking])
  const visible = usePageVisible()
  // Counts the first questions found ahead of time, so the list is drawn again as each one lands.
  const [, setStarted] = useState(0)
  // Counted, not flagged: a game leaving the table reports that it stopped after the next one reports that it started.
  const [tableReads, setTableReads] = useState(0)
  const tableBusy = tableReads > 0
  const unreadable = useRef(new Set<string>())

  const open = (g: ChessComGame) => {
    const s = summaryById.get(g.uuid)
    return s ? openPositions(s, sideOf(g, me) === 'white' ? 'w' : 'b', solved) : []
  }
  const tableId = games && picked && picked.latest === games[0]?.uuid ? picked.id : null
  // The reviewed game last on the table, kept whole, with the latest game there was then. The page draws it at
  // once, before the history has been read; it stands until the history shows that newer games were played.
  const last = useRef<Last | null | undefined>(undefined)
  if (last.current === undefined) {
    try {
      last.current = JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null') as Last | null
    } catch {
      last.current = null
    }
  }
  const saveLast = (next: Last) => {
    last.current = next
    try {
      localStorage.setItem(LAST_KEY, JSON.stringify(next))
    } catch {
      // No room for the review: the game alone still lets the page open before the history is read.
      try {
        localStorage.setItem(LAST_KEY, JSON.stringify({ ...next, review: undefined, moves: undefined }))
      } catch {
        // ignore
      }
    }
  }
  const lastGame = last.current && (!games || last.current.latest === games[0]?.uuid) ? last.current.game : null
  // With nothing picked, the table gets the latest game that still has a move to find. Until the saved reviews
  // are read that isn't known, so the game that was on the table last time stands in.
  const fallback = !games ? lastGame : summariesLoaded ? (games.slice(0, 30).find((g) => open(g).length > 0) ?? games[0] ?? null) : (lastGame ?? games[0] ?? null)
  const game = (tableId && byUuid.get(tableId)) || fallback
  // The depth its review was saved at, when that is known: from the saved reviews, or from last time.
  const knownDepth = !game ? null : (summaryById.get(game.uuid)?.depth ?? (last.current?.game.uuid === game.uuid ? last.current.depth : null))
  // What the page will open on next time: the newest game with a move still to find. It is worked out again
  // whenever a move is found, so the page never reopens on a game with nothing left in it.
  const opener = games && summariesLoaded ? (games.slice(0, 30).find((g) => open(g).length > 0) ?? null) : null
  useEffect(() => {
    const depthSaved = opener ? summaryById.get(opener.uuid)?.depth : undefined
    if (!games || !opener || depthSaved === undefined) return
    const kept = last.current
    if (kept?.game.uuid === opener.uuid && kept.review?.depth === depthSaved && kept.moves) {
      if (kept.latest !== games[0].uuid) saveLast({ ...kept, latest: games[0].uuid })
      return
    }
    let live = true
    void loadReview(opener.uuid, depthSaved).then((review) => {
      if (!live || !review) return
      try {
        saveLast({ game: opener, depth: depthSaved, latest: games[0].uuid, review, moves: movesFromPgn(opener.pgn) })
      } catch {
        // A game whose score can't be read is not one to open on.
      }
    })
    return () => {
      live = false
    }
  }, [opener?.uuid, summariesLoaded, games, solved])
  const savedReview = game && last.current?.game.uuid === game.uuid && last.current.review && last.current.review.depth === knownDepth ? last.current.review : null
  // The engine's own work waits until the page has opened and settled, so it doesn't compete with the opening.
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    const id = setTimeout(() => setSettled(true), 1500)
    return () => clearTimeout(id)
  }, [])

  // The latest games nobody has reviewed are read while the page is open and on screen: first each one's first
  // question, which takes a second or two a game, then their full reviews one after another, each saved as it
  // is done. A game is then ready by the time it is looked at.
  useEffect(() => {
    wakeQuick()
    void readStarts().then(() => setStarted((count) => count + 1))
  }, [])
  const unreviewed = !games || !summariesLoaded || !settled || !visible ? [] : games.slice(0, rows).filter((g) => !summaryById.has(g.uuid) && g.uuid !== game?.uuid && !unreadable.current.has(g.uuid))
  const nextStart = unreviewed.find((g) => !startOf(g.uuid)) ?? null
  const nextUnread = nextStart ? null : (unreviewed[0] ?? null)
  // The review engines take about ten seconds to load, so they are started as soon as there is a game for them.
  const toReview = unreviewed.length > 0
  useEffect(() => {
    if (toReview) wake()
  }, [toReview])
  useEffect(() => {
    if (!nextStart) return
    const abort = new AbortController()
    const mine = sideOf(nextStart, me) === 'white' ? 'w' : 'b'
    let moves
    try {
      moves = movesFromPgn(nextStart.pgn)
    } catch {
      unreadable.current.add(nextStart.uuid)
      setStarted((count) => count + 1)
      return
    }
    startAhead(nextStart, moves, mine, (i) => solved.has(`${nextStart.uuid}:${i}`), abort.signal)
      .catch(() => {
        if (!abort.signal.aborted) unreadable.current.add(nextStart.uuid)
      })
      .finally(() => !abort.signal.aborted && setStarted((count) => count + 1))
    return () => abort.abort()
  }, [nextStart?.uuid])
  useEffect(() => {
    if (!nextUnread || tableBusy) return
    const abort = new AbortController()
    let moves
    try {
      moves = movesFromPgn(nextUnread.pgn)
    } catch {
      unreadable.current.add(nextUnread.uuid)
      return
    }
    fullReview(nextUnread, moves, depth, () => undefined, abort.signal)
      .then(() => {
        if (!abort.signal.aborted) void refreshSummaries()
      })
      .catch(() => {
        if (abort.signal.aborted) return
        unreadable.current.add(nextUnread.uuid)
        setStarted((count) => count + 1)
      })
    return () => abort.abort()
  }, [nextUnread?.uuid, tableBusy, depth])
  // With nothing left to read the background engines are shut down, and started again when there is.
  const idle = !nextStart && !nextUnread && !tableBusy
  useEffect(() => {
    if (!idle) return
    const id = setTimeout(rest, 30000)
    return () => clearTimeout(id)
  }, [idle])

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

  // The rail's list is as tall as a whole number of its lines, so it never ends on half of one.
  const [recordRows, setRecordRows] = useState(4)
  const roomWatcher = useRef<ResizeObserver | null>(null)
  const roomRef = useCallback((el: HTMLDivElement | null) => {
    roomWatcher.current?.disconnect()
    roomWatcher.current = null
    if (!el) return
    const fit = () => setRecordRows(Math.max(1, Math.floor((el.clientHeight - 1) / RECORD_ROW_PX)))
    fit()
    roomWatcher.current = new ResizeObserver(fit)
    roomWatcher.current.observe(el)
  }, [])

  if (!game) {
    return (
      <main className="dsk dsk-wait">
        <p className="dsk-legend">Reading your games</p>
      </main>
    )
  }

  // The latest games. The list stays as it is when an older game goes on the table from the rail.
  const recent = (games ?? []).slice(0, rows)
  const put = (id: string) => {
    if (!games) return
    setPicked({ id, latest: games[0].uuid })
  }
  const show = (id: string) => {
    setWant(null)
    put(id)
  }
  /** Puts a game on the table and asks one of its moves, whether or not it was answered before. */
  const again = (gameId: string, index: number) => {
    put(gameId)
    setWant({ gameId, index, nonce: Date.now() })
  }
  // Every move still to find, from the latest games or from the latest of the games behind what is costing most.
  // A move tried and not found, or shown, is still to find and stays in the list.
  const reviewed: ChessComGame[] = []
  for (const g of games ?? []) {
    if (summaryById.has(g.uuid) && (!leakOnly || !top || top.ids.has(g.uuid))) reviewed.push(g)
    if (reviewed.length >= (leakOnly ? 40 : 14)) break
  }
  const source = reviewed
  const queue = source.flatMap((g) => {
    const s = summaryById.get(g.uuid)
    if (!s) return []
    return open(g).map((i) => ({
      id: `${g.uuid}:${i}`,
      gameId: g.uuid,
      index: i,
      moveNo: moveNumberAt(s, i),
      piece: pieceAt(s, i),
      glyph: GLYPH[labelAt(s, i)] ?? '?',
      opponent: opponentOf(g, me).username,
      when: g.endTime,
      // What the move gave away, in your winning chances.
      cost: Math.round(colorAt(s, i) === 'w' ? s.winPercent[i] - s.winPercent[i + 1] : s.winPercent[i + 1] - s.winPercent[i]),
    }))
  })
  // The costliest first: the list is the order to work in.
  queue.sort((a, b) => b.cost - a.cost)
  const toFind = queue.length
  const found = answers.filter((a) => a.found)
  // Whether the game has a review is known once the saved reviews are read; a game with a first reading kept
  // from before had none then, and goes on the table without waiting for that.
  const known = summariesLoaded || knownDepth !== null || startOf(game.uuid) !== null
  const at = recent.findIndex((g) => g.uuid === game.uuid)
  // The next of the latest games that still has a move to find, going down the list and round.
  const nextWithWork = [...recent.slice(at + 1), ...recent.slice(0, Math.max(0, at))].find((g) => open(g).length > 0) ?? null
  const gamesSince = seen && facts ? facts.filter((f) => f.endTime > seen.latest).length : 0
  const ratingSince = seen?.rating != null && rating ? rating.now - seen.rating : 0

  return (
    <main className="dsk">
      <aside className="dsk-rail">
        <nav className="dsk-nav" aria-label="Pages">
          {PAGES.map(([v, name]) => (
            <button key={v} className={v === 'home' ? 'on' : ''} aria-current={v === 'home' ? 'page' : undefined} onClick={() => onView(v)}>
              {name}
            </button>
          ))}
        </nav>
        {rating && (
          <section className="dsk-standing">
            {/* Where you stand, said once as a sentence, over the month's trace. */}
            <p className="dsk-standing-say">
              <span className="dsk-standing-class">{rating.timeClass}</span> <b>{rating.now}</b>
              {rating.month !== 0 ? `, ${moved(rating.month)} in ${new Date().toLocaleDateString(undefined, { month: 'long' })}` : ''}
              {gamesSince > 0 && seen ? `; ${ratingSince !== 0 ? `${moved(ratingSince)} in ` : ''}${gamesSince === 1 ? 'the game' : `the ${gamesSince} games`} since you were last here` : ''}.
            </p>
            <RatingTrace points={rating.points} from={rating.from} since={seen?.latest ?? null} sinceLabel={seen ? 'last here' : ''} />
          </section>
        )}
        {top && (
          <section className="dsk-leak">
            <span className="dsk-leak-title">{top.title}</span>
            <span className="dsk-legend">
              cost you most: {pct(top.actual)} scored, {pct(top.expected)} expected
            </span>
            {/* The finding can be worked on here: the list under it becomes the moves to find in those games. */}
            <button aria-pressed={leakOnly} onClick={() => setLeakOnly(!leakOnly)}>
              {leakOnly ? 'Back to the latest games' : 'Find the moves in those games'}
            </button>
          </section>
        )}
        {/* The work, as a scoresheet writes moves: the ones still to find in the latest games, then the ones answered. */}
        <section className="dsk-record">
          <span className="dsk-legend">
            {!summariesLoaded ? 'Reading your reviews' : `${toFind} to find in ${leakOnly ? 'those games' : 'your latest games'}, by % of the win lost`}
            {progress.streak > 1 ? `, ${progress.streak} found in a row` : ''}
          </span>
          <div className="dsk-record-room" ref={roomRef}>
            <ol style={{ height: recordRows * RECORD_ROW_PX + 1 }}>
              {queue.map((q) => (
                <li key={q.id} className={q.id === asking ? 'on' : ''}>
                  <button className="q" aria-current={q.id === asking ? 'true' : undefined} onClick={() => again(q.gameId, q.index)} title={`Against ${q.opponent}, ${shortDate(q.when, true)}: it gave away ${q.cost}% of your winning chances`}>
                    <span className="dsk-record-no">{q.moveNo}.</span>
                    <span className="dsk-record-open">
                      {PIECE_FIGURE[q.piece]}
                      {q.glyph}
                    </span>
                    <span className="dsk-record-cost">−{q.cost}</span>
                    <span className="dsk-record-who">{q.opponent}</span>
                  </button>
                </li>
              ))}
              {/* Under the work, the moves found here: what was played, and what was found. */}
              {found.slice(0, 8).map((a) => (
                <li key={a.id} className="tried">
                  <button disabled={!byUuid.has(a.gameId)} onClick={() => again(a.gameId, a.index)} title={`Against ${a.opponent}: ask it again`}>
                    <span className="dsk-record-no">{a.moveNo}.</span>
                    <span className="dsk-record-played">
                      <San san={a.played} />
                    </span>
                    <span className="dsk-record-found">
                      <San san={a.found!} />
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </div>
        </section>
        <div className="dsk-foot">
          <button className="dsk-settings" onClick={onSettings}>
            Settings
          </button>
          <button className="dsk-settings" onClick={onShortcuts} title="Keyboard shortcuts (?)" aria-keyshortcuts="?">
            Keys
          </button>
        </div>
      </aside>

      <Table
        key={known ? `${game.uuid}:${want?.gameId === game.uuid ? want.nonce : ''}` : `${game.uuid}:wait`}
        want={want?.gameId === game.uuid ? want.index : null}
        onAnswer={record}
        onAsking={setAsking}
        hold={!known}
        knownDepth={knownDepth}
        saved={savedReview}
        savedMoves={savedReview ? (last.current?.moves ?? null) : null}
        game={game}
        me={me}
        depth={depth}
        onReviewed={refreshSummaries}
        onBusy={(busy) => setTableReads((count) => Math.max(0, count + (busy ? 1 : -1)))}
        solved={solved}
        onSolved={(id, firstTry) => {
          // The game stays on the table once its last move is found, rather than giving way to the next one with work.
          if (!tableId) put(game.uuid)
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
        nextGame={nextWithWork ? () => show(nextWithWork.uuid) : queue.length && queue[0].gameId !== game.uuid ? () => again(queue[0].gameId, queue[0].index) : null}
        list={
          <ol className="dsk-games" ref={listRef} aria-label="Latest games">
            {recent.map((g, row) => {
              const s = summaryById.get(g.uuid) ?? null
              // A game nobody has reviewed shows what the first reading of it found.
              const start = s ? null : startOf(g.uuid)
              const day = shortDate(g.endTime, true)
              const side = sideOf(g, me)
              const res = myResult(g, me)
              const opp = opponentOf(g, me)
              const left = open(g).length
              return (
                <li key={g.uuid}>
                  <button className={g.uuid === game.uuid ? 'on' : ''} onClick={() => (g.uuid === game.uuid ? onOpen(g) : show(g.uuid))} title={g.uuid === game.uuid ? 'Open the review (Enter)' : undefined}>
                    <span className="dsk-game-score" title={RESULT_TEXT[res]}>
                      {SCORE_TEXT[res]}
                    </span>
                    <span className="sr-only">{RESULT_TEXT[res]} against </span>
                    <span className="dsk-game-opp">
                      {opp.username} <span className="dsk-game-elo">{opp.rating}</span>
                    </span>
                    <MiniBars wins={s?.winPercent ?? (start ? winsOf(start.analyses) : null)} mineWhite={side === 'white'} first={!s} />
                    <span className="dsk-game-find">{left > 0 ? `${left} to find` : start && start.target !== null && !solved.has(`${g.uuid}:${start.target}`) ? 'to find' : ''}</span>
                    {/* As a ledger writes dates: once, on the first line of the day. */}
                    <span className="dsk-game-when">{row > 0 && shortDate(recent[row - 1].endTime, true) === day ? '' : day}</span>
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
  /** The saved reviews haven't been read yet, so it isn't known whether this game has one */
  hold: boolean
  /** The depth this game's review was saved at, or null when it has none */
  knownDepth: number | null
  /** The review itself, when the page kept it from last time */
  saved: Review | null
  /** The game's moves, when the page kept them with the review */
  savedMoves: Move[] | null
  depth: number
  /** The page has just reviewed this game itself */
  onReviewed: () => void
  /** The engine is at work on this game, or has stopped */
  onBusy: (busy: boolean) => void
  solved: Set<string>
  onSolved: (id: string, firstTry: boolean) => void
  /** The answer to this move was shown instead of found */
  onShown: (id: string) => void
  /** A move to ask for whether or not it was found before, picked from the record */
  want: number | null
  onAnswer: (a: Answer) => void
  /** The question on the table has changed: `game:move`, or null when none is open */
  onAsking: (id: string | null) => void
  onOpen: (game: ChessComGame, ply?: number) => void
  onStep: (by: number) => void
  nextGame: (() => void) | null
  list: ReactNode
}

const NOTABLE: Label[] = ['brilliant', 'great', 'inaccuracy', 'mistake', 'miss', 'blunder']

/** One game on the table: the board, the clock that ran it, what to find in it and its landscape. */
function Table({ game, me, hold, knownDepth, saved, savedMoves, depth, onReviewed, onBusy, solved, onSolved, onShown, want, onAnswer, onAsking, onOpen, onStep, nextGame, list }: TableProps) {
  const root = useRef<HTMLDivElement>(null)
  const side = sideOf(game, me)
  const mine = side === 'white' ? 'w' : 'b'
  const opp = opponentOf(game, me)
  const moves = useMemo(() => {
    if (savedMoves) return savedMoves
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

  const skip = (i: number) => solved.has(`${game.uuid}:${i}`)
  /** The move a whole review opens on: the one picked from the record, or else the costliest still to find. */
  const opensOn = (rev: Review): number | null => {
    if (rev.moves.length !== n) return null
    if (want !== null && rev.moves[want]) return want
    return (
      rev.moves
        .map((m, i) => ({ m, i }))
        .filter(({ i }) => worthAsking(rev, i, mine) && !skip(i))
        .sort((a, b) => b.m.loss - a.m.loss)[0]?.i ?? null
    )
  }
  // What there is of this game the moment it goes on the table: its saved review, or, for a game nobody has
  // reviewed, the first question found for it ahead of time. Either way the question is in the first frame.
  const [opening] = useState<{ review: Review; target: number | null } | { review: null; start: Start; target: number | null } | null>(() => {
    if (saved) return { review: saved, target: opensOn(saved) }
    const start = knownDepth === null && !hold ? startOf(game.uuid) : null
    if (!start || start.analyses.length !== n + 1 || (start.target !== null && skip(start.target))) return null
    // A move picked from the record is asked once the whole review is in, not on a first reading.
    return { review: null, start, target: want === null && start.ask ? start.target : null }
  })

  // The review, once it is whole. A game nobody has reviewed is read by the engine here; until its review is in,
  // the page has the first reading of it: a question, and every position at a glance for the chart.
  const [review, setReview] = useState<Review | null>(opening?.review ?? null)
  const [firstWins, setFirstWins] = useState<number[] | null>(() => (opening && !opening.review ? winsOf(opening.start.analyses) : null))
  const [failed, setFailed] = useState(false)
  // While the full review is running: the positions it has reached. Null when there is nothing left to read.
  const [deepAt, setDeepAt] = useState<boolean[] | null>(null)
  const r = review && review.moves.length === n ? review : null

  const autoplay = useRef(!opened)
  const [ply, setPly] = useState(opening?.target ?? n)
  // The board has been moved by hand, so a question found later doesn't take it away.
  const touched = useRef(false)
  // The chart's cursor on its way from the start of the game to the question, once, as the page opens.
  const [sweep, setSweep] = useState<'from' | 'to' | null>(null)
  const [playing, setPlaying] = useState(false)
  const stopAt = useRef(n)
  // True while the page is running the game up to a question by itself, which the lever skips rather than stops.
  const runUp = useRef(false)
  // The move being asked for, as an index into the game's moves.
  const [target, setTarget] = useState<number | null>(opening?.target ?? null)
  const [done, setDone] = useState<'solved' | 'revealed' | null>(null)
  const [attempt, setAttempt] = useState<Attempt | null>(null)
  const [tried, setTried] = useState<{ fen: string; from: string; to: string } | null>(null)
  const wrongs = useRef(0)
  // How far into the engine's line the board is, once the question is answered or shown, and whether it is playing by itself.
  const [lineAt, setLineAt] = useState(0)
  const [lineRuns, setLineRuns] = useState(false)
  // Each question as it was first put: the move with the engine's figures of that moment, and what it let in.
  const askedAs = useRef<Map<number, Ask>>(null!)
  askedAs.current ??= new Map(opening && !opening.review && opening.target !== null && opening.start.ask ? [[opening.target, opening.start.ask]] : [])
  // Counts the questions put, so an engine answer that comes back after the question changed is dropped.
  const asked = useRef(0)

  const remaining = (r: Review) =>
    r.moves
      .map((m, i) => ({ m, i }))
      .filter(({ i }) => worthAsking(r, i, mine) && !skip(i))
      .sort((a, b) => b.m.loss - a.m.loss)
      .map(({ i }) => i)

  useEffect(() => {
    if (hold) return
    const abort = new AbortController()
    const first = autoplay.current
    opened = true
    // The question, once: a move asked is never swapped for another, and the board is not taken from a hand on it.
    let put = opening?.target ?? null
    const pose = (t: number | null) => {
      if (t === null || put !== null) return
      put = t
      setTarget(t)
      if (!touched.current) setPly(t)
    }
    // The first time the page opens, the chart's cursor sweeps along the game to the question.
    const sweepTo = (t: number | null) => {
      if (!first || t === null || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      setSweep('from')
      requestAnimationFrame(() => requestAnimationFrame(() => !abort.signal.aborted && setSweep('to')))
      setTimeout(() => !abort.signal.aborted && setSweep(null), 1000)
    }
    // A game nobody has reviewed. Where you dropped material shows in the game's own moves, with no engine; a
    // glance at that one move confirms it and it is asked. A shallow pass over the whole game then draws it and
    // finds what material alone can't. Last the whole game is read at full depth, behind the question, and saved.
    const read = async () => {
      onBusy(true)
      try {
        let start: Start | null = opening && !opening.review ? opening.start : null
        const show = (found: Start, drawn: boolean) => {
          if (abort.signal.aborted) return
          if (drawn) setFirstWins(winsOf(found.analyses))
          if (want !== null || found.target === null || !found.ask || put !== null) return
          askedAs.current.set(found.target, found.ask)
          pose(found.target)
        }
        if (!start) {
          await readStarts()
          if (abort.signal.aborted) return
          const kept = startOf(game.uuid)
          if (kept && kept.analyses.length === n + 1 && !(kept.target !== null && skip(kept.target))) start = kept
          else start = await startNow(game, moves, mine, skip, abort.signal, { asked: (found) => show(found, false), drawn: (found) => show(found, true) })
          show(start, true)
        }
        const base = start.analyses.length === n + 1 ? start.analyses : null
        let shownAt = 0
        setDeepAt(new Array(n + 1).fill(false))
        const whole = await fullReview(
          game,
          moves,
          depth,
          () => undefined,
          abort.signal,
          // The chart settles as the review goes: a few times a second, the positions read so far take their place.
          (_, out) => {
            const now = performance.now()
            if (abort.signal.aborted || now - shownAt < 300) return
            shownAt = now
            setDeepAt(out.map(Boolean))
            if (base) setFirstWins(winsOf(base.map((a, k) => out[k] ?? a)))
          },
        )
        if (abort.signal.aborted) return
        setReview(whole)
        setDeepAt(null)
        // With no question found by the first reading, the whole review may still have one.
        pose(opensOn(whole))
        onReviewed()
      } catch {
        if (abort.signal.aborted) return
        setDeepAt(null)
        setFailed(true)
      } finally {
        onBusy(false)
      }
    }
    if (opening?.review) {
      sweepTo(opening.target)
    }
    if (opening?.review) return () => abort.abort()
    if (opening || knownDepth === null) void read()
    else
      loadReview(game.uuid, knownDepth).then((rev) => {
        if (abort.signal.aborted) return
        if (!rev) return void read()
        setReview(rev)
        const t = opensOn(rev)
        pose(t)
        sweepTo(t)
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
    touched.current = true
    runUp.current = false
    setPlaying(false)
    setLineRuns(false)
    setLineAt(0)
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
    setLineRuns(false)
    setLineAt(0)
    setTarget(i)
    setDone(null)
    setAttempt(null)
    setTried(null)
    wrongs.current = 0
    setPly(i)
  }

  useLayoutEffect(() => {
  }, [target, review])
  useEffect(() => {
    onAsking(target !== null && !done ? `${game.uuid}:${target}` : null)
  }, [target, done])
  const live = r && target !== null ? (r.moves[target] ?? null) : null
  if (live && target !== null && !askedAs.current.has(target)) askedAs.current.set(target, { move: live, letIn: r!.moves[target + 1]?.bestSan ?? null, afterLine: r!.moves[target + 1]?.bestLine ?? [] })
  const t = target !== null ? (askedAs.current.get(target)?.move ?? live) : null
  const atTarget = t !== null && ply === target && !playing
  // The engine's line from the question, a position a move.
  const variation = useMemo(() => {
    if (!t?.bestLine?.length) return []
    const chess = new Chess(t.fenBefore)
    const out: { san: string; fen: string; from: string; to: string }[] = []
    for (const u of t.bestLine.slice(0, 6)) {
      try {
        const m = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] })
        out.push({ san: m.san, fen: chess.fen(), from: m.from, to: m.to })
      } catch {
        break
      }
    }
    return out
  }, [t])
  // It can be stepped through once the answer is known: after it was shown, or after the engine's own move was found.
  const lineOn = atTarget && variation.length > 0 && (done === 'revealed' || (done === 'solved' && isFound(attempt) && attempt.san === variation[0].san))
  useEffect(() => {
    if (!lineOn || !lineRuns) return
    if (lineAt >= Math.min(variation.length, 4)) return setLineRuns(false)
    const id = setTimeout(() => {
      playMove(variation[lineAt].san)
      setLineAt(lineAt + 1)
    }, 700)
    return () => clearTimeout(id)
  }, [lineOn, lineRuns, lineAt, variation])
  const asking = atTarget && !done && attempt?.state !== 'thinking'

  // Every answer to the question is searched while it is on the board, so a try is judged by looking it up.
  const visible = usePageVisible()
  const weighed = useRef<{ fen: string; table: Weighed } | null>(null)
  const askFen = t && !done && visible ? t.fenBefore : null
  useEffect(() => {
    if (!askFen) return
    const abort = new AbortController()
    void weigh(askFen, abort.signal, (table) => {
      if (!abort.signal.aborted) weighed.current = { fen: askFen, table }
    })
    return () => abort.abort()
  }, [askFen])

  const tryMove = (from: string, to: string) => {
    if (!t || !asking || target === null) return false
    const chess = new Chess(t.fenBefore)
    let move: ReturnType<Chess['move']>
    try {
      move = chess.move({ from, to, promotion: 'q' })
    } catch {
      return false
    }
    playMove(move.san)
    const fenAfter = chess.fen()
    setTried({ fen: fenAfter, from, to })
    const question = ++asked.current
    const answer = { id: `${game.uuid}:${target}`, gameId: game.uuid, index: target, opponent: opp.username, moveNo: Math.ceil((target + 1) / 2), played: t.san, shown: false }
    const settle = (a: Attempt | null) => {
      if (asked.current !== question) return
      setAttempt(a)
      if (!a) return setTried(null)
      if (isFound(a)) {
        playCue('right')
        setDone('solved')
        // Found the engine's own move: its line plays on from there.
        const same = a.san === t.bestSan
        setLineAt(same ? 1 : 0)
        setLineRuns(same)
        onSolved(answer.id, wrongs.current === 0)
        onAnswer({ ...answer, found: a.san })
      } else {
        playCue('wrong')
        wrongs.current++
        // The wrong move stays on the board with its answer drawn on it until it is taken back.
        onAnswer({ ...answer, found: null })
      }
    }
    const mates = chess.isCheckmate()
    if (mates || move.lan === t.bestUci) {
      settle({ state: 'right', san: move.san, lan: move.lan, score: mates ? { kind: 'over', result: t.color === 'w' ? '1-0' : '0-1' } : t.scoreBest!, reply: null, replyUci: null, line: [] })
      return true
    }
    const known = weighed.current?.fen === t.fenBefore && weighed.current.table.depth >= JUDGE_FROM ? weighed.current.table : null
    if (known) settle(judge(known, t, move.lan, move.san, fenAfter))
    else {
      // Answered before the search of every answer was deep enough: this one move is searched by itself, and
      // judged against the review's own figures for the best move and the move played.
      setAttempt({ state: 'thinking', san: move.san })
      const mover = t.color
      void weighOne(fenAfter).then((one) =>
        settle(one ? verdict(winPercentFor(t.scoreBest!, mover), winPercentFor(t.scoreAfter, mover), { ...one, win: winPercentFor(one.score, mover) }, move.san, move.lan, fenAfter) : null),
      )
    }
    return true
  }
  const reveal = () => {
    if (!t || done || target === null) return
    asked.current++
    setTried(null)
    setAttempt(null)
    setDone('revealed')
    setLineAt(0)
    setLineRuns(true)
    setPly(target)
    onShown(`${game.uuid}:${target}`)
    onAnswer({ id: `${game.uuid}:${target}`, gameId: game.uuid, index: target, opponent: opp.username, moveNo: Math.ceil((target + 1) / 2), played: t.san, found: null, shown: true })
  }
  const left = r ? remaining(r).filter((i) => i !== target || done !== 'solved') : []
  const next = () => {
    const more = left.filter((i) => i !== target)
    if (more.length) ask(more[0])
    else nextGame?.()
  }

  useBoardKeys(root, {
    // Once the answer is known the arrows walk the engine's line first, then the game.
    back: () => {
      if (lineOn && lineAt > 0) {
        setLineRuns(false)
        setLineAt(lineAt - 1)
      } else go(ply - 1)
    },
    forward: () => {
      if (lineOn && lineAt < variation.length) {
        setLineRuns(false)
        playMove(variation[lineAt].san)
        setLineAt(lineAt + 1)
        return
      }
      if (ply < n) playMove(moves[ply].san)
      go(ply + 1)
    },
    first: () => go(0),
    last: () => go(n),
  })
  /** Takes a wrong move back: the question stands again as it was put. */
  const takeBack = () => {
    setTried(null)
    setAttempt((a) => (a?.state === 'wrong' ? null : a))
  }
  // A game with nothing left to ask: Space goes on to the next move to find.
  const idle = !t && !deepAt && !!nextGame
  const keys = useRef({ lever, next, reveal, onStep, open: () => onOpen(game), done, takeBack, idle })
  keys.current = { lever, next, reveal, onStep, open: () => onOpen(game), done, takeBack, idle }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (notForBoard(e) || !root.current?.isConnected || root.current.closest('[hidden]') || document.querySelector('.sheet, .drawer')) return
      const k = keys.current
      const onButton = e.target instanceof HTMLButtonElement
      if (e.key === ' ' && !onButton) k.done || k.idle ? k.next() : k.lever()
      else if (e.key === 'Enter' && !onButton) k.open()
      else if (e.key === 's' || e.key === 'S') k.reveal()
      else if (e.key === 'Backspace' || e.key === 'Escape') k.takeBack()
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
  const wrongOnBoard = showingTry && attempt?.state === 'wrong'
  const onLine = lineOn && lineAt > 0 ? variation[lineAt - 1] : null
  const fen = onLine ? onLine.fen : showingTry ? tried.fen : ply === 0 ? START_FEN : moves[ply - 1].after
  const played = ply > 0 ? moves[ply - 1] : null
  const lastMove: [string, string] | null = onLine ? [onLine.from, onLine.to] : showingTry ? [tried.from, tried.to] : played ? [played.from, played.to] : null
  const playedLabel = r && ply > 0 ? r.moves[ply - 1].label : null
  let mark: { square: string; label: Label } | null = null
  if (onLine) mark = lineAt === 1 ? { square: onLine.to, label: 'best' } : null
  else if (showingTry && attempt && attempt.state !== 'thinking') mark = { square: tried.to, label: attempt.state === 'right' ? 'best' : attempt.state === 'better' ? 'excellent' : 'mistake' }
  else if (!showingTry && !atTarget && played && playedLabel && NOTABLE.includes(playedLabel)) mark = { square: played.to, label: playedLabel }
  const arrows: Arrow[] = []
  if (!onLine && showingTry && attempt?.state === 'wrong' && attempt.replyUci) {
    // What your try runs into.
    arrows.push({ startSquare: attempt.replyUci.slice(0, 2), endSquare: attempt.replyUci.slice(2, 4), color: PLAYED_ARROW })
  }
  if (t && atTarget && !showingTry && !onLine) {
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
  // One move number everywhere on the page: the move being asked for, or else the move just played.
  const moveNo = t !== null && atTarget ? Math.ceil((ply + 1) / 2) : Math.max(1, Math.ceil(ply / 2))

  const score = (s: Parameters<typeof formatScoreFor>[0]) => {
    const text = formatScoreFor(s, mine)
    // A level position reads 0.0 whichever side of nought it rounded from.
    return (text === '-0.0' || text === '+0.0' ? '0.0' : text).replace('-', '−')
  }
  // Why, once the question is answered or shown: what the move you played let in, and how the engine goes on.
  const letIn = target !== null ? (askedAs.current.get(target)?.letIn ?? null) : null
  const best = t?.scoreBest ?? null
  const engineLine = useMemo(() => (t?.bestLine?.length ? lineSan(t.fenBefore, t.bestLine, 5) : []), [t])
  // In words: what the move played in the game lost to the reply it let in, and what the answer wins.
  const put = target !== null ? (askedAs.current.get(target) ?? null) : null
  const damage = useMemo(() => (t && put?.afterLine.length ? spoils(t.fenAfter, put.afterLine, 4) : null), [t, put])
  // What the reply to a wrong try wins.
  const refuted = useMemo(() => (attempt?.state === 'wrong' && tried && attempt.line.length ? spoils(tried.fen, attempt.line, 3) : null), [attempt, tried])
  const answerLan = isFound(attempt) && done === 'solved' ? attempt.lan : done === 'revealed' ? (t?.bestUci ?? null) : null
  const gain = useMemo(() => {
    if (!t || !answerLan) return null
    // The engine's own move has its whole line; another answer has only the reply to it.
    const line = answerLan === t.bestUci ? (t.bestLine ?? [answerLan]) : [answerLan, ...(isFound(attempt) && attempt.replyUci ? [attempt.replyUci] : [])]
    return spoils(t.fenBefore, line)
  }, [t, answerLan, attempt])
  // Once the answer is known: where it would have left you, drawn across the rest of the game.
  const wouldScore = done === 'solved' && isFound(attempt) ? attempt.score : done === 'revealed' ? best : null
  const wouldSan = done === 'solved' && isFound(attempt) ? attempt.san : (t?.bestSan ?? null)
  const would = wouldScore && target !== null && wouldSan ? { from: target, level: (winPercentFor(wouldScore, mine) - 50) / 50, san: wouldSan, score: wouldScore } : null
  const mateIn = (s: Score) => (s.kind === 'mate' && s.mate > 0 === (mine === 'w') ? Math.abs(s.mate) : null)
  /** What an answer does, in a word or a few: mates, wins material, wins, or holds. */
  const outcome = (s: Score) => {
    if (s.kind === 'over') return 'is mate'
    const mate = mateIn(s)
    if (mate !== null) return gain === 'mates' ? 'mates' : `mates in ${mate}`
    if (gain) return gain
    const win = winPercentFor(s, mine)
    return win >= 75 ? 'wins' : win <= 25 ? 'is the best there is' : 'holds'
  }
  const playedReview = r && ply > 0 ? r.moves[ply - 1] : null
  const wins = useMemo(() => (r ? [r.initialWinPercent, ...r.moves.map((m) => m.winPercentAfter)] : firstWins), [r, firstWins])
  // What the lines under the clock are saying.
  const saying = !t || !atTarget ? (!wins && !failed ? 'reading' : played ? 'move' : 'start') : attempt?.state === 'thinking' ? 'thinking' : done === 'solved' && isFound(attempt) ? 'solved' : done === 'revealed' ? 'revealed' : attempt?.state === 'wrong' ? 'wrong' : 'ask'
  // On a first reading the one mark is the question itself.
  const marks = useMemo(
    () =>
      r
        ? r.moves.flatMap((m, i) => (worthAsking(r, i, mine) ? [{ index: i, glyph: GLYPH[m.label] ?? '?', open: !solved.has(`${game.uuid}:${i}`) }] : []))
        : t && target !== null
          ? [{ index: target, glyph: GLYPH[t.label] ?? '?', open: !solved.has(`${game.uuid}:${target}`) }]
          : [],
    [r, t, target, mine, solved, game.uuid],
  )

  return (
    <div className="dsk-table" ref={root}>
      {/* Pressing the board takes a wrong try back, so the next one can be made at once. */}
      <section className="dsk-board" onPointerDownCapture={() => tried && attempt?.state === 'wrong' && takeBack()}>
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

      <section className="dsk-side">
        <div className="dsk-coach" aria-live="polite">
          {/* Rows that never change height: the question or what happened, what it was worth, what was lost, then the line. */}
          <p className={`dsk-line ${saying === 'ask' ? 'open' : ''}`} key={`${saying}:${ply}`}>
            <span>
              {saying === 'reading' ? (
                'Reading the game'
              ) : saying === 'thinking' ? (
                <>
                  Checking <San san={attempt!.san} />
                </>
              ) : saying === 'solved' && isFound(attempt) ? (
                <>
                  <San san={attempt.san} /> {attempt.state === 'right' ? outcome(attempt.score) : (gain ?? 'is better')}
                </>
              ) : saying === 'revealed' ? (
                <>
                  {t!.bestSan ? <San san={t!.bestSan} /> : 'The engine’s move'} {best ? outcome(best) : 'was the move'}
                </>
              ) : saying === 'wrong' && attempt?.state === 'wrong' ? (
                attempt.reply ? (
                  <>
                    <San san={attempt.san} /> runs into <San san={attempt.reply} />
                  </>
                ) : (
                  <>
                    <San san={attempt.san} /> is not it
                  </>
                )
              ) : saying === 'ask' ? (
                <>
                  Move {Math.ceil((target! + 1) / 2)}. Better than <San san={t!.san} />?
                </>
              ) : played ? (
                <>
                  Move {Math.ceil(ply / 2)}, <San san={played.san} />
                </>
              ) : (
                'The starting position'
              )}
            </span>
          </p>
          <p className="dsk-worth" key={`w${saying}:${ply}`}>
            {(saying === 'solved' && isFound(attempt)) || saying === 'revealed' ? (
              <>
                {letIn ? (
                  <>
                    <San san={t!.san} /> let in <San san={letIn} />
                    {damage === 'mates' ? ', which mates' : damage ? `, which ${damage}` : t!.scoreAfter.kind === 'mate' ? ', and mate follows' : ''}: {score(t!.scoreAfter)}, where{' '}
                  </>
                ) : (
                  <>The game went to {score(t!.scoreAfter)}, where </>
                )}
                {saying === 'solved' && isFound(attempt) ? <San san={attempt.san} /> : t!.bestSan ? <San san={t!.bestSan} /> : 'the engine’s move'} gives{' '}
                {score(saying === 'solved' && isFound(attempt) ? attempt.score : best!)}.
                {saying === 'solved' && isFound(attempt) && attempt.state === 'better' && t!.bestSan ? (
                  <>
                    {' '}
                    The engine’s <San san={t!.bestSan} /> gives {score(best!)}.
                  </>
                ) : null}
              </>
            ) : saying === 'wrong' && attempt?.state === 'wrong' ? (
              <>
                {/* A reply that mates says so in its own notation. */}
                {attempt.reply && refuted && !attempt.reply.endsWith('#') ? (
                  <>
                    <San san={attempt.reply} /> {refuted === 'mates' ? 'mates' : refuted}: that
                  </>
                ) : (
                  'That'
                )}{' '}
                leaves {score(attempt.score)}, and {score(best!)} is there to be had.
              </>
            ) : saying === 'ask' ? (
              <>
                It took {score(best!)} to {score(t!.scoreAfter)}.
              </>
            ) : saying === 'move' && playedReview ? (
              <>
                {score(playedReview.scoreAfter)} after it.
                {playedLabel && NOTABLE.includes(playedLabel) ? ` ${sentence(LABEL_TEXT[playedLabel].phrase)}` : ''}
                {playedReview.color === mine && playedReview.bestSan && playedLabel && ['inaccuracy', 'mistake', 'miss', 'blunder'].includes(playedLabel) ? (
                  <>
                    {' '}
                    The engine’s move was <San san={playedReview.bestSan} />.
                  </>
                ) : null}
              </>
            ) : (
              ' '
            )}
          </p>
          <p className="dsk-why">
            {lineOn ? (
              // The engine's line in notation; each move puts the board there, as do the arrow keys.
              variation.map((v, i) => {
                const index = target! + i
                const number = index % 2 === 0 ? `${index / 2 + 1}.` : i === 0 ? `${(index + 1) / 2}...` : ''
                return (
                  <span key={i}>
                    {number && <span className="dsk-why-no">{number}</span>}
                    <button
                      className={i + 1 === lineAt ? 'at' : ''}
                      onClick={() => {
                        setLineRuns(false)
                        setLineAt(i + 1)
                      }}
                    >
                      <San san={v.san} />
                    </button>{' '}
                  </span>
                )
              })
            ) : saying === 'solved' && engineLine.length > 0 ? (
              <>
                The engine prefers{' '}
                {engineLine.map((san, i) => (
                  <span key={i}>
                    <San san={san} />{' '}
                  </span>
                ))}
              </>
            ) : (
              ' '
            )}
          </p>
        </div>

        <div className="dsk-keys">
          {done && (left.filter((i) => i !== target).length > 0 || nextGame) ? (
            <button className="lead" onClick={next} title="Next move to find (Space)" aria-keyshortcuts="Space">
              {left.filter((i) => i !== target).length > 0 ? 'Next move to find' : 'Next game'}
            </button>
          ) : (
            <button onClick={lever} title={playing ? 'Stop (Space)' : 'Run the game on from here (Space)'} aria-keyshortcuts="Space">
              {playing ? 'Stop' : 'Run the game'}
            </button>
          )}
          {idle && (
            <button className="lead" onClick={nextGame!} title="Next move to find (Space)" aria-keyshortcuts="Space">
              Next move to find
            </button>
          )}
          {t && !done && !atTarget && <button onClick={() => ask(target!)}>Back to the move</button>}
          {wrongOnBoard && (
            <button className="lead" onClick={takeBack} title="Take the move back (Backspace)" aria-keyshortcuts="Backspace">
              Take it back
            </button>
          )}
          {t && !done && (
            <button onClick={reveal} title="Show the move (S)" aria-keyshortcuts="S">
              Show the move
            </button>
          )}
          <button onClick={() => onOpen(game)} title="Open the review (Enter)" aria-keyshortcuts="Enter">
            Open the review
          </button>
        </div>

        {/* The game the question comes from: both clocks as they stood at the move on the board, and how it ended. */}
        <div className="dsk-context">
          <div className={`dsk-panel dsk-face ${done === 'solved' && atTarget ? 'hit' : ''}`}>
            <ClockSide name="You" rating={game[side].rating} time={myTime} flagged={flagged === 'me'} toMove={myMove && !over} />
            <div className="dsk-face-mid">
              <span className="dsk-note">move</span>
              <span className="dsk-face-no">{moveNo}</span>
            </div>
            <ClockSide name={opp.username} rating={opp.rating} time={theirTime} flagged={flagged === 'them'} toMove={!myMove && !over} right />
          </div>
          <p className="dsk-sub">
            {verdictText(game, side) ?? RESULT_TEXT[myResult(game, me)]}, {game.timeClass}
            {r ? `, accuracy ${r.accuracy[mine].toFixed(1)}` : ''}
            {failed ? ', the engine could not read it' : !r ? '' : left.length ? `, ${left.length} to find` : ', nothing left to find'}
          </p>
        </div>

        {list}
      </section>

      <LcdLand wins={wins} mineWhite={side === 'white'} series={series} base={base} n={n} ply={ply} onPly={go} marks={marks} target={done ? null : target} onMark={ask} deepAt={deepAt} moveNo={moveNo} sweep={sweep} would={would} />
    </div>
  )
}

function ClockSide({ name, rating, time, flagged, toMove, right }: { name: string; rating: number; time: number | null; flagged: boolean; toMove: boolean; right?: boolean }) {
  return (
    <div className={`dsk-half ${right ? 'right' : ''} ${toMove ? 'move' : ''} ${flagged ? 'flagged' : ''}`} title={flagged ? 'Lost on time' : toMove ? 'To move' : undefined}>
      <span className="dsk-half-name">
        <span className="dsk-half-who">{name}</span> {rating}
      </span>
      <span className="dsk-figure" aria-label={time === null ? 'No clock' : `${formatClock(time)} left${flagged ? ', lost on time' : toMove ? ', to move' : ''}`}>
        {time === null ? '-:--' : formatClock(time).split('.')[0]}
        {time !== null && time < 10 && <small>.{formatClock(time).split('.')[1]}</small>}
      </span>
    </div>
  )
}

type LandProps = {
  /** White's win percent before the first move and after each ply; null for a game not reviewed */
  wins: number[] | null
  mineWhite: boolean
  series: { white: number[]; black: number[] } | null
  /** The starting time, to mark where your clock fell under the low line */
  base: number | null
  n: number
  ply: number
  onPly: (ply: number) => void
  marks: { index: number; glyph: string; open: boolean }[]
  target: number | null
  onMark: (index: number) => void
  /** While the full review is running: which positions it has reached; their columns are drawn solid, the rest hollow */
  deepAt: boolean[] | null
  /** The move number the rest of the page is showing */
  moveNo: number
  /** The cursor's opening sweep: held at the start, then let run to its place */
  sweep: 'from' | 'to' | null
  /** With the answer known: the move it was, and how far ahead (-1 to 1) it would have left you from move `from` on */
  would: { from: number; level: number; san: string; score: Score } | null
}

/**
 * The game as an LCD bar display, a column a move: above the line while you
 * were ahead, below it while you were behind, with both clocks running down
 * underneath. Columns the board hasn't reached yet are faint. Drag to replay.
 */
function LcdLand({ wins, mineWhite, series, base, n, ply, onPly, marks, target, onMark, deepAt, moveNo, sweep, would }: LandProps) {
  const ref = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const [width, setWidth] = useState(1000)
  const [height, setHeight] = useState(100)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      setWidth(el.clientWidth)
      setHeight(el.clientHeight)
    })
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
  // Both clocks in one band under the columns, as two lines running down: yours heavy, theirs light.
  const CLOCK_TOP = 74
  const CLOCK_H = 25
  const mineClock = series ? (mineWhite ? series.white : series.black) : null
  const theirClock = series ? (mineWhite ? series.black : series.white) : null
  const cy = (seconds: number) => CLOCK_TOP + (1 - seconds / top) * CLOCK_H
  const clockPath = (seconds: number[]) => seconds.slice(0, n + 1).map((v, i) => (i === 0 ? `M0,${cy(v).toFixed(2)}` : `H${i}V${cy(v).toFixed(2)}`)).join('')
  /** How far ahead you stood after ply `i`, from -1 to 1. */
  const side = (i: number) => (wins ? ((mineWhite ? wins[i] : 100 - wins[i]) - 50) / 50 : 0)
  // The move your clock first fell under 5% of its starting time, where there was one.
  const lowAt = mineClock && base ? mineClock.findIndex((v) => v / base < LOW_CLOCK) : -1

  return (
    <section className="dsk-panel dsk-land">
      <div className="dsk-land-key" aria-hidden>
        <span style={{ top: '4%' }}>you ahead</span>
        <span style={{ top: '52%' }}>behind</span>
        {series && <span style={{ top: '80%' }}>clocks</span>}
      </div>
      <div
        className="dsk-land-plot"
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
              const cls = `${i <= ply ? 'on' : 'off'} ${deepAt && !deepAt[i] ? 'first' : ''}`
              const v = side(i)
              const h = Math.max(1.2, Math.abs(v) * (mid - 2))
              return (
                <g key={i} className={cls}>
                  {wins && <rect x={k + 0.14} width={0.72} y={v >= 0 ? mid - h : mid} height={h} />}
                </g>
              )
            })}
            {theirClock && <path className="clock theirs" d={clockPath(theirClock)} vectorEffect="non-scaling-stroke" />}
            {mineClock && <path className="clock mine" d={clockPath(mineClock)} vectorEffect="non-scaling-stroke" />}
            {/* What the board hasn't reached is veiled, clocks and all. */}
            <rect className="veil" x={ply} width={Math.max(0, n - ply)} y={CLOCK_TOP - 2} height={CLOCK_H + 4} />
            {lowAt > 0 && <line className="low" x1={lowAt} x2={lowAt} y1={CLOCK_TOP - 2} y2={CLOCK_TOP + CLOCK_H} vectorEffect="non-scaling-stroke" />}
          </svg>
        )}
        {/* Each clock line is named where it ends: yours on the side of it away from theirs. */}
        {mineClock && theirClock && n > 0 && (
          <>
            <span className="dsk-land-clock" style={{ top: `calc(${cy(mineClock[Math.min(n, mineClock.length - 1)])}% ${mineClock[Math.min(n, mineClock.length - 1)] >= theirClock[Math.min(n, theirClock.length - 1)] ? '- 15px' : '+ 2px'})` }}>
              yours
            </span>
            <span className="dsk-land-clock" style={{ top: `calc(${cy(theirClock[Math.min(n, theirClock.length - 1)])}% ${mineClock[Math.min(n, mineClock.length - 1)] >= theirClock[Math.min(n, theirClock.length - 1)] ? '+ 2px' : '- 15px'})` }}>
              theirs
            </span>
          </>
        )}
        {lowAt > 0 && n > 0 && (
          <span className={`dsk-land-low ${lowAt / n > 0.8 ? 'left' : ''}`} style={{ left: `${(lowAt / n) * 100}%` }}>
            under 5%
          </span>
        )}
        {/* The game you would have had: a line at the answer's level from its move to the end. */}
        {would && n > 0 && (
          <div className={`dsk-land-would ${would.level < 0 ? 'under' : ''}`} key={would.from} style={{ left: `${((would.from + 0.5) / n) * 100}%`, top: `${mid - would.level * (mid - 2)}%` }}>
            <i />
            <span>
              with <San san={would.san} />
            </span>
          </div>
        )}
        {/* Each mark is tied to its move's column, also where it had to be moved along to make room. */}
        {marks.length > 0 && (
          <svg className="dsk-land-ties" aria-hidden>
            {marks.map((m, i) => {
              const v = side(m.index + 1)
              const top = ((v >= 0 ? mid - Math.max(1.2, Math.abs(v) * (mid - 2)) : mid) / 100) * height
              return <path key={m.index} d={`M${places[i].toFixed(1)},-7V-4L${(((m.index + 0.5) / Math.max(1, n)) * width).toFixed(1)},${(top - 2).toFixed(1)}`} />
            })}
          </svg>
        )}
        {marks.map((m, i) => (
          <button
            key={m.index}
            className={`dsk-land-mark ${m.open ? 'open' : ''} ${m.index === target ? 'on' : ''}`}
            style={{ left: places[i] }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onMark(m.index)}
            title={`Move ${Math.ceil((m.index + 1) / 2)}: ${m.open ? 'find a better move' : 'found'}`}
          >
            {m.open ? m.glyph : '!'}
          </button>
        ))}
        {n > 0 && (
          <div className={`dsk-land-now ${sweep === 'to' ? 'sweep' : ''}`} style={{ left: sweep === 'from' ? '0%' : `${(ply / n) * 100}%` }} aria-hidden>
            <span style={{ transform: `translateX(${ply / n > 0.94 ? -100 : ply / n < 0.06 ? 0 : -50}%)` }}>{ply === 0 ? 'start' : `move ${moveNo}`}</span>
          </div>
        )}
      </div>
    </section>
  )
}

/** A game's landscape in its line of the list: the same columns, small. */
function MiniBars({ wins, mineWhite, first }: { wins: number[] | null; mineWhite: boolean; first?: boolean }) {
  if (!wins || wins.length < 2) return <span className="dsk-mini none" aria-hidden />
  const n = wins.length - 1
  return (
    <svg className={`dsk-mini ${first ? 'first' : ''}`} viewBox={`0 0 ${n} 100`} preserveAspectRatio="none" aria-hidden>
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
function RatingTrace({ points, from, since, sinceLabel }: { points: Point[]; from: number; since: number | null; sinceLabel: string }) {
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
    <div className="dsk-trace">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Rating over the last thirty days, between ${low} and ${high}`}>
        <path d={path} className="was" />
        {cut !== null && (
          <>
            <clipPath id="dsk-since">
              <rect x={cut} y={0} width={W - cut} height={H} />
            </clipPath>
            <path d={path} className="since" clipPath="url(#dsk-since)" />
            <line className="tick" x1={cut} x2={cut} y1={0} y2={H} />
          </>
        )}
      </svg>
      {cut !== null && (
        <span className="dsk-trace-since" style={{ left: `${(cut / W) * 100}%` }}>
          {sinceLabel}
        </span>
      )}
      <span className="dsk-trace-high">{high}</span>
      <span className="dsk-trace-low">{low}</span>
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
