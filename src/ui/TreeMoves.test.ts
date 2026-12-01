import { describe, expect, it } from 'vitest'
import type { Score } from '../review/types'
import { markFor } from './TreeMoves'

const cp = (n: number): Score => ({ kind: 'cp', cp: n })

describe('markFor', () => {
  it('marks nothing without both scores, or when little was given up', () => {
    expect(markFor(null, cp(0), true)).toBe('')
    expect(markFor(cp(0), null, true)).toBe('')
    expect(markFor(cp(30), cp(20), true)).toBe('')
  })

  it('reads the loss from the mover’s side', () => {
    // White throws away a level game; the same scores are a gift when Black was the one to move.
    expect(markFor(cp(0), cp(-500), true)).toBe('??')
    expect(markFor(cp(0), cp(-500), false)).toBe('')
    expect(markFor(cp(0), cp(500), false)).toBe('??')
  })

  it('grades a smaller loss as doubtful before it is a mistake', () => {
    const marks = [-40, -80, -120, -200, -400].map((after) => markFor(cp(0), cp(after), true))
    expect(marks.indexOf('?!')).toBeGreaterThanOrEqual(0)
    expect(marks.indexOf('?!')).toBeLessThan(marks.indexOf('?'))
    expect(marks.indexOf('?')).toBeLessThan(marks.indexOf('??'))
  })
})
