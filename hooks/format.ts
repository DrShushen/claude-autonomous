/**
 * The layout of the plugin's command output. The output is Markdown, which
 * every surface draws and Claude receives as written: a bold title line, then
 * blocks separated by blank lines. The plugin's drawing of its output rows
 * (the CommandOutput hook in register.tsx) colours the title by its text and
 * shows notes in the warning colour.
 */

/** The titles of the outputs that get a colour. */
export const TITLE = {
  on: 'Autonomous mode is on.',
  off: 'Autonomous mode is off.',
  saved: 'Saved.',
  unchanged: 'Nothing was changed.',
  partlySaved: 'Some settings were not saved.',
} as const

/** The theme colour of each title that has one: green for a change made, amber for one not made. */
export const TONE: Readonly<Record<string, 'success' | 'warning'>> = {
  [TITLE.on]: 'success',
  [TITLE.saved]: 'success',
  [TITLE.unchanged]: 'warning',
  [TITLE.partlySaved]: 'warning',
}

const NOTE_LABEL = 'Note:'

/** The title line of an output. */
export const title = (text: string): string => `**${text}**`

/** A list item with a bold label. */
export const item = (label: string, value: string): string => `- **${label}:** ${value}`

/** A note that needs the person's attention, shown in the warning colour. */
export const note = (text: string): string => `**${NOTE_LABEL}** ${text}`

/** Joins the blocks of an output with blank lines, which separate paragraphs in Markdown. */
export const output = (...blocks: readonly string[]): string => blocks.filter(block => block !== '').join('\n\n')

/** A block of an output, as the drawing shows it. */
export type Block = { kind: 'note' | 'markdown'; text: string }

/**
 * Splits an output into its title and its blocks. The title is undefined when
 * the first line is not a bold title, and a note loses its Markdown markers.
 */
export function parseOutput(text: string): { title: string | undefined; blocks: Block[] } {
  const parts = text.split(/\n\s*\n/).filter(part => part.trim() !== '')
  const heading = parts[0]?.match(/^\*\*(.+)\*\*$/)
  const rest = heading === null || heading === undefined ? parts : parts.slice(1)

  return {
    title: heading?.[1],
    blocks: rest.map(part =>
      part.startsWith(`**${NOTE_LABEL}**`)
        ? { kind: 'note', text: part.replace(`**${NOTE_LABEL}**`, NOTE_LABEL) }
        : { kind: 'markdown', text: part },
    ),
  }
}
