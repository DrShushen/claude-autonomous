import type { EngineInterface } from 'claude-code'

import { TITLE, output, title } from './format'
import { changeMode, getMode, level } from './mode'
import { DEFAULTS, checkLevels, parsePercent } from './settings'
import type { Field, PastCheckpoint, SettingsRead } from './settings'

/** The settings that /autonomous configure offers, as its first question lists them. */
const WHICH = {
  levels: 'Checkpoint and reminder',
  past: 'Past the checkpoint',
  reminder: 'Reminder text',
  prompt: 'Prompt after compaction',
} as const

/** The choices for what happens past the checkpoint. */
const PAST: Readonly<Record<PastCheckpoint, string>> = {
  remind: 'Remind Claude with each tool call',
  refuse: 'Refuse tool calls other than Write and Edit',
}

/** A setting to save: its field and the stored value, where an empty value stands for the default. */
type Change = { field: Field; value: string }

/** An answer: the value it leaves in force, and the change to save (none when the answer keeps the value). */
type Answer<T> = { value: T; change?: Change }

/**
 * Runs the dialog of /autonomous configure and saves what the person chose.
 * The settings are the plugin's userConfig fields, so they persist across
 * sessions and also appear in /plugin configure. Returns the command's output.
 */
export async function configure($: EngineInterface, { settings }: SettingsRead): Promise<string> {
  let changes: Change[]
  let summary: string
  try {
    const which = await $.ui.ask('Which setting do you want to change?', {
      options: Object.values(WHICH),
      header: 'Autonomous',
    })

    if (which === WHICH.levels) {
      const checkpoint = await askPercent($, {
        question: 'At what percentage of the context window should the checkpoint be?',
        header: 'Checkpoint',
        field: 'checkpointAt',
        current: settings.checkpointAt,
        unit: '%',
      })
      const reminder = await askPercent($, {
        question: 'How many percentage points before the checkpoint should the reminder come?',
        header: 'Reminder',
        field: 'reminderBefore',
        current: settings.reminderBefore,
        unit: ' points',
      })
      if (typeof checkpoint === 'string') {
        return output(title(TITLE.unchanged), checkpoint)
      }
      if (typeof reminder === 'string') {
        return output(title(TITLE.unchanged), reminder)
      }
      const misfit = checkLevels(checkpoint.value, reminder.value)
      if (misfit !== undefined) {
        return output(title(TITLE.unchanged), misfit)
      }
      changes = [checkpoint.change, reminder.change].filter(change => change !== undefined)
      summary =
        `The checkpoint is at ${level(checkpoint.value)}% of the context window, and the reminder comes ` +
        `${level(reminder.value)} points before it.`
      const current = await getMode($)
      if (current.isOn && changes.length > 0) {
        // The running session takes the new levels too, and Claude hears them.
        await changeMode($, m => ({
          ...m,
          checkpointAt: checkpoint.value,
          reminderBefore: reminder.value,
          phase: m.phase === 'compacting' ? m.phase : 'working',
          isAnnounced: false,
        }))
      }
    } else if (which === WHICH.past) {
      const answer = await $.ui.ask('What should happen when Claude keeps working past the checkpoint?', {
        options: [PAST.remind, PAST.refuse],
        header: 'Past',
      })
      const value = (Object.keys(PAST) as PastCheckpoint[]).find(key => PAST[key] === answer)
      if (value === undefined) {
        return output(title(TITLE.unchanged), `"${answer}" is not one of the choices.`)
      }
      changes = value === settings.pastCheckpoint ? [] : [{ field: 'pastCheckpoint', value }]
      summary = `Past the checkpoint, the plugin will ${value === 'refuse' ? 'refuse tool calls other than Write and Edit' : 'remind Claude with each tool call'}.`
    } else if (which === WHICH.reminder) {
      const answer = await askText($, {
        question:
          `The reminder is now "${settings.reminderText}", in which {used} and {checkpoint} stand for the ` +
          'usage and the checkpoint. What should it say?',
        header: 'Reminder',
        field: 'reminderText',
        current: settings.reminderText,
      })
      changes = answer.change === undefined ? [] : [answer.change]
      summary = `The reminder is now "${answer.value}".`
    } else if (which === WHICH.prompt) {
      const answer = await askText($, {
        question: `The prompt after compaction is now "${settings.continuePrompt}". What should it say?`,
        header: 'Prompt',
        field: 'continuePrompt',
        current: settings.continuePrompt,
      })
      changes = answer.change === undefined ? [] : [answer.change]
      summary = `The prompt after compaction is now "${answer.value}".`
    } else {
      return output(title(TITLE.unchanged), `"${which}" is not one of the settings.`)
    }
  } catch {
    return output(title(TITLE.unchanged), 'The question was dismissed.')
  }

  if (changes.length === 0) {
    return output(title(TITLE.unchanged), summary)
  }
  // Saving a setting reloads the plugin with the new values, so it comes last.
  const problems = await save($, changes)

  return problems.length === 0 ? output(title(TITLE.saved), summary) : output(title(TITLE.partlySaved), ...problems)
}

/** Shows a question about a percentage, with the current value and the default as choices. A free-text answer must be a number. */
async function askPercent(
  $: EngineInterface,
  q: { question: string; header: string; field: 'checkpointAt' | 'reminderBefore'; current: number; unit: string },
): Promise<Answer<number> | string> {
  const keep = `Keep ${level(q.current)}${q.unit}`
  const reset = `Default, ${level(DEFAULTS[q.field])}${q.unit}`
  const answer = await $.ui.ask(q.question, { options: [keep, reset], header: q.header })
  if (answer === keep) {
    return { value: q.current }
  }
  if (answer === reset) {
    return { value: DEFAULTS[q.field], change: { field: q.field, value: '' } }
  }
  const value = parsePercent(answer)
  if (value === undefined) {
    return `"${answer}" is not a number.`
  }

  return { value, change: { field: q.field, value: String(value) } }
}

/** Shows a question about a text, with keeping it and restoring the default as choices. A free-text answer replaces the text. */
async function askText(
  $: EngineInterface,
  q: { question: string; header: string; field: 'reminderText' | 'continuePrompt'; current: string },
): Promise<Answer<string>> {
  const keep = 'Keep the current text'
  const reset = 'Restore the default'
  const answer = await $.ui.ask(q.question, { options: [keep, reset], header: q.header })
  if (answer === keep) {
    return { value: q.current }
  }
  if (answer === reset) {
    return { value: DEFAULTS[q.field], change: { field: q.field, value: '' } }
  }

  return { value: answer, change: { field: q.field, value: answer } }
}

/**
 * Saves the changes as the plugin's userConfig values, through the rows that
 * /config shows for them. Returns one sentence for each change not saved.
 */
async function save($: EngineInterface, changes: readonly Change[]): Promise<string[]> {
  const rows = await $.config.list()
  const name = $.plugin.name
  const problems: string[] = []
  for (const { field, value } of changes) {
    const row = rows.find(
      r => r.key === `${name}.${field}` || (r.key.startsWith(`${name}@`) && r.key.endsWith(`.${field}`)),
    )
    if (row === undefined) {
      problems.push(`Claude Code lists no ${field} setting for this plugin, so it was not saved. Set it with /plugin configure.`)
      continue
    }
    const result = await $.config.set({ key: row.key, value })
    if ('deny' in result && result.deny !== undefined) {
      problems.push(`The ${field} setting was not saved: ${result.deny}`)
    }
  }

  return problems
}
