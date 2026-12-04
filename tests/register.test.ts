import type { On, SessionMessage, SessionUsage } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const WINDOW = 1_000_000
const ENGINE_AT = 967_000

const REMINDER =
  'Autonomous mode: the context usage has reached {used}% of the context window, and the checkpoint is at 85%. ' +
  'Finish the current step, write the handover file and end your turn. ' +
  'The session will then be compacted and continued automatically.'
const CONTINUE =
  'Autonomous mode: the conversation was compacted at the checkpoint. Read the handover file that you ' +
  'wrote just before the compaction, and continue the work from there.'
const STOP_CHECK =
  'Autonomous mode: you are stopping at {tokens} of 1,000,000 tokens ({used}%), before the reminder at ' +
  '800,000 tokens (80%). The plugin compacts the conversation and continues the work only after the reminder, ' +
  'so if this turn ends now, the session will stall until the user returns. If you meant to stop, say so in a ' +
  'brief message. Otherwise, carry on with the work so that the compaction actually triggers.'

// What Claude Code passes to the Stop hook when nothing in the background
// will resume the session.
const STOP = { stop_hook_active: false, background_tasks: [], session_crons: [] }

// Builds the value that $.session.usage() returns, with the /context
// breakdown when the caller requests it.
const usage = (tokens: number | undefined, withBreakdown: boolean): SessionUsage => ({
  startedAt: 0,
  rateLimits: [],
  context: {
    tokens,
    window: WINDOW,
    percent: tokens === undefined ? undefined : Math.round((100 * tokens) / WINDOW),
    breakdown: withBreakdown
      ? {
          categories: [],
          totalTokens: tokens ?? 0,
          maxTokens: WINDOW,
          rawMaxTokens: WINDOW,
          autocompactSource: 'auto',
          percentage: 0,
          gridRows: [],
          model: 'Opus 5.5',
          memoryFiles: [],
          mcpTools: [],
          agents: [],
          autoCompactThreshold: ENGINE_AT,
          isAutoCompactEnabled: true,
          apiUsage: null,
        }
      : undefined,
  },
})

/** What the engine beneath the plugin records in a test. */
type World = { tokens: number | undefined; prompts: string[]; compactions: unknown[] }

// Stands for the engine beneath the plugin: the usage comes from the world,
// tool calls, stops and turns are answered (the stops as when the Stop hooks
// in the person's settings do not block them), and prompts and compactions
// are recorded.
function beneath(on: On, tokens: number | undefined): World {
  const world: World = { tokens, prompts: [], compactions: [] }
  on('session.usage', (_, e) => ({ value: usage(world.tokens, e?.breakdown !== undefined) }))
  on('tool.call', () => ({ result: {} }))
  on('classic.Stop', () => ({}))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('prompt.submit', (_, e) => {
    world.prompts.push(e.text)

    return { text: e.text }
  })
  on('session.compact', (_, e) => {
    world.compactions.push(e)

    return { messages: [SUMMARY] }
  })

  return world
}

// A compaction leaves at least one message: here, the summary.
const SUMMARY: SessionMessage = { role: 'user', text: 'Summary of the work so far.', toolUses: [] }
const EARLIER: SessionMessage[] = [{ role: 'user', text: 'Earlier work.', toolUses: [] }]
const TURN = { turnId: 't1', answer: 'Done.', durationMs: 1, isAborted: false, reason: 'answer' } as const
const RUN = { command: 'autonomous', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } } as const

test('Registers /autonomous at session start', async ($, on) => {
  const specs: unknown[] = []
  on('command.register', (_, e) => {
    specs.push(e)

    return { value: { command: 'autonomous' } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  mock.clock(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(specs).toHaveLength(1)
  expect(specs[0]).toMatchObject({ name: 'autonomous', immediate: true })
})

test('Shows that autonomous mode is off, with the saved settings', async ($, on) => {
  beneath(on, 412_000)

  for (const args of ['', 'info', ' INFO ']) {
    const { text } = await $.command.run({ ...RUN, args })
    expect(text).toContain('**Autonomous mode is off.**')
    expect(text).toContain('- **Context usage:** 412,000 of 1,000,000 tokens (41.2%)')
    expect(text).toContain('- **Saved reminder:** 5 points before the checkpoint')
    expect(text).toContain('- **Saved checkpoint:** At 85% of the context window')
    expect(text).toContain('- **Past the checkpoint:** Claude is reminded again with each tool call')
    expect(text).toContain("- **Claude Code's auto-compaction:** At 967,000 tokens (96.7% of the context window)")
  }
})

test('Turns on with the saved settings and tells Claude', async ($, on) => {
  beneath(on, 100_000)

  const r = await $.command.run({ ...RUN, args: 'on' })
  expect(r.text).toContain('**Autonomous mode is on.**')
  expect(r.text).toContain('- **Reminder:** At 80% of the context window\n- **Checkpoint:** At 85% of the context window')
  expect(r.context?.[0]).toContain('Autonomous mode is on. The checkpoint is at 85% of the context window')
  expect(r.context?.[0]).toContain('the reminder comes at 80% (800,000 tokens)')

  const info = await $.command.run({ ...RUN, args: 'info' })
  expect(info.text).toContain('**Autonomous mode is on.**')
  expect(info.text).toContain('- **State:** The reminder has not come yet')

  // Claude received the announcement with the command, so tool calls bring no notes.
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context).toBeUndefined()
})

test('Turns on with the numbers given', async ($, on) => {
  beneath(on, 100_000)

  expect((await $.command.run({ ...RUN, args: 'on 70 10' })).text).toContain(
    '- **Reminder:** At 60% of the context window\n- **Checkpoint:** At 70% of the context window',
  )
  // A checkpoint alone takes the saved reminder of 5 points.
  expect((await $.command.run({ ...RUN, args: 'on 90%' })).text).toContain(
    '- **Reminder:** At 85% of the context window\n- **Checkpoint:** At 90% of the context window',
  )
  const info = await $.command.run({ ...RUN, args: '' })
  expect(info.text).toContain('The saved settings put the checkpoint at 85% and the reminder 5 points before it.')
})

test('Rejects what it cannot use and changes nothing', async ($, on) => {
  beneath(on, 100_000)

  expect((await $.command.run({ ...RUN, args: 'on 50 60' })).text).toContain('Nothing was changed.')
  expect((await $.command.run({ ...RUN, args: 'on 120' })).text).toContain('Nothing was changed.')
  expect((await $.command.run({ ...RUN, args: 'on soon' })).text).toContain('"soon" is not one or two numbers.')
  expect((await $.command.run({ ...RUN, args: 'on 80 5 1' })).text).toContain('takes at most two numbers')
  expect((await $.command.run({ ...RUN, args: 'start' })).text).toContain('"start" is not a subcommand of `/autonomous`.')
  expect((await $.command.run({ ...RUN, args: 'off now' })).text).toContain('`/autonomous off` takes nothing after it.')
  expect((await $.command.run({ ...RUN, args: 'info' })).text).toContain('Autonomous mode is off.')
})

test('Turns off', async ($, on) => {
  beneath(on, 100_000)

  await $.command.run({ ...RUN, args: 'on' })
  const r = await $.command.run({ ...RUN, args: 'off' })
  expect(r.text).toBe('**Autonomous mode is off.**')
  expect((await $.command.run({ ...RUN, args: 'info' })).text).toContain('Autonomous mode is off.')
})

test('Reminds once at the reminder level and again with each tool call past the checkpoint', async ($, on) => {
  const world = beneath(on, 100_000)
  const bash = async () => (await $.tool.call({ tool: 'Bash', command: 'ls' })).context

  await $.command.run({ ...RUN, args: 'on' })
  expect(await bash()).toBeUndefined()

  world.tokens = 805_000
  expect(await bash()).toEqual([REMINDER.replace('{used}', '80.5')])
  expect(await bash()).toBeUndefined()

  world.tokens = 860_000
  expect(await bash()).toEqual([REMINDER.replace('{used}', '86.0')])
  expect(await bash()).toEqual([REMINDER.replace('{used}', '86.0')])
})

test('Gives no notes when off or on subagent tool calls', async ($, on) => {
  beneath(on, 900_000)

  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context).toBeUndefined()
  await $.command.run({ ...RUN, args: 'on' })
  expect((await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'a1' })).context).toBeUndefined()
})

test('Refuses tool calls other than Write and Edit past the checkpoint', { options: { pastCheckpoint: 'refuse' } }, async ($, on) => {
  const world = beneath(on, 870_000)

  const r = await $.command.run({ ...RUN, args: 'on' })
  expect(r.text).toContain('- **Past the checkpoint:** Tool calls other than Write and Edit are refused')

  const bash = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(bash.deny).toBe(REMINDER.replace('{used}', '87.0'))
  const write = await $.tool.call({ tool: 'Write', file_path: '/tmp/continue.md', content: 'State.' })
  expect(write.deny).toBeUndefined()

  // Below the checkpoint the calls run.
  world.tokens = 500_000
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).deny).toBeUndefined()
})

test('Compacts once the turn after the reminder has ended, then continues', async ($, on) => {
  const world = beneath(on, 810_000)
  const clock = mock.clock(on)
  on('command.register', () => ({ value: { command: 'autonomous' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await $.command.run({ ...RUN, args: 'on' })
  expect(await $.tool.call({ tool: 'Bash', command: 'ls' })).toMatchObject({ context: [REMINDER.replace('{used}', '81.0')] })

  await $.turn.complete(TURN)
  expect(world.compactions).toHaveLength(0)
  expect((await $.command.run({ ...RUN, args: 'info' })).text).toContain('- **State:** The plugin is compacting the conversation')

  await clock.advance(1_000)
  expect(world.compactions).toHaveLength(1)
  expect(world.compactions[0]).toMatchObject({ instructions: expect.stringContaining('handover file') })
  expect(world.prompts).toEqual([CONTINUE])

  world.tokens = 60_000
  expect((await $.command.run({ ...RUN, args: 'info' })).text).toContain('- **State:** The reminder has not come yet')
  // Claude hears about autonomous mode again after the compaction.
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context?.[0]).toContain('Autonomous mode is on.')
})

test('Gives the reminder when Claude stops at the reminder level before a tool call has delivered it', async ($, on) => {
  const world = beneath(on, 820_000)
  const clock = mock.clock(on)
  on('command.register', () => ({ value: { command: 'autonomous' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await $.command.run({ ...RUN, args: 'on' })
  expect((await $.classic.Stop(STOP)).block).toBe(REMINDER.replace('{used}', '82.0'))

  // After the reminder, Claude may end the turn, and once the turn has ended,
  // the plugin compacts the conversation.
  expect((await $.classic.Stop(STOP)).block).toBeUndefined()
  await $.turn.complete(TURN)
  await clock.advance(1_000)
  expect(world.compactions).toHaveLength(1)
  expect(world.prompts).toEqual([CONTINUE])
})

test('Gives the stop check once when Claude stops before the reminder', async ($, on) => {
  beneath(on, 799_950)

  await $.command.run({ ...RUN, args: 'on' })
  expect((await $.classic.Stop(STOP)).block).toBe(STOP_CHECK.replace('{tokens}', '799,950').replace('{used}', '79.9'))
  // A stop straight after the stop check goes through.
  expect((await $.classic.Stop(STOP)).block).toBeUndefined()
})

test('Gives the stop check again after Claude has carried on with a tool call', async ($, on) => {
  beneath(on, 500_000)

  await $.command.run({ ...RUN, args: 'on' })
  expect((await $.classic.Stop(STOP)).block).toContain('you are stopping at 500,000 of 1,000,000 tokens (50.0%)')
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect((await $.classic.Stop(STOP)).block).toContain('you are stopping at 500,000 of 1,000,000 tokens (50.0%)')
})

test('Gives no stop check while background tasks or a scheduled wake-up will resume the session', async ($, on) => {
  beneath(on, 500_000)
  const task = { id: 'a1', type: 'subagent', status: 'running', description: 'Review the change' }
  const wakeUp = { id: 'c1', schedule: '30 9 * * *', recurring: false, prompt: 'Check the run.' }

  await $.command.run({ ...RUN, args: 'on' })
  expect((await $.classic.Stop({ ...STOP, background_tasks: [task] })).block).toBeUndefined()
  expect((await $.classic.Stop({ ...STOP, session_crons: [wakeUp] })).block).toBeUndefined()
  expect((await $.classic.Stop(STOP)).block).toContain('you are stopping at 500,000')
})

test('Lets Claude stop when autonomous mode is off or the reminder has come', async ($, on) => {
  const world = beneath(on, 500_000)

  expect((await $.classic.Stop(STOP)).block).toBeUndefined()

  await $.command.run({ ...RUN, args: 'on' })
  world.tokens = 810_000
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect((await $.classic.Stop(STOP)).block).toBeUndefined()
})

test("Continues after Claude Code's auto-compaction", async ($, on) => {
  const world = beneath(on, 100_000)

  await $.command.run({ ...RUN, args: 'on' })
  await $.session.compact({ trigger: 'auto', messages: EARLIER })
  expect(world.prompts).toEqual([CONTINUE])

  // A compaction that the person runs gets no prompt.
  await $.session.compact({ trigger: 'manual', messages: EARLIER })
  expect(world.prompts).toHaveLength(1)
})

test('Ignores turns and compactions while off', async ($, on) => {
  const world = beneath(on, 900_000)

  await $.turn.complete(TURN)
  await $.session.compact({ trigger: 'auto', messages: EARLIER })
  expect(world.prompts).toHaveLength(0)
})

test(
  'Takes the texts from the settings',
  {
    options: {
      reminderText: 'Write the handover now ({used}% of {checkpoint}%).',
      stopCheckText: 'Stopping at {tokens} of {window} tokens ({used}%), with the reminder at {reminderTokens} tokens ({reminder}%).',
      continuePrompt: 'Go on from the handover.',
    },
  },
  async ($, on) => {
    const world = beneath(on, 500_000)

    await $.command.run({ ...RUN, args: 'on' })
    expect((await $.classic.Stop(STOP)).block).toBe(
      'Stopping at 500,000 of 1,000,000 tokens (50.0%), with the reminder at 800,000 tokens (80%).',
    )
    world.tokens = 810_000
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context).toEqual(['Write the handover now (81.0% of 85%).'])
    await $.session.compact({ trigger: 'auto', messages: EARLIER })
    expect(world.prompts).toEqual(['Go on from the handover.'])
  },
)

// Answers the questions of /autonomous configure in order, as the person
// would in the dialog, and records the settings it saves.
function dialog(on: On, answers: string[]): { key: string; value: unknown }[] {
  const saved: { key: string; value: unknown }[] = []
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const answer = answers.shift()
    if (answer === undefined) {
      return { deny: 'The person dismissed the question.' }
    }

    return { result: { questions: e.questions, answers: { [e.questions[0]?.question ?? '']: answer } } }
  })
  const fields = ['checkpointAt', 'reminderBefore', 'pastCheckpoint', 'reminderText', 'stopCheckText', 'continuePrompt']
  // The rows stand in for the ones /config lists; only their keys matter here.
  on('config.list', () => ({ value: fields.map(field => ({ key: `autonomous.${field}` })) as never }))
  on('config.set', (_, e) => {
    saved.push({ key: e.key, value: e.value })

    return { value: e.value }
  })

  return saved
}

test('Configure saves a new checkpoint and keeps the reminder', async ($, on) => {
  const saved = dialog(on, ['Checkpoint and reminder', '80', 'Keep 5 points'])

  const r = await $.command.run({ ...RUN, args: 'configure' })
  expect(r.text).toBe('**Saved.**\n\nThe checkpoint is at 80% of the context window, and the reminder comes 5 points before it.')
  expect(saved).toEqual([{ key: 'autonomous.checkpointAt', value: '80' }])
})

test('Configure gives the running session the new levels', async ($, on) => {
  dialog(on, ['Checkpoint and reminder', '75', 'Default, 5 points'])
  beneath(on, 100_000)

  await $.command.run({ ...RUN, args: 'on' })
  await $.command.run({ ...RUN, args: 'configure' })
  expect((await $.command.run({ ...RUN, args: 'info' })).text).toContain(
    '- **Reminder:** At 70% of the context window\n- **Checkpoint:** At 75% of the context window',
  )
})

test('Configure saves a new stop check text', async ($, on) => {
  const saved = dialog(on, ['Texts that Claude receives', 'Stop check text', 'Stop only when the task is done.'])

  expect((await $.command.run({ ...RUN, args: 'configure' })).text).toBe(
    '**Saved.**\n\nThe stop check text is now "Stop only when the task is done.".',
  )
  expect(saved).toEqual([{ key: 'autonomous.stopCheckText', value: 'Stop only when the task is done.' }])
})

test('Configure restores the default text and refuses levels that do not fit', { options: { reminderText: 'Hand over now.' } }, async ($, on) => {
  const saved = dialog(on, ['Texts that Claude receives', 'Reminder text', 'Restore the default', 'Checkpoint and reminder', '10', '20'])

  expect((await $.command.run({ ...RUN, args: 'configure' })).text).toContain('**Saved.**\n\nThe reminder text is now "Autonomous mode:')
  expect(saved).toEqual([{ key: 'autonomous.reminderText', value: '' }])

  expect((await $.command.run({ ...RUN, args: 'configure' })).text).toContain('Nothing was changed.')
  expect(saved).toHaveLength(1)
})

test('Configure changes nothing when the question is dismissed', async ($, on) => {
  const saved = dialog(on, [])

  expect((await $.command.run({ ...RUN, args: 'configure' })).text).toBe('**Nothing was changed.**\n\nThe question was dismissed.')
  expect(saved).toHaveLength(0)
})

test('Draws its output with the title in its colour and notes in the warning colour', async $ => {
  const text =
    '**Autonomous mode is on.**\n\n- **Reminder:** At 80% of the context window\n\n' +
    '**Note:** The context usage is already at 82%, so the reminder comes with the next tool call.'
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({
      plugin: 'autonomous',
      component: 'CommandOutput',
      requestId: 'm1',
      surface,
      props: { command: 'autonomous', args: 'on', text, isErrored: false },
    })
    expect((await ui.find({ type: 'Text', text: /^Autonomous mode is on\.$/ }))?.props).toMatchObject({ bold: true, color: 'success' })
    expect((await ui.find({ type: 'Text', text: /^Note: The context usage/ }))?.props).toMatchObject({ color: 'warning' })
    expect((await ui.find({ type: 'Markdown' }))?.props).toMatchObject({ text: '- **Reminder:** At 80% of the context window' })
    await ui.unmount()
  }
})

test('Turns on with saved numbers only when they are valid', { options: { checkpointAt: 'soon' } }, async ($, on) => {
  beneath(on, 100_000)

  const r = await $.command.run({ ...RUN, args: 'on' })
  expect(r.text).toContain('The saved checkpoint, "soon", is not a number.')
  expect(r.text).toContain('Nothing was changed.')
  expect((await $.command.run({ ...RUN, args: 'info' })).text).toContain('The saved checkpoint, "soon", is not a number.')

  expect((await $.command.run({ ...RUN, args: 'on 80 5' })).text).toContain('Autonomous mode is on.')
})
