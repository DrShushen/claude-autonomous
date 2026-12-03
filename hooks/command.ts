import type { EngineInterface } from 'claude-code'

import { engineCompaction, measure } from './checkpoint'
import { configure } from './configure'
import { TITLE, item, note, output, title } from './format'
import { announcementFor, changeMode, getMode, level, reminderLevel } from './mode'
import { checkLevels, parsePercent } from './settings'
import type { Settings, SettingsRead } from './settings'

export const DESCRIPTION = 'Turn autonomous mode on or off, show its state, or change its settings'
export const ARGUMENT_HINT = 'on [checkpoint] [reminder] | off | info | configure'

const USAGE =
  'Usage: `/autonomous on [checkpoint] [reminder]`, `/autonomous off`, `/autonomous info` or ' +
  '`/autonomous configure`. For example, `/autonomous on 85 5` puts the checkpoint at 85% of the context ' +
  'window and the reminder 5 points before it.'

/** What the person asked for with /autonomous. */
export type Action =
  | { kind: 'info' }
  | { kind: 'off' }
  | { kind: 'configure' }
  | { kind: 'on'; checkpointAt?: number; reminderBefore?: number }
  | { kind: 'invalid'; reason: string }

/** Parses what follows /autonomous; nothing at all means info. */
export function parseArgs(args: string): Action {
  const [verb = 'info', ...rest] = args.trim().split(/\s+/).filter(word => word !== '')
  const subcommand = verb.toLowerCase()

  if (subcommand === 'on') {
    if (rest.length > 2) {
      return { kind: 'invalid', reason: '`/autonomous on` takes at most two numbers.' }
    }
    const numbers = rest.map(parsePercent)
    if (numbers.some(n => n === undefined)) {
      return { kind: 'invalid', reason: `"${rest.join(' ')}" is not one or two numbers.` }
    }

    return { kind: 'on', checkpointAt: numbers[0], reminderBefore: numbers[1] }
  }
  if (subcommand === 'info' || subcommand === 'off' || subcommand === 'configure') {
    return rest.length === 0
      ? { kind: subcommand }
      : { kind: 'invalid', reason: `\`/autonomous ${subcommand}\` takes nothing after it.` }
  }

  return { kind: 'invalid', reason: `"${verb}" is not a subcommand of \`/autonomous\`.` }
}

/** The command's output, in Markdown, and the notes that only Claude receives after it. */
export type CommandOutput = { text: string; context?: string[] }

/** Runs /autonomous with what followed it. */
export async function runCommand($: EngineInterface, args: string, saved: SettingsRead): Promise<CommandOutput> {
  const action = parseArgs(args)
  switch (action.kind) {
    case 'info':
      return { text: await info($, saved) }
    case 'off':
      await changeMode($, m => ({ ...m, isOn: false, phase: 'working' }))

      return { text: title(TITLE.off), context: [TITLE.off] }
    case 'on':
      return turnOn($, action, saved)
    case 'configure':
      return { text: await configure($, saved) }
    case 'invalid':
      return { text: output(title(TITLE.unchanged), action.reason, USAGE) }
  }
}

/** Formats a number with thousands separators, as in 95,415. */
const num = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/** Formats a percentage to one decimal place at most, as in 96.7. */
const tenths = (p: number): string => level(Math.round(10 * p) / 10)

/** What happens past the checkpoint, as a list value. */
const pastValue = (settings: Settings): string =>
  settings.pastCheckpoint === 'refuse'
    ? 'Tool calls other than Write and Edit are refused'
    : 'Claude is reminded again with each tool call'

async function turnOn(
  $: EngineInterface,
  action: { checkpointAt?: number; reminderBefore?: number },
  { settings, problems }: SettingsRead,
): Promise<CommandOutput> {
  const needsSaved = action.checkpointAt === undefined || action.reminderBefore === undefined
  if (needsSaved && problems.length > 0) {
    return {
      text: output(
        title(TITLE.unchanged),
        ...problems.map(note),
        'Fix the settings with `/autonomous configure`, or give both numbers, as in `/autonomous on 85 5`.',
      ),
    }
  }
  const checkpointAt = action.checkpointAt ?? settings.checkpointAt
  const reminderBefore = action.reminderBefore ?? settings.reminderBefore
  const misfit = checkLevels(checkpointAt, reminderBefore)
  if (misfit !== undefined) {
    return { text: output(title(TITLE.unchanged), misfit) }
  }

  // Claude receives the announcement with the command's output, so no tool
  // call needs to deliver it.
  const next = await changeMode($, m => ({
    ...m,
    isOn: true,
    checkpointAt,
    reminderBefore,
    phase: 'working',
    isAnnounced: true,
  }))

  const notes: string[] = []
  const engine = await engineCompaction($)
  if (engine?.isOn === true && engine.percent < checkpointAt) {
    notes.push(
      note(
        `Claude Code's auto-compaction runs at ${tenths(engine.percent)}% of this model's context window, which ` +
          'is below the checkpoint, so it may come before the handover is written.',
      ),
    )
  }
  const { used } = await measure($)
  if (used !== undefined && used >= reminderLevel(next)) {
    notes.push(note(`The context usage is already at ${Math.floor(used)}%, so the reminder comes with the next tool call.`))
  }

  return {
    text: output(
      title(TITLE.on),
      [
        item('Reminder', `At ${level(reminderLevel(next))}% of the context window`),
        item('Checkpoint', `At ${level(checkpointAt)}% of the context window`),
        item('Past the checkpoint', pastValue(settings)),
      ].join('\n'),
      'After the reminder, Claude writes the handover file and ends its turn. The plugin then compacts the ' +
        'conversation and starts a new turn that continues the work.',
      ...notes,
    ),
    context: [announcementFor(settings, next)],
  }
}

async function info($: EngineInterface, { settings, problems }: SettingsRead): Promise<string> {
  const current = await getMode($)
  const { tokens, window } = await measure($)
  const engine = await engineCompaction($)

  const items = [
    item(
      'Context usage',
      tokens === undefined
        ? `Unknown until the next API response, in a context window of ${num(window)} tokens`
        : `${num(tokens)} of ${num(window)} tokens (${Math.floor((100 * tokens) / window)}%)`,
    ),
  ]
  if (current.isOn) {
    items.push(
      item('Reminder', `At ${level(reminderLevel(current))}% of the context window`),
      item('Checkpoint', `At ${level(current.checkpointAt)}% of the context window`),
    )
  } else {
    items.push(
      item('Saved reminder', `${level(settings.reminderBefore)} points before the checkpoint`),
      item('Saved checkpoint', `At ${level(settings.checkpointAt)}% of the context window`),
    )
  }
  items.push(item('Past the checkpoint', pastValue(settings)))
  if (engine !== undefined) {
    items.push(
      item(
        "Claude Code's auto-compaction",
        engine.isOn ? `At ${num(engine.tokens)} tokens (${tenths(engine.percent)}% of the context window)` : 'Off',
      ),
    )
  }
  if (current.isOn) {
    items.push(
      item(
        'State',
        current.phase === 'working'
          ? 'The reminder has not come yet'
          : current.phase === 'reminded'
            ? 'Claude has received the reminder, and the plugin compacts the conversation when the turn ends'
            : 'The plugin is compacting the conversation',
      ),
    )
  }
  items.push(
    item('Reminder text', `"${settings.reminderText}"`),
    item('Prompt after compaction', `"${settings.continuePrompt}"`),
  )

  const differs =
    current.isOn && (current.checkpointAt !== settings.checkpointAt || current.reminderBefore !== settings.reminderBefore)

  return output(
    title(current.isOn ? TITLE.on : TITLE.off),
    items.join('\n'),
    differs
      ? `The saved settings put the checkpoint at ${level(settings.checkpointAt)}% and the reminder ` +
          `${level(settings.reminderBefore)} points before it.`
      : '',
    ...problems.map(note),
    'Change the settings with `/autonomous configure`.',
  )
}
