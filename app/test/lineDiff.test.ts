import { describe, expect, it } from 'vitest'
import { lineDiff } from '../src/shared/lineDiff'

// specs/004-ask-tools, HAR-34: the change Ask proposes, shown line by line before it is applied
describe('lineDiff', () => {
  it('HAR-34: marks removed and added lines, keeping a little of what stayed around them', () => {
    const before = ['## Decisions', '- a', '- b', '- Pilot starts 17 March', '- c', '- d', '- e'].join('\n')
    const after = ['## Decisions', '- a', '- b', '- Pilot starts 24 March', '- c', '- d', '- e'].join('\n')
    expect(lineDiff(before, after)).toEqual([
      { kind: 'gap' },
      { kind: 'same', text: '- a' }, { kind: 'same', text: '- b' },
      { kind: 'removed', text: '- Pilot starts 17 March' }, { kind: 'added', text: '- Pilot starts 24 March' },
      { kind: 'same', text: '- c' }, { kind: 'same', text: '- d' },
      { kind: 'gap' },
    ])
  })
  it('HAR-34: a new file is all added', () => {
    expect(lineDiff(null, '# Title\nbody')).toEqual([{ kind: 'added', text: '# Title' }, { kind: 'added', text: 'body' }])
  })
})
