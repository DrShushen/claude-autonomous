import type { EngineInterface } from 'claude-code'

import { changeMode, getMode } from './mode'
import type { Settings } from './settings'

/**
 * The context usage as of the last API response: the tokens in the context,
 * the size of the context window in tokens, and the tokens as a percentage of
 * the window. The tokens and the percentage are unknown until the first API
 * response after a start or a compaction.
 */
export type Usage = KnownUsage | { tokens: undefined; window: number; used: undefined }

/** The context usage once the tokens are known. */
export type KnownUsage = { tokens: number; window: number; used: number }

/** Returns the context usage, as the status line and /context show it. */
export async function measure($: EngineInterface): Promise<Usage> {
  const { tokens, window } = (await $.session.usage()).context

  return tokens === undefined || !(window > 0)
    ? { tokens: undefined, window, used: undefined }
    : { tokens, window, used: (100 * tokens) / window }
}

/** Claude Code's auto-compaction: off, or on at a token count. */
export type EngineCompaction = { isOn: false } | { isOn: true; tokens: number; percent: number }

/**
 * Reads Claude Code's auto-compaction threshold, or returns undefined when
 * Claude Code does not report it.
 */
export async function engineCompaction($: EngineInterface): Promise<EngineCompaction | undefined> {
  const { context } = await $.session.usage({ breakdown: 'summary' })
  const breakdown = context.breakdown
  if (breakdown === undefined) {
    return undefined
  }
  if (!breakdown.isAutoCompactEnabled || breakdown.autoCompactThreshold === undefined || !(context.window > 0)) {
    return { isOn: false }
  }

  return {
    isOn: true,
    tokens: breakdown.autoCompactThreshold,
    percent: (100 * breakdown.autoCompactThreshold) / context.window,
  }
}

/** What the summary of the plugin's compaction keeps. */
export const COMPACT_INSTRUCTIONS =
  'Autonomous mode is on. Keep the path of the handover file that was written just before this compaction, ' +
  'and the path of the task folder it belongs to, so that the work can continue from them.'

/** How often the plugin checks for a compaction that is due, in milliseconds. */
export const POLL_MS = 1_000

/** Refused attempts before the plugin gives up until the next turn ends, about two minutes at POLL_MS. */
export const MAX_ATTEMPTS = 120

/**
 * Starts the timer that runs a compaction once one is due.
 *
 * The plugin compacts the conversation when Claude's turn ends after the
 * reminder, but the hook that runs at the end of a turn cannot start the
 * compaction itself, for two reasons:
 * - Claude Code does not allow a compaction while a turn runs, and that hook
 *   runs as part of finishing the turn, so a compaction requested there can
 *   be rejected.
 * - A hook's connection to the session (`$`) cannot be kept for use a moment
 *   later, because `claude plugin validate` rejects a module that stores it.
 *   Work that runs after a hook has finished belongs to a timer started at
 *   session start, which can use that hook's connection for the whole session.
 *
 * So the end-of-turn hook only marks a compaction as due (the mode's phase
 * becomes 'compacting'), and this timer, which fires once a second, acts on the
 * mark. For example, Claude ends its turn at 14:03:10, the timer starts the
 * compaction at 14:03:11, and once the compaction has finished, the timer
 * submits the prompt after compaction, which starts a new turn.
 *
 * If another turn starts first (the person types a question at 14:03:10),
 * Claude Code rejects the timer's requests until that turn ends. After two
 * minutes of rejections the timer stops and shows a notice, but the end of
 * that turn marks the compaction as due again, so it still follows that turn.
 * The mark is kept with the transcript, so it survives a reload of the plugin,
 * which starts this timer again.
 */
export function startCompactionTimer($: EngineInterface, settings: Settings): void {
  let isBusy = false
  let refusals = 0
  $.clock.every(POLL_MS, () => {
    if (isBusy) {
      return
    }
    isBusy = true
    void compactIfDue($, settings)
      .then(async outcome => {
        refusals = outcome === 'refused' ? refusals + 1 : 0
        if (refusals >= MAX_ATTEMPTS) {
          refusals = 0
          await changeMode($, m => ({ ...m, phase: 'reminded' }))
          $.ui.toast('The conversation could not be compacted, so the plugin will compact it when the next turn ends.')
        }
      })
      .catch(() => undefined)
      .finally(() => {
        isBusy = false
      })
  })
}

/**
 * Compacts the conversation when a compaction is due, then submits the prompt
 * after compaction, which starts a new turn. Returns what happened.
 */
async function compactIfDue($: EngineInterface, settings: Settings): Promise<'none due' | 'refused' | 'done'> {
  const current = await getMode($)
  if (!current.isOn || current.phase !== 'compacting') {
    return 'none due'
  }

  let result: Awaited<ReturnType<EngineInterface['session']['compact']>>
  try {
    result = await $.session.compact({ instructions: COMPACT_INSTRUCTIONS })
  } catch {
    return 'refused'
  }

  if (result.skip !== undefined) {
    await changeMode($, m => ({ ...m, phase: 'reminded' }))
    $.ui.toast(`Another plugin stopped the compaction (${result.skip}), so the plugin will compact when the next turn ends.`)

    return 'done'
  }

  await changeMode($, m => ({ ...m, phase: 'working', isAnnounced: false }))
  // The session is idle after the compaction, so the prompt starts a turn.
  await $.prompt.submit({ text: settings.continuePrompt, wait: true })

  return 'done'
}
