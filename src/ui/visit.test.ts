import { describe, expect, it } from 'vitest'
import { visitNow } from './visit'

const HOUR = 3600 * 1000

describe('visits', () => {
  const monday = { latest: 100, rating: 1800 }
  const tuesday = { latest: 160, rating: 1815 }

  it('measures a return after a gap from what was last seen', () => {
    const first = visitNow(null, monday, 0)
    const back = visitNow(first, tuesday, 20 * HOUR)
    expect(back.base).toEqual(monday)
    expect(back.last).toEqual(tuesday)
  })

  it('keeps the same baseline for a reload during one visit', () => {
    const first = visitNow(null, monday, 0)
    const back = visitNow(first, tuesday, 20 * HOUR)
    const reload = visitNow(back, { latest: 170, rating: 1820 }, 21 * HOUR)
    expect(reload.base).toEqual(monday)
  })
})
