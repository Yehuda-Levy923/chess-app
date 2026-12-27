import { Activity, memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ChessComGame } from '../chesscom/api'
import { reviewBatch, type BatchProgress } from '../review/batch'
import { getEngine } from '../stockfish/shared'
import type { ReviewedGame } from '../insights/engineStats'
import type { GameFacts, Side } from '../insights/facts'
import { applyFilter } from '../insights/stats'
import { againstTitled } from '../insights/titles'
import { derived } from './derived'
import { EngineInsights } from './EngineInsights'
import { GamesDrawer, type Drill } from './GamesDrawer'
import { InsightsActivity } from './InsightsActivity'
import { InsightsClock } from './InsightsClock'
import { InsightsOpenings } from './InsightsOpenings'
import { InsightsResults } from './InsightsResults'
import { InsightsGeography } from './InsightsGeography'
import { InsightsMoves } from './InsightsMoves'
import { InsightsSkills } from './InsightsSkills'
import { InsightsKpis, InsightsSummary } from './InsightsSummary'
import { InsightsTactics } from './InsightsTactics'
import { ChoiceRow, colourOptions } from './ChoiceRow'
import { useTitles } from './useTitles'
import { useHistory } from './history'
import { ImportReviews } from './ImportReviews'
import { notForBoard } from './keys'
import { PageVisible, usePageVisible } from './pageVisible'
import './InsightsScreen.css'

type Props = { username: string; onOpen: (game: ChessComGame, ply?: number) => void }

type Tab = 'summary' | 'skills' | 'openings' | 'results' | 'moves' | 'tactics' | 'clock' | 'activity' | 'geography' | 'engine'

/** Sections that work from every game first, then the ones that need engine reviews. */
const GROUPS: { name: string | null; tabs: { id: Tab; name: string }[] }[] = [
  {
    name: null,
    tabs: [
      { id: 'summary', name: 'Summary' },
      { id: 'openings', name: 'Openings' },
      { id: 'results', name: 'Results' },
      { id: 'clock', name: 'Clock' },
      { id: 'activity', name: 'Activity' },
      { id: 'geography', name: 'Geography' },
    ],
  },
  {
    name: 'Engine reviews',
    tabs: [
      { id: 'engine', name: 'Accuracy' },
      { id: 'skills', name: 'Skills' },
      { id: 'moves', name: 'Moves' },
      { id: 'tactics', name: 'Tactics' },
    ],
  },
]

const TABS = GROUPS.flatMap((g) => g.tabs)

const DAY = 86400

/** Batch reviews use the app's default depth, which is also what calibration runs used. */
const BATCH_DEPTH = 16

const PERIODS = [
  { id: 'all', name: 'All time', days: null },
  { id: '365', name: 'Last 12 months', days: 365 },
  { id: '90', name: 'Last 3 months', days: 90 },
  { id: '30', name: 'Last 30 days', days: 30 },
] as const

type PeriodId = (typeof PERIODS)[number]['id']
type Opponents = 'all' | 'titled'

/** The games one filter shows, worked out once per filter and kept while the history stays the same. */
type FilteredView = { shown: GameFacts[]; reviewed: ReviewedGame[]; unreviewed: ChessComGame[] }

// Sections re-render only when their own inputs change, so a running batch or
// an open drawer doesn't redraw them.
const Summary = memo(InsightsSummary)
const Kpis = memo(InsightsKpis)
const Openings = memo(InsightsOpenings)
const Results = memo(InsightsResults)
const Clock = memo(InsightsClock)
const ActivitySection = memo(InsightsActivity)
const Geography = memo(InsightsGeography)
const Accuracy = memo(EngineInsights)
const Skills = memo(InsightsSkills)
const Moves = memo(InsightsMoves)
const Tactics = memo(InsightsTactics)
const Import = memo(ImportReviews)

export function InsightsScreen({ username, onOpen }: Props) {
  // The history is loaded once for the whole app; this screen only filters and draws it.
  const { games, facts, summaries, progress, error, byUuid, summaryById, refreshSummaries: refreshReviewed } = useHistory()
  const pageVisible = usePageVisible()
  // Tab and filters are remembered between visits; a bad stored value just means the defaults.
  const saved = useMemo(() => readSaved(), [])
  const [tab, setTab] = useState<Tab>(TABS.some((t) => t.id === saved.tab) ? (saved.tab as Tab) : 'summary')
  const [drill, setDrill] = useState<Drill | null>(null)
  const [openingFocus, setOpeningFocus] = useState<string | null>(null)
  const [timeClass, setTimeClass] = useState<string>(saved.timeClass ?? 'all')
  const [side, setSide] = useState<Side | 'both'>(saved.side ?? 'both')
  const [period, setPeriod] = useState<PeriodId>(PERIODS.some((p) => p.id === saved.period) ? (saved.period as PeriodId) : 'all')
  const [opponents, setOpponents] = useState<Opponents>(saved.opponents === 'titled' ? 'titled' : 'all')
  const { titles, failed: titlesFailed } = useTitles()
  useEffect(() => {
    try {
      localStorage.setItem('insights', JSON.stringify({ tab, timeClass, side, period, opponents }))
    } catch {
      // ignore
    }
  }, [tab, timeClass, side, period, opponents])

  const [batch, setBatch] = useState<{ progress: BatchProgress; ctrl: AbortController } | null>(null)
  // Leaving the screen stops the batch; finished games stay cached.
  const batchCtrl = useRef<AbortController | null>(null)
  useEffect(() => () => batchCtrl.current?.abort(), [])

  const closeDrill = useCallback(() => setDrill(null), [])

  const timeClasses = useMemo(() => {
    const counts = new Map<string, number>()
    for (const g of facts ?? []) counts.set(g.timeClass, (counts.get(g.timeClass) ?? 0) + 1)
    return [...counts].sort((a, b) => b[1] - a[1])
  }, [facts])

  // The filter row answers on the click's own frame; the sections catch up
  // with the deferred copy, in the background, while the old numbers dim.
  const filterKey = `${timeClass}|${side}|${period}|${opponents}`
  const shownKey = useDeferredValue(filterKey)
  const pending = shownKey !== filterKey
  // Likewise a section: the index marks it at once, and a section opened for the first time draws after that frame.
  // It also opens with no section drawn, so arriving here from another page paints first.
  const shownTab = useDeferredValue<Tab | null>(tab, null)
  const [shownClass, shownSide, shownPeriod, shownOpponents] = shownKey.split('|') as [string, Side | 'both', PeriodId, Opponents]
  const periodDays = PERIODS.find((p) => p.id === shownPeriod)!.days

  // One entry per filter tried, so going back to a filter finds the same arrays
  // and every section's cached numbers with them.
  const views = useMemo(() => new Map<string, FilteredView>(), [facts, games, summaryById, byUuid, titles])
  const view = useMemo((): FilteredView | null => {
    if (!facts || !games) return null
    let v = views.get(shownKey)
    if (!v) {
      const matching = applyFilter(facts, { timeClass: shownClass, side: shownSide, since: periodDays === null ? null : Math.floor(Date.now() / 1000) - periodDays * DAY })
      // Until the titled lists are read there is nobody to narrow to.
      const shown = shownOpponents === 'titled' ? againstTitled(matching, titles ?? new Map()) : matching
      // Reviewed games in the filter, so engine stats follow the filters too.
      const reviewed = shown.flatMap((f) => {
        const summary = summaryById.get(f.id)
        return summary ? [{ summary, facts: f, chessComAccuracy: byUuid.get(f.id)?.accuracies?.[f.side] ?? null }] : []
      })
      // Games in the filter with no review yet, newest first.
      const ids = new Set(shown.map((g) => g.id))
      const unreviewed = games.filter((g) => ids.has(g.uuid) && !summaryById.has(g.uuid))
      v = { shown, reviewed, unreviewed }
      views.set(shownKey, v)
    }
    return v
  }, [views, shownKey, facts, games, summaryById, byUuid, shownClass, shownSide, periodDays, shownOpponents, titles])

  // What a section sees when it looks past the period: every game, or every game against a titled player.
  const history = useMemo(() => (facts && shownOpponents === 'titled' ? againstTitled(facts, titles ?? new Map()) : facts), [facts, shownOpponents, titles])

  const ratingClass = shownClass === 'all' ? (timeClasses[0]?.[0] ?? 'blitz') : shownClass
  const clockGames = view && (shownClass === 'all' ? derived(view.shown, `class:${ratingClass}`, () => view.shown.filter((g) => g.timeClass === ratingClass)) : view.shown)

  const unreviewed = view?.unreviewed
  const startBatch = useCallback(
    (n: number) => {
      const candidates = (unreviewed ?? []).slice(0, n)
      const ctrl = new AbortController()
      batchCtrl.current = ctrl
      setBatch({ progress: { done: 0, total: candidates.length, current: null, positions: null, engineRuns: 0 }, ctrl })
      reviewBatch(candidates, BATCH_DEPTH, getEngine(), (progress) => setBatch((b) => (b && b.ctrl === ctrl ? { ...b, progress } : b)), ctrl.signal)
        .catch((e) => console.error(e))
        .finally(() => {
          setBatch((b) => (b && b.ctrl === ctrl ? null : b))
          refreshReviewed()
        })
    },
    [unreviewed, refreshReviewed],
  )
  const stopBatch = useCallback(() => batchCtrl.current?.abort(), [])

  // Only the section in view is drawn with the current filter. A section opened
  // before stays mounted, hidden, with what it last drew, so going back to it
  // costs nothing, and sections nobody is looking at never take the main thread
  // from a click.
  const kept = useRef<Partial<Record<Tab, ReactNode>>>({})

  const panelRef = useRef<HTMLElement>(null)
  const openTab = useCallback((t: Tab) => {
    setOpeningFocus(null)
    setTab(t)
    // Scrolled down past the bar: start the new section at its top.
    const panel = panelRef.current
    if (panel && panel.getBoundingClientRect().top < 0) panel.scrollIntoView({ block: 'start' })
  }, [])
  const openOpening = useCallback((family: string) => {
    setOpeningFocus(family)
    setTab('openings')
  }, [])

  // [ and ] step through the sections, while this page is in view and nothing covers it.
  useEffect(() => {
    if (!pageVisible) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== '[' && e.key !== ']') || notForBoard(e) || document.querySelector('.sheet')) return
      e.preventDefault()
      const i = TABS.findIndex((t) => t.id === tab)
      openTab(TABS[(i + (e.key === ']' ? 1 : TABS.length - 1)) % TABS.length].id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pageVisible, tab, openTab])

  if (error && !games) {
    return (
      <main className="insights-status">
        <p>{error}</p>
      </main>
    )
  }

  if (!facts || !history || !view || !clockGames) {
    return (
      <main className="insights-status">
        <h1>{username}</h1>
        <p className="dim">
          {games ? (
            <>
              Reading <span className="num">{games.length.toLocaleString()}</span> games
            </>
          ) : progress ? (
            <>
              Fetching month <span className="num">{progress[0]}</span> of <span className="num">{progress[1]}</span> from chess.com
            </>
          ) : (
            'Asking chess.com for the game archive'
          )}
        </p>
        <div className="progress">
          <div style={{ width: progress ? `${(progress[0] / progress[1]) * 100}%` : '0%' }} />
        </div>
      </main>
    )
  }

  const sections: Record<Tab, ReactNode> = {
    summary: <Summary games={view.shown} history={history} ratingClass={ratingClass} reviewed={view.reviewed} onDrill={setDrill} />,
    openings: (
      <Openings key={openingFocus ?? ''} games={view.shown} filterSide={shownSide === 'both' ? null : shownSide} onDrill={setDrill} focus={openingFocus} summaries={summaryById} />
    ),
    results: <Results games={view.shown} reviewed={view.reviewed} titles={titles} titlesFailed={titlesFailed} onDrill={setDrill} />,
    clock: <Clock games={clockGames} timeClass={ratingClass} onDrill={setDrill} />,
    activity: <ActivitySection games={view.shown} onDrill={setDrill} />,
    geography: <Geography games={view.shown} history={facts} onDrill={setDrill} />,
    engine: (
      <>
        <Accuracy
          games={view.reviewed}
          totalGames={view.shown.length}
          unreviewed={view.unreviewed}
          batch={batch?.progress ?? null}
          onBatch={startBatch}
          onStop={stopBatch}
          history={history}
          onDrill={setDrill}
          onOpening={openOpening}
        />
        <Import hasReviews={summaries.length > 0} onImported={refreshReviewed} />
      </>
    ),
    skills: <Skills games={view.reviewed} onDrill={setDrill} />,
    moves: <Moves games={view.reviewed} onDrill={setDrill} />,
    tactics: <Tactics games={view.reviewed} onDrill={setDrill} />,
  }
  if (shownTab && view.shown.length > 0) kept.current[shownTab] = sections[shownTab]

  return (
    <main className="insights">
      <header className="insights-head">
        <h1 className="page-title">Insights</h1>
        {/* Rows of choices rather than dropdowns: every option is in view, and the
            colour is picked by its king, in the player's own piece set. */}
        <div className="insights-filters">
          <ChoiceRow
            label="Time control"
            value={timeClass}
            onChange={setTimeClass}
            options={[['all', facts.length] as [string, number], ...timeClasses].map(([tc, n]) => ({ id: tc, label: tc === 'all' ? 'All' : capitalise(tc), title: `${n.toLocaleString()} games` }))}
          />
          <ChoiceRow<Side | 'both'> label="Playing" value={side} onChange={setSide} options={colourOptions('both')} />
          <ChoiceRow label="Period" value={period} onChange={setPeriod} options={PERIODS.map((p) => ({ id: p.id, label: p.name.replace('Last ', '') }))} />
          <ChoiceRow<Opponents>
            label="Opponents"
            value={opponents}
            onChange={setOpponents}
            options={[
              { id: 'all', label: 'Anyone', title: 'Games against any opponent' },
              { id: 'titled', label: 'Titled', title: 'Only games against players who hold a title now: GM, IM, FM, NM, CM and the women’s titles' },
            ]}
          />
        </div>
      </header>

      {view.shown.length > 0 && (
        <div className={`insights-strip ${pending ? 'insights-pending' : ''}`}>
          <Kpis games={view.shown} history={history} periodDays={periodDays} ratingClass={ratingClass} onDrill={setDrill} />
        </div>
      )}

      <section className="insights-panel" ref={panelRef}>
        <nav className="tabs insights-index" role="tablist" aria-label="Sections">
          {GROUPS.map((g) => (
            <div key={g.name ?? 'games'} className="insights-index-group" role="presentation">
              {g.name && (
                <span className="insights-index-name" title={`${view.reviewed.length.toLocaleString()} of the ${view.shown.length.toLocaleString()} games in this filter are reviewed`}>
                  {g.name}
                </span>
              )}
              {g.tabs.map((t) => (
                <button
                  key={t.id}
                  role="tab"
                  data-section={t.id}
                  aria-selected={tab === t.id}
                  className={tab === t.id ? 'on' : ''}
                  title={`${t.name} ([ and ] step through the sections)`}
                  aria-keyshortcuts="[ ]"
                  onClick={() => openTab(t.id)}
                >
                  {t.name}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className={`insights-body ${pending || shownTab !== tab ? 'insights-pending' : ''}`}>
          {view.shown.length === 0 ? (
            <p className="dim">
              {shownOpponents !== 'titled' || titles
                ? 'No games match these filters.'
                : titlesFailed
                  ? 'chess.com’s lists of titled players couldn’t be read. Try again in a minute.'
                  : 'Reading chess.com’s lists of titled players'}
            </p>
          ) : (
            TABS.filter((t) => kept.current[t.id] !== undefined).map((t) => (
              <Activity key={t.id} mode={shownTab === t.id ? 'visible' : 'hidden'}>
                {/* Boards check this before measuring, and a hidden section's board can't be measured. */}
                <PageVisible.Provider value={pageVisible && shownTab === t.id}>{kept.current[t.id]}</PageVisible.Provider>
              </Activity>
            ))
          )}
        </div>
      </section>
      {drill && <GamesDrawer {...drill} lookup={(id) => byUuid.get(id)} onOpen={onOpen} onClose={closeDrill} />}
    </main>
  )
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function readSaved(): { tab?: string; timeClass?: string; side?: Side | 'both'; period?: string; opponents?: string } {
  try {
    return JSON.parse(localStorage.getItem('insights') ?? '{}')
  } catch {
    return {}
  }
}
