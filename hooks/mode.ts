import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Mode } from '../types'
import type { KnownUsage, Usage } from './checkpoint'
import { DEFAULTS, fill } from './settings'
import type { Settings } from './settings'

/** Autonomous mode before the person turns it on. */
export const INITIAL: Mode = {
  isOn: false,
  checkpointAt: DEFAULTS.checkpointAt,
  reminderBefore: DEFAULTS.reminderBefore,
  phase: 'working',
  isAnnounced: true,
}

// Change the tag when the fields of Mode change: a reload of newer code then
// declines what an earlier version stored. The plugin engine checks each read
// and write of the value in the module that defines it, so the other modules
// use getMode and changeMode.
const mode = atom({ plugin: 'autonomous', key: 'mode' } as const, INITIAL, { shape: 'mode-1' })

/** Returns autonomous mode as the session holds it. */
export function getMode($: EngineInterface): Promise<Mode> {
  return read($, mode)
}

/**
 * Changes the mode and keeps it with the transcript, so that a plugin reload,
 * a resume or a compaction keeps autonomous mode and its checkpoint cycle.
 */
export function changeMode($: EngineInterface, change: (current: Mode) => Mode): Promise<Mode> {
  return update($, mode, change, { lasts: 'transcript' })
}

/** The tools that stay usable past the checkpoint when the setting refuses the others. */
export const TOOLS_PAST_CHECKPOINT: ReadonlySet<string> = new Set(['Write', 'Edit'])

/** The percentage of the context window at which the reminder comes. */
export const reminderLevel = (m: Mode): number => m.checkpointAt - m.reminderBefore

/** The reminder level in tokens, which is the smallest token count at which the reminder comes. */
export const reminderTokens = (m: Mode, window: number): number => Math.ceil((reminderLevel(m) * window) / 100)

/** Formats a level such as 85 or 82.5 for a message. */
export const level = (p: number): string => (Number.isInteger(p) ? String(p) : p.toFixed(1))

/** Formats a number with thousands separators, as in 95,415. */
export const num = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/**
 * Formats the usage as a percentage of the window, rounded down to one
 * decimal place so that the percentage is never at a level that the usage has
 * not reached. Multiplying by 1,000 before the division keeps a usage that
 * lies exactly on a tenth (80.0, for example) from coming out as 79.9.
 */
export const usedPercent = ({ tokens, window }: KnownUsage): string =>
  (Math.floor((1000 * tokens) / window) / 10).toFixed(1)

/** The values of the placeholders in the reminder text and the stop check text. */
function placeholders(m: Mode, usage: KnownUsage): Record<string, string> {
  return {
    tokens: num(usage.tokens),
    window: num(usage.window),
    used: usedPercent(usage),
    reminder: level(reminderLevel(m)),
    reminderTokens: num(reminderTokens(m, usage.window)),
    checkpoint: level(m.checkpointAt),
  }
}

/** The reminder that Claude receives, with its placeholders filled in. */
export function reminderFor(settings: Settings, m: Mode, usage: KnownUsage): string {
  return fill(settings.reminderText, placeholders(m, usage))
}

/** The stop check that Claude receives when it ends a turn before the reminder, with its placeholders filled in. */
export function stopCheckFor(settings: Settings, m: Mode, usage: KnownUsage): string {
  return fill(settings.stopCheckText, placeholders(m, usage))
}

/** The note that tells Claude that autonomous mode is on and what it does. */
export function announcementFor(settings: Settings, m: Mode, window: number): string {
  const past =
    settings.pastCheckpoint === 'refuse'
      ? ' Past the checkpoint, tool calls other than Write and Edit are refused.'
      : ''

  return (
    `Autonomous mode is on. The checkpoint is at ${level(m.checkpointAt)}% of the context window, and the ` +
    `reminder comes at ${level(reminderLevel(m))}% (${num(reminderTokens(m, window))} tokens). After the ` +
    'reminder, write the handover file and end your turn. The plugin then compacts the conversation and starts ' +
    `a new turn that continues the work.${past}`
  )
}

/** What a tool call in the main conversation leads to: notes for Claude and the next mode. */
export type Step = { notes: string[]; next: Mode }

/**
 * Works out the notes that come with a tool call's result. The announcement
 * comes with the first tool call after the mode changes or a compaction.
 * The reminder comes once at the reminder level and again with each tool call
 * past the checkpoint.
 */
export function afterToolCall(m: Mode, usage: Usage, settings: Settings): Step {
  const notes: string[] = []
  let next = m
  if (!m.isOn) {
    return { notes, next }
  }
  if (!m.isAnnounced) {
    notes.push(announcementFor(settings, m, usage.window))
    next = { ...next, isAnnounced: true }
  }
  if (usage.used !== undefined) {
    if (m.phase === 'working' && usage.used >= reminderLevel(m)) {
      notes.push(reminderFor(settings, m, usage))
      next = { ...next, phase: 'reminded' }
    } else if (m.phase === 'reminded' && usage.used >= m.checkpointAt) {
      notes.push(reminderFor(settings, m, usage))
    }
  }

  return { notes, next }
}

/**
 * Returns the reason for refusing a tool call past the checkpoint, when the
 * setting refuses tool calls there, or undefined to let the call run.
 */
export function refusalFor(m: Mode, usage: Usage, settings: Settings, tool: string): string | undefined {
  if (
    !m.isOn ||
    settings.pastCheckpoint !== 'refuse' ||
    usage.used === undefined ||
    usage.used < m.checkpointAt ||
    TOOLS_PAST_CHECKPOINT.has(tool)
  ) {
    return undefined
  }

  return reminderFor(settings, m, usage)
}
