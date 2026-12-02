import { describe, expect, it } from 'vitest'
import { scoreNotes } from '../eval/notes/score'

const expectations = {
  facts: [['17 march', 'march 17'], ['€40,000', '40,000', '40k']],
  actions: [{ who: 'Giorgos', what: ['contract'] }, { who: 'Giulia', what: ['deck'] }],
  forbid: ['Rhodes'],
}
const notes = `## Launch date
- Moved to **March 17**.
## Budget
- 40k approved.
## Next steps
- **Giorgos:** send the pilot contract, by Friday
- **You:** book finance`

describe('scoreNotes', () => {
  it('LLM-23: counts facts found anywhere, ignoring case and any one of their spellings', () => {
    expect(scoreNotes(notes, expectations).facts).toEqual({ found: 2, total: 2, missing: [] })
    expect(scoreNotes('## A\n- nothing', expectations).facts).toEqual({ found: 0, total: 2, missing: ['17 march', '€40,000'] })
  })
  it('LLM-23: counts an action only when Next steps names the person with the task', () => {
    const s = scoreNotes(notes, expectations)
    expect(s.actions).toEqual({ found: 1, total: 2, missing: ['Giulia: deck'] })
    // the task said elsewhere, not under Next steps, does not count
    expect(scoreNotes('## Deck\n- Giulia updates the deck', expectations).actions.found).toBe(0)
  })
  it('LLM-23: lists what must not be there, such as small talk', () => {
    expect(scoreNotes(`${notes}\n## Weekend\n- Giorgos was in Rhodes`, expectations).forbidden).toEqual(['Rhodes'])
    expect(scoreNotes(notes, expectations).forbidden).toEqual([])
  })
})
