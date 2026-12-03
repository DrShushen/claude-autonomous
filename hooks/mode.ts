import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Mode } from '../types'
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

/** Formats a level such as 85 or 82.5 for a message. */
export const level = (p: number): string => (Number.isInteger(p) ? String(p) : p.toFixed(1))

/** The reminder that Claude receives, with its placeholders filled in. */
export function reminderFor(settings: Settings, m: Mode, used: number): string {
  // Rounding down keeps the reported usage from overstating the context.
  return fill(settings.reminderText, { used: String(Math.floor(used)), checkpoint: level(m.checkpointAt) })
}

/** The note that tells Claude that autonomous mode is on and what it does. */
export function announcementFor(settings: Settings, m: Mode): string {
  const past =
    settings.pastCheckpoint === 'refuse'
      ? ' Past the checkpoint, tool calls other than Write and Edit are refused.'
      : ''

  return (
    `Autonomous mode is on. The checkpoint is at ${level(m.checkpointAt)}% of the context window, and the ` +
    `reminder comes at ${level(reminderLevel(m))}%. After the reminder, write the handover file and end your ` +
    `turn. The plugin then compacts the conversation and starts a new turn that continues the work.${past}`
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
export function afterToolCall(m: Mode, used: number | undefined, settings: Settings): Step {
  const notes: string[] = []
  let next = m
  if (!m.isOn) {
    return { notes, next }
  }
  if (!m.isAnnounced) {
    notes.push(announcementFor(settings, m))
    next = { ...next, isAnnounced: true }
  }
  if (used !== undefined) {
    if (m.phase === 'working' && used >= reminderLevel(m)) {
      notes.push(reminderFor(settings, m, used))
      next = { ...next, phase: 'reminded' }
    } else if (m.phase === 'reminded' && used >= m.checkpointAt) {
      notes.push(reminderFor(settings, m, used))
    }
  }

  return { notes, next }
}

/**
 * Returns the reason for refusing a tool call past the checkpoint, when the
 * setting refuses tool calls there, or undefined to let the call run.
 */
export function refusalFor(m: Mode, used: number | undefined, settings: Settings, tool: string): string | undefined {
  if (
    !m.isOn ||
    settings.pastCheckpoint !== 'refuse' ||
    used === undefined ||
    used < m.checkpointAt ||
    TOOLS_PAST_CHECKPOINT.has(tool)
  ) {
    return undefined
  }

  return reminderFor(settings, m, used)
}
