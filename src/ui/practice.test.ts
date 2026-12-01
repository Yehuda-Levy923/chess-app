import { describe, expect, it } from 'vitest'
import type { GameSummary } from '../review/summary'
import { practiceOrder, practicePool, withResult } from './practice'

// Label letters: b best, i inaccuracy, m mistake, M miss, x blunder.
const summary = (gameId: string, labels: string, firstColor: 'w' | 'b' = 'w'): GameSummary =>
  ({ gameId, labels, firstColor, firstPly: firstColor === 'w' ? 1 : 2, depth: 16 }) as GameSummary

describe('practicePool', () => {
  const games: Record<string, { side: 'white' | 'black'; endTime: number }> = {
    old: { side: 'white', endTime: 100 },
    new: { side: 'black', endTime: 200 },
  }
  const lookup = (id: string) => games[id] ?? null

  it('keeps only your mistakes, blunders and misses', () => {
    // White's moves are at even indexes: x (blunder), m (mistake), i (inaccuracy), M (miss).
    const pool = practicePool([summary('old', 'xbmbibMb')], lookup)
    expect(pool.map((p) => [p.index, p.label])).toEqual([
      [0, 'blunder'],
      [2, 'mistake'],
      [6, 'miss'],
    ])
    expect(pool[1].moveNumber).toBe(2)
  })

  it('reads your colour from the game, not the first mover', () => {
    const pool = practicePool([summary('new', 'bxbm')], lookup)
    expect(pool.map((p) => p.index)).toEqual([1, 3])
  })

  it('puts the newest game first and skips games outside the history', () => {
    const pool = practicePool([summary('old', 'x'), summary('new', 'bx'), summary('gone', 'x')], lookup)
    expect(pool.map((p) => p.gameId)).toEqual(['new', 'old'])
  })

  it('can be limited to some games', () => {
    const pool = practicePool([summary('old', 'x'), summary('new', 'bx')], lookup, new Set(['old']))
    expect(pool.map((p) => p.gameId)).toEqual(['old'])
  })
})

describe('practiceOrder', () => {
  it('puts unsolved puzzles first', () => {
    const pool = practicePool([summary('old', 'xbxbx')], () => ({ side: 'white', endTime: 1 }))
    const order = practiceOrder(pool, new Set(['old:0']))
    expect(order.map((p) => p.id)).toEqual(['old:2', 'old:4', 'old:0'])
  })
})

describe('practice progress', () => {
  const fresh = { again: [], next: null, form: [], played: 0, streak: 0, best: 0 }

  it('queues a missed position to come back and ends the streak', () => {
    const solved = withResult(withResult(fresh, 'a:1', true), 'a:2', true)
    const missed = withResult(solved, 'a:3', false)
    expect(missed.again).toEqual(['a:3'])
    expect(missed.streak).toBe(0)
    expect(missed.best).toBe(2)
    expect(missed.form).toEqual([true, true, false])
  })

  it('clears a position once it is solved first try, and moves a repeated miss to the back', () => {
    const waiting = { ...fresh, again: ['a:1', 'a:2'] }
    expect(withResult(waiting, 'a:1', true).again).toEqual(['a:2'])
    expect(withResult(waiting, 'a:1', false).again).toEqual(['a:2', 'a:1'])
  })
})
