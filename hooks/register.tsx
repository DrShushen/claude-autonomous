import type { Register } from 'claude-code'

import { measure, startCompactionTimer } from './checkpoint'
import { ARGUMENT_HINT, DESCRIPTION, runCommand } from './command'
import { TITLE, TONE, output, parseOutput, title } from './format'
import { afterToolCall, changeMode, getMode, refusalFor, reminderFor, reminderLevel, stopCheckFor } from './mode'
import { readSettings } from './settings'

// Defined here, so that `claude plugin validate` can read the command's name.
const COMMAND = 'autonomous'

export const register: Register = (on, options) => {
  const saved = readSettings(options)
  const { settings } = saved
  // Whether Claude has received the stop check since its last tool call in the
  // main conversation. A stop straight after the stop check goes through, so
  // that Claude can end a turn on purpose. The flag is lost when the plugin
  // reloads, which leads to one more stop check at most.
  let isStopChecked = false

  on('session.start', async ($, e, next) => {
    isStopChecked = false
    // Typed while a turn runs, the command takes effect immediately.
    await $.command.register({ name: COMMAND, description: DESCRIPTION, argumentHint: ARGUMENT_HINT, immediate: true })
    startCompactionTimer($, settings)

    return next(e)
  })

  on('command.run', { command: COMMAND }, ($, e) => runCommand($, e.args, saved)).catch(() => ({
    text: output(title(TITLE.unchanged), 'The command failed.'),
  }))

  // Draws the command's output rows: the title in its colour (format.ts lists
  // them), notes in the warning colour and the rest as Markdown. The stored
  // row, which Claude receives, keeps the Markdown text.
  on('ui.render', { component: 'CommandOutput', props: { command: COMMAND } }, ($, e, next) => {
    if (e.props.isErrored) {
      return next(e)
    }
    const { Box, Text, Markdown } = $.ui.resolve(e)
    const drawn = parseOutput(e.props.text)

    return (
      <Box flexDirection="column" gap={1}>
        {drawn.title !== undefined && (
          <Text bold color={TONE[drawn.title]}>
            {drawn.title}
          </Text>
        )}
        {drawn.blocks.map(block =>
          block.kind === 'note' ? <Text color="warning">{block.text}</Text> : <Markdown text={block.text} />,
        )}
      </Box>
    )
  }).catch(($, e, next) => next(e))

  // Attaches the announcement and the reminder to tool results in the main
  // conversation, and refuses tool calls past the checkpoint when the refusing
  // setting is on. A tool call also means that Claude has carried on, so its
  // next stop gets the stop check again. On any failure the tool call runs as
  // it would without the plugin.
  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined) {
      return next(e)
    }
    isStopChecked = false
    const current = await getMode($)
    if (!current.isOn) {
      return next(e)
    }
    const usage = await measure($)

    const refusal = refusalFor(current, usage, settings, String(e.tool))
    if (refusal !== undefined) {
      // If the usage jumped past the checkpoint in one step, no reminder came,
      // so the refusal takes its place.
      await changeMode($, m => (m.phase === 'working' ? { ...m, phase: 'reminded' } : m))

      return { deny: refusal }
    }

    const ran = await next(e)
    if (ran.deny !== undefined || afterToolCall(current, usage, settings).notes.length === 0) {
      return ran
    }
    // The notes are worked out again inside the change, on the mode that it
    // saves, so that parallel tool calls cannot deliver the same reminder twice.
    let notes: string[] = []
    await changeMode($, m => {
      const step = afterToolCall(m, usage, settings)
      notes = step.notes

      return step.next
    })

    return notes.length === 0 ? ran : { ...ran, context: [...(ran.context ?? []), ...notes] }
  }).catch(($, e, next) => next(e))

  // When Claude tries to end a turn of the main conversation before the
  // reminder has come, this hook keeps the turn going once with a message:
  // the reminder, when the usage has reached the reminder level without a
  // tool call to deliver it, or else the stop check. Claude receives no stop
  // check while background tasks or a scheduled wake-up will resume the
  // session, since the session then does not stall.
  on('classic.Stop', async ($, e, next) => {
    const done = await next(e)
    if (done.block !== undefined) {
      return done
    }
    const current = await getMode($)
    if (!current.isOn || current.phase !== 'working') {
      return done
    }
    const usage = await measure($)
    if (usage.used === undefined) {
      return done
    }
    if (usage.used >= reminderLevel(current)) {
      await changeMode($, m => (m.phase === 'working' ? { ...m, phase: 'reminded' } : m))

      return { ...done, block: reminderFor(settings, current, usage) }
    }
    const willResume = (e.background_tasks?.length ?? 0) > 0 || (e.session_crons?.length ?? 0) > 0
    if (isStopChecked || willResume) {
      return done
    }
    isStopChecked = true

    return { ...done, block: stopCheckFor(settings, current, usage) }
  }).catch(($, e, next) => next(e))

  // When a turn of the main conversation ends after the reminder, this hook
  // marks a compaction as due, and the compaction timer starts it once the
  // turn has ended (startCompactionTimer in checkpoint.ts explains why the
  // hook does not compact by itself).
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId !== undefined || e.reason !== 'answer') {
      return done
    }
    const current = await getMode($)
    if (current.isOn && current.phase === 'reminded') {
      await changeMode($, m => (m.phase === 'reminded' ? { ...m, phase: 'compacting' } : m))
    }

    return done
  }).catch(($, e, next) => next(e))

  // A compaction by Claude Code or by the person shrinks the context, so the
  // reminder applies again and Claude hears about autonomous mode once more.
  // After Claude Code's auto-compaction, which can come in the middle of a
  // turn, the plugin also submits the prompt after compaction into that turn.
  // The compaction that the plugin starts updates the mode where it runs.
  for (const trigger of ['auto', 'manual'] as const) {
    on('session.compact', { trigger }, async ($, e, next) => {
      const done = await next(e)
      if (e.agentId !== undefined || done.skip !== undefined) {
        return done
      }
      const current = await getMode($)
      if (!current.isOn) {
        return done
      }
      await changeMode($, m => ({ ...m, phase: 'working', isAnnounced: false }))
      if (trigger === 'auto') {
        void $.prompt.submit({ text: settings.continuePrompt, wait: false }).catch(() => undefined)
      }

      return done
    }).catch(($, e, next) => next(e))
  }
}
