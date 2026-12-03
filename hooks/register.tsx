import type { Register } from 'claude-code'

import { measure, startCompactionTimer } from './checkpoint'
import { ARGUMENT_HINT, DESCRIPTION, runCommand } from './command'
import { TITLE, TONE, output, parseOutput, title } from './format'
import { afterToolCall, changeMode, getMode, refusalFor, reminderFor, reminderLevel } from './mode'
import { readSettings } from './settings'

// Defined here, so that `claude plugin validate` can read the command's name.
const COMMAND = 'autonomous'

export const register: Register = (on, options) => {
  const saved = readSettings(options)
  const { settings } = saved

  on('session.start', async ($, e, next) => {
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
  // setting is on. On any failure the tool call runs as it would without the
  // plugin.
  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined) {
      return next(e)
    }
    const current = await getMode($)
    if (!current.isOn) {
      return next(e)
    }
    const { used } = await measure($)

    const refusal = refusalFor(current, used, settings, String(e.tool))
    if (refusal !== undefined) {
      // If the usage jumped past the checkpoint in one step, no reminder came,
      // so the refusal takes its place.
      await changeMode($, m => (m.phase === 'working' ? { ...m, phase: 'reminded' } : m))

      return { deny: refusal }
    }

    const ran = await next(e)
    if (ran.deny !== undefined || afterToolCall(current, used, settings).notes.length === 0) {
      return ran
    }
    // The notes are worked out again inside the change, on the mode that it
    // saves, so that parallel tool calls cannot deliver the same reminder twice.
    let notes: string[] = []
    await changeMode($, m => {
      const step = afterToolCall(m, used, settings)
      notes = step.notes

      return step.next
    })

    return notes.length === 0 ? ran : { ...ran, context: [...(ran.context ?? []), ...notes] }
  }).catch(($, e, next) => next(e))

  // When a turn of the main conversation ends after the reminder, this hook
  // marks a compaction as due, and the compaction timer starts it once the
  // turn has ended (startCompactionTimer in checkpoint.ts explains why the
  // hook does not compact by itself). A turn that ends at the reminder level
  // without a tool call to deliver the reminder gets it as a prompt.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId !== undefined || e.reason !== 'answer') {
      return done
    }
    const current = await getMode($)
    if (!current.isOn) {
      return done
    }
    if (current.phase === 'reminded') {
      await changeMode($, m => (m.phase === 'reminded' ? { ...m, phase: 'compacting' } : m))
    } else if (current.phase === 'working') {
      const { used } = await measure($)
      if (used !== undefined && used >= reminderLevel(current)) {
        await changeMode($, m => ({ ...m, phase: 'reminded' }))
        // The prompt waits for the session to be idle and then starts a turn.
        void $.prompt.submit({ text: reminderFor(settings, current, used), wait: true }).catch(() => undefined)
      }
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
