import { Chess } from 'chess.js'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { getEngine } from '../stockfish/shared'
import { pieceSetById, themeColor, useAppearance, type PieceCode } from './appearance'
import { emptyLine, fenAt, isPromotion, moveLabel, outcome, play, playUci, START_FEN, toPgn, type Line, type Outcome } from './boardLine'
import { BOTS, botById } from './bots'
import { ChessClock } from './ChessClock'
import { GameBoard } from './GameBoard'
import { captures } from './gameInfo'
import { SCORE_TEXT, type Result } from './gameText'
import { IconFlip } from './icons'
import { notForBoard, onScreen, useBoardKeys } from './keys'
import { checkSquare, PromotionPicker, useClickMove } from './LineMoves'
import { localReviewGame, type LocalGame } from './localGame'
import { San } from './notation'
import { usePageVisible } from './pageVisible'
import { PlayerBar } from './PlayerBar'
import { playMove } from './sound'
import { useReviewWhilePlaying } from './useReviewWhilePlaying'
import './PlayScreen.css'

type Side = 'white' | 'black'
type Choice = Side | 'random'

type Game = {
  line: Line
  me: Side
  botId: string
  ended: Outcome | null
  resigned: boolean
  /** Seconds each move took, by ply */
  spent: number[]
  /** Seconds the move in progress had already taken when the game was last put down: resigned, or the page left */
  carried?: number
  /** Whether the result is already in the record against this opponent */
  scored: boolean
}

/** A finished game on the crosstable. Games from before they were kept have only their result. */
type Played = { r: Result; pgn?: string; white?: string; black?: string; me?: Side; at?: number; moves?: number }

/** The games against each opponent, in the order they were played. */
type BotRecord = { [botId: string]: Played[] }

/** How many cells a row of the crosstable has, in two lines; older games are counted in the points only. */
const ROW_CELLS = 16
/** How many games are kept against each opponent. */
const KEPT_GAMES = 48

function remembered(key: string, fallback: string) {
  try {
    return localStorage.getItem(key) ?? fallback
  } catch {
    return fallback
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // ignore
  }
}

function savedGame(): Game | null {
  try {
    const g = JSON.parse(remembered('playGame', 'null')) as Game | null
    return g && Array.isArray(g.line?.moves) && Array.isArray(g.spent) ? g : null
  } catch {
    return null
  }
}

function savedRecord(): BotRecord {
  try {
    const games = JSON.parse(remembered('playResults', 'null')) as { [botId: string]: (Played | Result)[] } | null
    // For a short while only the results were kept, as plain words.
    if (games) return Object.fromEntries(Object.entries(games).map(([id, row]) => [id, row.map((g) => (typeof g === 'string' ? { r: g } : g))]))
    // Before the crosstable only the counts were kept, so their order is not known: wins, draws, losses.
    const counts = JSON.parse(remembered('playRecord', '{}')) as { [botId: string]: [number, number, number] }
    return Object.fromEntries(
      Object.entries(counts).map(([id, [won, drawn, lost]]) => [
        id,
        [...Array<Result>(won).fill('won'), ...Array<Result>(drawn).fill('drawn'), ...Array<Result>(lost).fill('lost')].map((r) => ({ r })),
      ]),
    )
  } catch {
    return {}
  }
}

const pointsOf = (games: Played[]) => games.reduce((s, g) => s + (g.r === 'won' ? 1 : g.r === 'drawn' ? 0.5 : 0), 0)

const DAY_MONTH = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' })

/** What a cell of the crosstable says when pointed at. */
function playedTitle(g: Played): string {
  const result = g.r === 'won' ? 'Won' : g.r === 'drawn' ? 'Drawn' : 'Lost'
  if (!g.pgn) return `${result}, before games were kept`
  return `${result}${g.moves ? ` in ${g.moves} ${g.moves === 1 ? 'move' : 'moves'}` : ''}${g.at ? `, ${DAY_MONTH.format(g.at)}` : ''}. Open its review`
}

/** How long a move took, as it is noted beside the move: tenths under ten seconds, then seconds, then minutes. */
function took(seconds: number | undefined): string {
  if (seconds === undefined) return ''
  if (seconds < 10) return `${seconds.toFixed(1)}s`
  if (seconds < 60) return `${Math.round(seconds)}s`
  return `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`
}

/** 1.5 as it is written on a crosstable: 1½. */
const pointsText = (p: number) => `${Math.floor(p) || (p % 1 ? '' : '0')}${p % 1 ? '½' : ''}`

/** The lowest opponent not beaten yet: the next rung of the ladder. */
const nextToBeat = (record: BotRecord) => BOTS.find((b) => !(record[b.id] ?? []).some((g) => g.r === 'won')) ?? null

const sideAtPly = (line: Line, i: number): Side => (moveLabel(line.start, i).white ? 'white' : 'black')

const resultFor = (o: Outcome, me: Side): Result => (o.winner === null ? 'drawn' : o.winner === me ? 'won' : 'lost')

type Props = {
  username: string
  /** The review depth from Settings */
  depth: number
  /** A position to start from, sent over from the analysis board */
  seed: { fen: string; key: number } | null
  onAnalyse: (pgn: string) => void
  /** Opens the finished game's review, with the positions searched while it was played */
  onReview: (game: LocalGame) => void
}

/** Play the computer: pick an opponent by its piece, pick a side, play, take back, ask for a hint. */
export function PlayScreen({ username, depth, seed, onAnalyse, onReview }: Props) {
  const { appearance } = useAppearance()
  const set = pieceSetById(appearance.pieces)
  const [record, setRecord] = useState<BotRecord>(savedRecord)
  // With no opponent chosen before, the one to beat next.
  const [botId, setBotId] = useState(() => remembered('playBot', '') || (nextToBeat(record)?.id ?? 'king'))
  const [choice, setChoice] = useState<Choice>(() => remembered('playSide', 'white') as Choice)
  const [startFen, setStartFen] = useState(START_FEN)
  const [game, setGame] = useState<Game | null>(savedGame)
  const [thinking, setThinking] = useState(false)
  // A hint comes in two steps: first the piece to move, then the move itself.
  const [hint, setHint] = useState<{ fen: string; uci: string; shown: 'piece' | 'move' } | null>(null)
  const [hinting, setHinting] = useState(false)
  const [pending, setPending] = useState<{ from: string; to: string } | null>(null)
  const [flipped, setFlipped] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // An earlier move being looked at; null is the game as it stands.
  const [view, setView] = useState<number | null>(null)
  // Bumped whenever the position changes under a pending bot reply, so a stale reply is dropped.
  const turnToken = useRef(0)
  // When the move now being thought about started.
  const turnStart = useRef(performance.now())
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!seed) return
    setStartFen(seed.fen)
    setGame(null)
  }, [seed])

  // The game is there again after a reload, where it was left.
  useEffect(() => remember('playGame', JSON.stringify(game)), [game])
  // So is the time already spent on the move in progress.
  useEffect(() => {
    if (!game || game.ended) return
    const keep = () => remember('playGame', JSON.stringify({ ...game, carried: tookSoFar(game) }))
    window.addEventListener('pagehide', keep)
    return () => window.removeEventListener('pagehide', keep)
  }, [game])

  const ply = game?.line.ply ?? 0
  useEffect(() => {
    turnStart.current = performance.now()
    setView(null)
  }, [ply, game?.botId, game?.me])

  // Whether the game is in view. The clock counts only then: time spent on another page, or with the
  // window hidden, is nobody's thinking time.
  const watching = useRef(true)
  const tookSoFar = (g: Game) => (g.carried ?? 0) + (watching.current ? (performance.now() - turnStart.current) / 1000 : 0)

  const bot = botById(game?.botId ?? botId)
  const liveFen = game ? fenAt(game.line) : startFen
  const shownPly = game ? (view ?? game.line.ply) : 0
  const fen = game ? fenAt(game.line, shownPly) : startFen
  const turn: Side = liveFen.split(' ')[1] === 'w' ? 'white' : 'black'
  const live = game && !game.ended
  const myTurn = !!live && turn === game.me && !thinking && view === null

  // The review runs on your move and after the game, never while the engine is
  // wanted for the computer's move or a hint, nor while another page is showing.
  const visible = usePageVisible()
  const [windowShown, setWindowShown] = useState(() => !document.hidden)
  useEffect(() => {
    const onChange = () => setWindowShown(!document.hidden)
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [])
  const inView = visible && windowShown
  useEffect(() => {
    if (inView) {
      // Picked up again: the move goes on from what it had taken when it was put down.
      watching.current = true
      turnStart.current = performance.now()
      return
    }
    setGame((g) => (g && !g.ended ? { ...g, carried: tookSoFar(g) } : g))
    watching.current = false
  }, [inView])
  const positions = game ? [game.line.start, ...game.line.moves.slice(0, game.line.ply).map((m) => m.fen)] : []
  const searched = useReviewWhilePlaying(positions, depth, visible && ((!!live && turn === game.me && !thinking) || !!game?.ended) && !hinting)
  const unsearched = positions.filter((f) => !searched.has(f)).length

  const changeRecord = useCallback((id: string, result: Result, by: 1 | -1, played?: Played) => {
    setRecord((r) => {
      const row = [...(r[id] ?? [])]
      // Taking a result back out removes the latest game that ended that way.
      if (by === 1) row.push(played ?? { r: result })
      else {
        const last = row.map((g) => g.r).lastIndexOf(result)
        if (last >= 0) row.splice(last, 1)
      }
      const next = { ...r, [id]: row.slice(-KEPT_GAMES) }
      remember('playResults', JSON.stringify(next))
      return next
    })
  }, [])

  // A finished game goes into the record against that opponent, once.
  useEffect(() => {
    if (!game?.ended || game.scored || game.line.ply === 0) return
    const h = pgnHeaders(game, you, botById(game.botId).name)
    const r = resultFor(game.ended, game.me)
    changeRecord(game.botId, r, 1, { r, pgn: toPgn(game.line, h), white: h.White, black: h.Black, me: game.me, at: Date.now(), moves: Math.ceil(game.line.ply / 2) })
    setGame({ ...game, scored: true })
  }, [game, changeRecord])

  /** The game going again from a finished one: its result comes back out of the record. */
  const reopened = (g: Game): Game => {
    if (g.ended && g.scored) changeRecord(g.botId, resultFor(g.ended, g.me), -1)
    return { ...g, ended: null, resigned: false, scored: false }
  }

  const start = () => {
    const me: Side = choice === 'random' ? (Math.random() < 0.5 ? 'white' : 'black') : choice
    turnToken.current++
    setHint(null)
    setError(null)
    setFlipped(false)
    getEngine().newGame().catch(() => undefined)
    setGame({ line: emptyLine(startFen), me, botId, ended: null, resigned: false, spent: [], scored: false })
  }

  const finishIfOver = (line: Line): Outcome | null => outcome(fenAt(line), [line.start, ...line.moves.slice(0, line.ply).map((m) => m.fen)])

  // The computer's move, whenever it is its turn.
  useEffect(() => {
    if (!game || game.ended || turn === game.me) return
    const token = ++turnToken.current
    setThinking(true)
    const at = fenAt(game.line)
    getEngine()
      .bestMove(at, botById(game.botId).strength)
      .then((uci) => {
        if (token !== turnToken.current) return
        const took = tookSoFar(game)
        setGame((g) => {
          if (!g || g.ended || fenAt(g.line) !== at) return g
          const line = playUci(g.line, uci)
          if (!line) return g
          playMove(line.moves[line.ply - 1].san)
          return { ...g, line, spent: [...g.spent, took], carried: 0, ended: finishIfOver(line) }
        })
      })
      .catch((e) => token === turnToken.current && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => token === turnToken.current && setThinking(false))
  }, [game, turn])

  const move = (from: string, to: string, promotion?: string) => {
    if (!game || !myTurn) return false
    const line = play(game.line, { from, to, promotion })
    if (!line) return false
    playMove(line.moves[line.ply - 1].san)
    setHint(null)
    setGame({ ...game, line, spent: [...game.spent, tookSoFar(game)], carried: 0, ended: finishIfOver(line) })
    return true
  }

  const tryMove = (from: string, to: string) => {
    if (!myTurn) return false
    if (isPromotion(fen, from, to)) {
      // Only offer the choice for a move that is otherwise legal.
      if (!play(game!.line, { from, to, promotion: 'q' })) return false
      setPending({ from, to })
      return false
    }
    return move(from, to)
  }
  const onDrop = ({ sourceSquare, targetSquare }: { sourceSquare: string; targetSquare: string | null }) => !!targetSquare && tryMove(sourceSquare, targetSquare)
  const click = useClickMove(fen, myTurn, tryMove)

  /** Back to the last position where it was your move, before the move you made from it. A resignation is simply withdrawn. */
  const takeBack = () => {
    if (!game) return
    if (game.resigned) {
      // The clock picks the move up where the resignation stopped it.
      turnStart.current = performance.now()
      return setGame(reopened(game))
    }
    if (game.line.ply === 0) return
    let to = game.line.ply - 1
    while (to > 0 && sideAtPly(game.line, to) !== game.me) to--
    if (sideAtPly(game.line, to) !== game.me) return
    turnToken.current++
    setThinking(false)
    setHint(null)
    setGame({ ...reopened(game), line: { ...game.line, moves: game.line.moves.slice(0, to), ply: to }, spent: game.spent.slice(0, to), carried: 0 })
  }

  const askHint = () => {
    if (!myTurn || hinting) return
    if (hint?.fen === fen && hint.shown === 'piece') return setHint({ ...hint, shown: 'move' })
    const at = fen
    setHinting(true)
    getEngine()
      .analyse(at, 14, 900)
      .then((a) => {
        if (a.lines[0]?.pv[0]) setHint({ fen: at, uci: a.lines[0].pv[0], shown: 'piece' })
      })
      .catch(() => undefined)
      .finally(() => setHinting(false))
  }

  const resign = () =>
    game && !game.ended && setGame({ ...game, carried: tookSoFar(game), ended: { winner: game.me === 'white' ? 'black' : 'white', reason: 'resignation' }, resigned: true })

  // Read through a ref so the listener isn't rebound on every render.
  const keys = useRef({ takeBack, askHint })
  keys.current = { takeBack, askHint }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!onScreen(rootRef.current)) return
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
        e.preventDefault()
        keys.current.takeBack()
      } else if (!notForBoard(e) && e.key.toLowerCase() === 'h') {
        e.preventDefault()
        keys.current.askHint()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const look = (p: number) => game && setView(p >= game.line.ply ? null : Math.max(0, p))
  useBoardKeys(rootRef, game ? { back: () => look(shownPly - 1), forward: () => look(shownPly + 1), first: () => look(0), last: () => look(game.line.ply) } : null)

  const me = game?.me ?? (choice === 'black' ? 'black' : 'white')
  const orientation: Side = flipped ? (me === 'white' ? 'black' : 'white') : me
  const shownMove = game && shownPly > 0 ? game.line.moves[shownPly - 1].uci : null
  const lastMove = shownMove ? ([shownMove.slice(0, 2), shownMove.slice(2, 4)] as [string, string]) : null
  const board = useMemo(() => ({ taken: captures(fen), inCheck: new Chess(fen).inCheck() }), [fen])

  const you = username || 'You'
  const top = orientation === 'white' ? 'black' : 'white'
  const botPiece = (b: typeof bot, color: 'w' | 'b') => <img className="bot-piece" src={set.src(`${color}${b.piece}` as PieceCode)} alt="" crossOrigin={set.crossOrigin ? 'anonymous' : undefined} draggable={false} />
  const nameOf = (s: Side) =>
    s === me ? (
      you
    ) : (
      <>
        {botPiece(bot, s === 'white' ? 'w' : 'b')}
        {bot.name} <span className="dim">{bot.level}</span>
      </>
    )

  const hintShown = hint?.fen === fen ? hint : null
  /** A game from the crosstable, opened as a review. */
  const openPlayed = (g: Played) => g.pgn && onReview({ game: localReviewGame(g.pgn, g.white ?? 'White', g.black ?? 'Black'), me: g.me ?? 'white', searched: new Map() })
  const toBeat = nextToBeat(record)
  const status = !game
    ? null
    : game.ended
      ? endLine(game.ended, game.me, bot.name)
      : error
        ? error
        : view !== null
          ? `Looking back at move ${moveLabel(game.line.start, Math.max(0, shownPly - 1)).no}`
          : thinking
            ? `${bot.name} is thinking`
            : turn === game.me
              ? board.inCheck
                ? 'Check. Your move'
                : 'Your move'
              : `${bot.name} to move`

  return (
    <div className="play" ref={rootRef}>
      <div className="board-col">
        <PlayerBar side={top} name={nameOf(top)} taken={board.taken} />
        <div className="play-board">
          <GameBoard
            fen={fen}
            orientation={orientation}
            lastMove={lastMove}
            check={checkSquare(fen, board.inCheck)}
            hint={hintShown?.shown === 'piece' ? hintShown.uci.slice(0, 2) : null}
            arrows={hintShown?.shown === 'move' ? [{ startSquare: hintShown.uci.slice(0, 2), endSquare: hintShown.uci.slice(2, 4), color: themeColor('--best-arrow') }] : []}
            allowDragging={myTurn}
            onPieceDrop={onDrop}
            selected={click.selected}
            targets={click.targets}
            onSquareClick={click.onSquareClick}
          />
          {pending && (
            <PromotionPicker
              color={turn === 'white' ? 'w' : 'b'}
              onPick={(p) => {
                move(pending.from, pending.to, p)
                setPending(null)
              }}
              onCancel={() => setPending(null)}
            />
          )}
        </div>
        <PlayerBar side={orientation} name={nameOf(orientation)} taken={board.taken} />
      </div>

      <aside className="panel play-panel">
        {!game ? (
          <div className="play-setup">
            <h1 className="sr-only">Play the computer</h1>
            {/* The opponents as a tournament crosstable, strongest at the top: a ruled cell for every game against each, in the order they were played, and the points. A cell opens its game. */}
            <div className="xtable" role="radiogroup" aria-label="Opponent">
              <div className="xhead" aria-hidden>
                <span>Opponent</span>
                <span>Your games</span>
                <span>Points</span>
              </div>
              {[...BOTS].reverse().map((b) => {
                const games = record[b.id] ?? []
                const shown = games.slice(-ROW_CELLS)
                const on = b.id === botId
                const next = b.id === toBeat?.id
                const said = games.length ? `${pointsText(pointsOf(games))} points from ${games.length} ${games.length === 1 ? 'game' : 'games'}` : 'Not played yet'
                return (
                  <div key={b.id} className={`xrow ${on ? 'on' : ''}`}>
                    <button
                      role="radio"
                      aria-checked={on}
                      className="xwho"
                      aria-label={`${b.name}, ${b.level}. ${said}${next ? '. Next to beat' : ''}`}
                      onClick={() => {
                        setBotId(b.id)
                        remember('playBot', b.id)
                      }}
                    >
                      {botPiece(b, me === 'white' ? 'b' : 'w')}
                      <span className="rung-who">
                        <span className="rung-name">{b.name}</span>
                        <span className="rung-level num">{b.level}</span>
                        {next && <span className="rung-next">next to beat</span>}
                      </span>
                    </button>
                    <div className="xcells num" role="group" aria-label={`Your games against the ${b.name}: ${said}`}>
                      {Array.from({ length: ROW_CELLS }, (_, i) => {
                        const g = shown[i]
                        // The cell the next game against the opponent to beat will be written in.
                        if (!g) return <span key={i} className={`xcell ${next && i === shown.length ? 'due' : ''}`} />
                        return (
                          <button key={i} className={`xcell ${g.r}`} disabled={!g.pgn} title={playedTitle(g)} onClick={() => openPlayed(g)}>
                            {SCORE_TEXT[g.r]}
                          </button>
                        )
                      })}
                    </div>
                    <span className="rung-points num">
                      {games.length > 0 && (
                        <>
                          {pointsText(pointsOf(games))}
                          <span className="rung-of">/{games.length}</span>
                        </>
                      )}
                    </span>
                  </div>
                )
              })}
            </div>
            <div className="side-row" role="radiogroup" aria-label="Your pieces">
              {(['white', 'random', 'black'] as Choice[]).map((c) => (
                <button
                  key={c}
                  role="radio"
                  aria-checked={c === choice}
                  className={`side ${c === choice ? 'on' : ''}`}
                  onClick={() => {
                    setChoice(c)
                    remember('playSide', c)
                  }}
                >
                  {c === 'random' ? (
                    <span className="side-split">
                      <img src={set.src('wK')} alt="" crossOrigin={set.crossOrigin ? 'anonymous' : undefined} draggable={false} />
                      <img src={set.src('bK')} alt="" crossOrigin={set.crossOrigin ? 'anonymous' : undefined} draggable={false} />
                    </span>
                  ) : (
                    <img src={set.src(c === 'white' ? 'wK' : 'bK')} alt="" crossOrigin={set.crossOrigin ? 'anonymous' : undefined} draggable={false} />
                  )}
                  <span>{c === 'random' ? 'Either' : c === 'white' ? 'White' : 'Black'}</span>
                </button>
              ))}
            </div>
            {startFen !== START_FEN && (
              <p className="play-from">
                From the analysis board's position.{' '}
                <button className="btn btn-quiet" onClick={() => setStartFen(START_FEN)}>
                  Start from the beginning instead
                </button>
              </p>
            )}
            <button className="btn btn-primary play-go" onClick={start}>
              Play the {botById(botId).name}
            </button>
          </div>
        ) : (
          <>
            <div className="panel-head play-head">
              <span className={`play-status ${game.ended ? 'over' : ''}`} aria-live="polite">
                {game.ended && <span className={`score ${resultFor(game.ended, game.me)}`}>{SCORE_TEXT[resultFor(game.ended, game.me)]}</span>}
                {status}
              </span>
              {view !== null && (
                <button className="btn btn-quiet play-return" onClick={() => setView(null)} title="Back to the game (End)" aria-keyshortcuts="End">
                  Back to the game
                </button>
              )}
              <button className="btn btn-icon btn-quiet" onClick={() => setFlipped((f) => !f)} title="Flip board" aria-label="Flip board">
                <IconFlip />
              </button>
            </div>
            <PlayClock game={game} running={game.ended ? null : turn} turnStart={turnStart} />
            <Scoresheet line={game.line} spent={game.spent} shownPly={shownPly} onPly={look} white={game.me === 'white' ? you : bot.name} black={game.me === 'black' ? you : bot.name} />
            <div className={`play-actions ${game.ended ? 'over' : ''}`}>
              {game.ended ? (
                <>
                  {game.line.ply > 0 && (
                    <button
                      className="btn btn-primary"
                      onClick={() => {
                        const h = pgnHeaders(game, you, bot.name)
                        onReview({ game: localReviewGame(toPgn(game.line, h), h.White, h.Black), me: game.me, searched })
                      }}
                    >
                      Review this game
                    </button>
                  )}
                  <button className="btn" onClick={() => onAnalyse(toPgn(game.line, pgnHeaders(game, you, bot.name)))}>
                    Analyse this game
                  </button>
                  <button className="btn" onClick={start}>
                    Rematch
                  </button>
                  <button className="btn btn-quiet" onClick={() => setGame(null)}>
                    New opponent
                  </button>
                  {(game.resigned || game.line.ply > 0) && (
                    <button className="btn btn-quiet" onClick={takeBack} title={`${game.resigned ? 'Play on' : 'Take back'} (Ctrl+Z)`} aria-keyshortcuts="Control+Z">
                      {game.resigned ? 'Play on instead' : 'Take back'}
                    </button>
                  )}
                  {game.line.ply > 0 && (
                    <p className="play-review-left">
                      {unsearched === 0 ? (
                        'The review is ready.'
                      ) : (
                        <>
                          <span className="num">{unsearched}</span> of <span className="num">{positions.length}</span> positions still to review
                        </>
                      )}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <button className="btn" onClick={takeBack} disabled={game.line.ply === 0} title="Take back (Ctrl+Z)" aria-keyshortcuts="Control+Z">
                    Take back
                  </button>
                  <button className="btn play-hint" onClick={askHint} disabled={!myTurn || hinting || hintShown?.shown === 'move'} title="Hint (H)" aria-keyshortcuts="H">
                    {hinting ? 'Looking' : hintShown?.shown === 'piece' ? 'Show the move' : 'Hint'}
                  </button>
                  <button className="btn btn-quiet" onClick={resign}>
                    Resign
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </aside>
    </div>
  )
}

type SheetProps = { line: Line; spent: number[]; shownPly: number; onPly: (ply: number) => void; white: string; black: string }

/**
 * The game as it is written on a scoresheet: a numbered line for each pair of
 * moves, White's and Black's, each with the time it took. The sheet is ruled
 * to its foot, as the paper one is before the game is over.
 */
function Scoresheet({ line, spent, shownPly, onPly, white, black }: SheetProps) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector('.current')?.scrollIntoView({ block: 'nearest' })
  }, [shownPly, line.ply])
  // A game set up with Black to move leaves White's first cell empty.
  const lead = moveLabel(line.start, 0).white ? 0 : 1
  const rows = Math.ceil((line.ply + lead) / 2)
  const cell = (i: number) =>
    i < 0 || i >= line.ply ? (
      <span />
    ) : (
      <button className={`gamesheet-move ${i + 1 === shownPly ? 'current' : ''}`} onClick={() => onPly(i + 1)}>
        <San san={line.moves[i].san} />
        <span className="gamesheet-took num">{took(spent[i])}</span>
      </button>
    )
  return (
    <div className="gamesheet">
      <div className="gamesheet-head">
        <span />
        <span>{white}</span>
        <span>{black}</span>
      </div>
      <div className="gamesheet-lines" ref={ref}>
        {Array.from({ length: rows }, (_, r) => (
          <div key={r} className="gamesheet-line">
            <span className="gamesheet-no num">{moveLabel(line.start, Math.max(0, r * 2 - lead)).no}</span>
            {cell(r * 2 - lead)}
            {cell(r * 2 - lead + 1)}
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * The clock for a game with no time limit: each face counts up the time that
 * side has used. It ticks on its own so the rest of the screen doesn't redraw.
 */
function PlayClock({ game, running, turnStart }: { game: Game; running: Side | null; turnStart: RefObject<number> }) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => tick((t) => t + 1), 250)
    return () => clearInterval(timer)
  }, [running])

  const face = (side: Side) => {
    const mine = game.spent.filter((_, i) => sideAtPly(game.line, i) === side)
    // A stopped clock still shows what the unfinished move had taken.
    const onMove = sideAtPly(game.line, game.line.ply) === side
    const thinkingFor = (onMove ? (game.carried ?? 0) : 0) + (running === side ? (performance.now() - turnStart.current) / 1000 : 0)
    return {
      seconds: mine.reduce((a, b) => a + b, 0) + thinkingFor,
      spent: mine.length ? mine[mine.length - 1] : null,
      flagged: false,
      info: (
        <>
          <span className={`player-swatch ${side}`} aria-hidden />
          time used
        </>
      ),
    }
  }
  return <ChessClock white={face('white')} black={face('black')} base={null} toMove={running} />
}

function endLine(o: Outcome, me: Side, bot: string): string {
  if (o.winner === null) return `Draw by ${o.reason}`
  const won = o.winner === me
  if (o.reason === 'resignation') return `You resigned. ${bot} wins`
  return won ? `Checkmate. You win` : `Checkmate. ${bot} wins`
}

function pgnHeaders(g: Game, you: string, bot: string): Record<string, string> {
  const result = !g.ended ? '*' : g.ended.winner === 'white' ? '1-0' : g.ended.winner === 'black' ? '0-1' : '1/2-1/2'
  return {
    Event: 'Against the computer',
    White: g.me === 'white' ? you : bot,
    Black: g.me === 'black' ? you : bot,
    Result: result,
  }
}
