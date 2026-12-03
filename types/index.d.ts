/**
 * The stage of the current checkpoint cycle: Claude works below the reminder
 * level, has received the reminder, or the plugin is compacting.
 */
export type Phase = 'working' | 'reminded' | 'compacting'

/** Autonomous mode as the session holds it. */
export type Mode = {
  isOn: boolean
  /** Percentage of the context window at which the checkpoint comes. */
  checkpointAt: number
  /** Percentage points before the checkpoint at which the reminder comes. */
  reminderBefore: number
  phase: Phase
  /** Whether Claude has been told that autonomous mode is on, with its levels. */
  isAnnounced: boolean
}

declare module 'claude-code' {
  interface PluginState {
    autonomous: { mode: Shaped<Mode> }
  }
}
