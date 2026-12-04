import type { PluginOptions } from 'claude-code'

/** What happens when Claude keeps working past the checkpoint. */
export type PastCheckpoint = 'remind' | 'refuse'

/** The plugin's settings, which the userConfig fields of plugin.json hold. */
export type Settings = {
  /** Percentage of the context window at which the checkpoint comes. */
  checkpointAt: number
  /** Percentage points before the checkpoint at which the reminder comes. */
  reminderBefore: number
  pastCheckpoint: PastCheckpoint
  /** The text of the reminder. The function `placeholders` in mode.ts fills in its placeholders. */
  reminderText: string
  /** The text of the stop check, which Claude receives when it ends a turn before the reminder. It takes the placeholders of the reminder text. */
  stopCheckText: string
  /** The prompt that starts the new turn after the plugin's compaction. */
  continuePrompt: string
}

/** A userConfig field of plugin.json, named as the setting it holds. */
export type Field = keyof Settings

/**
 * The settings that an empty or unset field stands for. The descriptions in
 * plugin.json say "leave the field empty for the default", so these values
 * are kept here alone; only pastCheckpoint, a picker, has its default there.
 */
export const DEFAULTS: Settings = {
  checkpointAt: 85,
  reminderBefore: 5,
  pastCheckpoint: 'remind',
  reminderText:
    'Autonomous mode: the context usage has reached {used}% of the context window, and the checkpoint is at {checkpoint}%. ' +
    'Finish the current step, write the handover file and end your turn. ' +
    'The session will then be compacted and continued automatically.',
  stopCheckText:
    'Autonomous mode: you are stopping at {tokens} of {window} tokens ({used}%), before the reminder at ' +
    '{reminderTokens} tokens ({reminder}%). The plugin compacts the conversation and continues the work only ' +
    'after the reminder, so if this turn ends now, the session will stall until the user returns. ' +
    'If you meant to stop, say so in a brief message. ' +
    'Otherwise, carry on with the work so that the compaction actually triggers.',
  continuePrompt:
    'Autonomous mode: the conversation was compacted at the checkpoint. Read the handover file that you ' +
    'wrote just before the compaction, and continue the work from there.',
}

/** The settings as read from the stored values, with the problems found in them. */
export type SettingsRead = {
  /** The settings, where a stored number that does not parse stands at its default. */
  settings: Settings
  /** One sentence for each stored value that does not parse or fit. Empty when all are valid. */
  problems: string[]
}

/** Parses a percentage such as "85", "85%" or "7.5", or returns undefined. */
export function parsePercent(raw: string): number | undefined {
  const text = raw.trim().replace(/%$/, '').trim()

  return /^\d+(\.\d+)?$/.test(text) ? Number(text) : undefined
}

/**
 * Checks that a checkpoint and a reminder fit together, and returns the
 * reason when they do not.
 */
export function checkLevels(checkpointAt: number, reminderBefore: number): string | undefined {
  if (!(checkpointAt > 0 && checkpointAt <= 100)) {
    return `The checkpoint must be above 0% and at most 100% of the context window, so ${checkpointAt} does not fit.`
  }
  if (!(reminderBefore >= 0 && reminderBefore < checkpointAt)) {
    return `The reminder must come at least 0 and fewer than ${checkpointAt} points before the checkpoint, so ${reminderBefore} does not fit.`
  }

  return undefined
}

/**
 * Reads the settings from the plugin's options. An empty or unset field
 * stands for its default. A number that does not parse is reported in
 * `problems`, which the commands show, and they turn autonomous mode on with
 * the saved numbers only when there is no problem.
 */
export function readSettings(options: PluginOptions): SettingsRead {
  const problems: string[] = []
  const text = (field: Field): string | undefined => {
    const raw = options[field]

    return typeof raw === 'string' && raw.trim() !== '' ? raw : undefined
  }
  const percent = (field: 'checkpointAt' | 'reminderBefore', name: string): number => {
    const raw = text(field)
    if (raw === undefined) {
      return DEFAULTS[field]
    }
    const value = parsePercent(raw)
    if (value === undefined) {
      problems.push(`The saved ${name}, "${raw}", is not a number.`)

      return DEFAULTS[field]
    }

    return value
  }

  const checkpointAt = percent('checkpointAt', 'checkpoint')
  const reminderBefore = percent('reminderBefore', 'reminder')
  const misfit = problems.length === 0 ? checkLevels(checkpointAt, reminderBefore) : undefined
  if (misfit !== undefined) {
    problems.push(`The saved checkpoint and reminder do not fit together. ${misfit}`)
  }

  return {
    settings: {
      checkpointAt,
      reminderBefore,
      // Claude Code keeps this field to its listed options, so any other
      // stored value reaches the plugin as the default, "remind".
      pastCheckpoint: options['pastCheckpoint'] === 'refuse' ? 'refuse' : 'remind',
      reminderText: text('reminderText') ?? DEFAULTS.reminderText,
      stopCheckText: text('stopCheckText') ?? DEFAULTS.stopCheckText,
      continuePrompt: text('continuePrompt') ?? DEFAULTS.continuePrompt,
    },
    problems,
  }
}

/** Fills the {name} placeholders of a text, leaving unknown ones as written. */
export function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole)
}
