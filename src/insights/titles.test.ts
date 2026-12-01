import { describe, expect, it } from 'vitest'
import type { GameFacts } from './facts'
import { againstTitled, byTitle, mergeTitles } from './titles'

const g = (id: string, opponent: string) => ({ id, opponent }) as GameFacts

describe('titles', () => {
  it('keeps the higher title for a name on two lists, whatever the case', () => {
    const titles = mergeTitles([
      { title: 'WGM', players: ['Ann', 'cat'] },
      { title: 'IM', players: ['ann'] },
    ])
    expect(titles.get('ann')).toBe('IM')
    expect(titles.get('cat')).toBe('WGM')
  })

  it('groups games by the opponent’s title, by rank, skipping untitled opponents', () => {
    const titles = mergeTitles([
      { title: 'FM', players: ['bob'] },
      { title: 'GM', players: ['ann'] },
    ])
    const games = [g('1', 'Bob'), g('2', 'Ann'), g('3', 'nobody'), g('4', 'ANN')]
    expect(againstTitled(games, titles).map((x) => x.id)).toEqual(['1', '2', '4'])
    expect(byTitle(games, titles).map((r) => [r.title, r.games.map((x) => x.id)])).toEqual([
      ['GM', ['2', '4']],
      ['FM', ['1']],
    ])
  })
})
