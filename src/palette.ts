import type { Group } from './bar.ts'
import type { Kind } from './kinds.ts'

/**
 * One hue to each type of content, near One Dark's; a lighter or darker step of
 * a hue is a subtype. Claude Code rounds colors to 256 in tmux and other
 * terminals without true color, so these were picked for both: of the types
 * that lie side by side in real sessions, no two are closer than 15
 * (OKLab × 100) in either. Tool outputs are grey, as most of a window is.
 */
export const COLORS: Record<Kind, string> = {
  system: '#c369e1',
  context: '#a50fb4',
  tools: '#2dc3ff',
  agents: '#1e69f0',
  mcp: '#2df096',
  skills: '#fff04b',
  memory: '#f08778',
  user: '#e1c30f',
  reply: '#69a50f',
  thinking: '#007800',
  output: '#8a8a8a',
  call: '#c6c6c6',
  summary: '#c34b4b',
  unknown: '#ffffff',
  free: '#444444',
  reserve: '#444444',
}

/** Solid for what was sent and for the room left; hollow for estimates of what is not sent yet, and for the reserve. */
export const glyph = (kind: Kind, isSent: boolean): string => (kind === 'free' || (isSent && kind !== 'reserve') ? '■' : '□')

/** The hover group of a group of cells: they, their copy in Buttons and their card light up together. */
export const scopeOf = (index: number): string => `cells-${index}`

type Paint = {
  text: string
  color: string
  backgroundColor?: string
  hover: { inverse: false; color: string; backgroundColor: string; scope: string }
}

/** How a group's cells are drawn. Under the pointer, and while their segment is open, their color fills them around dark squares. */
export function paint({ cell, count }: Group, index: number, isSent: boolean, isOpen: boolean): Paint {
  const color = COLORS[cell.kind]
  const lit = { color: 'inverseText', backgroundColor: color }
  return { text: glyph(cell.kind, isSent).repeat(count), ...(isOpen ? lit : { color }), hover: { ...lit, inverse: false, scope: scopeOf(index) } }
}
