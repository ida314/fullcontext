import type { Chosen } from './segment.ts'

export const PANE = 'fullcontext'

/** What the pane shows: the whole window, or the segment that was chosen, whose texts are read as it opens and dropped with it. */
export const opened: {
  chosen?: Chosen
  texts: Map<string, string>
  /** The folded texts that were expanded, and the page that a long one is at. */
  expanded: Map<string, number>
} = { texts: new Map(), expanded: new Map() }
