# autonomous

This [Claude Code](https://code.claude.com/docs) plugin lets a long session keep working by itself across compactions, which are Claude Code's summaries of the conversation that make room in the context window. With `/autonomous on`, you set a checkpoint, a share of the context window (85% by default), and a reminder level a few points before it (80% by default). When the context usage reaches the reminder level, Claude is told to write a handover file, which records the state of the work so that it can continue from there, and to end its turn. The plugin then compacts the conversation and starts a new turn, in which Claude reads the handover file and continues the work. A turn that Claude ends before the reminder would leave the session stalled until you return. In that case the plugin sends Claude a message (the stop check), after which Claude either confirms that it meant to stop or carries on with the work.

Without the plugin, Claude Code compacts a conversation only when the context window is nearly full (at 967,000 of 1,000,000 tokens, for example), and its summary can lose details that the work needs. The plugin brings the compaction forward and has Claude record the state of the work before it, so that a session can run unattended through several compactions.

## Example

Turning autonomous mode on:

```text
> /autonomous on
Autonomous mode is on.

- Reminder: At 80% of the context window
- Checkpoint: At 85% of the context window
- Past the checkpoint: Claude is reminded again with each tool call

After the reminder, Claude writes the handover file and ends its turn. The plugin then compacts the conversation and starts a new turn that continues the work.
```

When the context usage reaches 80% of the context window, Claude receives this reminder with the result of its next tool call:

```text
Autonomous mode: the context usage has reached 80.2% of the context window, and the checkpoint is at 85%. Finish the current step, write the handover file and end your turn. The session will then be compacted and continued automatically.
```

If Claude ends a turn before the reminder, it receives this stop check:

```text
Autonomous mode: you are stopping at 799,950 of 1,000,000 tokens (79.9%), before the reminder at 800,000 tokens (80%). The plugin compacts the conversation and continues the work only after the reminder, so if this turn ends now, the session will stall until the user returns. If you meant to stop, say so in a brief message. Otherwise, carry on with the work so that the compaction actually triggers.
```

After the compaction, the new turn starts with this prompt:

```text
Autonomous mode: the conversation was compacted at the checkpoint. Read the handover file that you wrote just before the compaction, and continue the work from there.
```

## Installation

The plugin relies on Claude Code's plugin function hooks, which are in early access and may change between releases (the plugin is tested with Claude Code 2.1.337).

To install it, enter this command at the prompt of a Claude Code session in a terminal:

```text
/plugin install autonomous --marketplace DrShushen/claude-autonomous
```

Claude Code then prompts you to confirm the new marketplace with `y`, choose a scope and confirm the settings. The plugin works in the current session as soon as the installation finishes. With the user scope, it also loads in all later sessions in every project, and autonomous mode stays off in each until you run `/autonomous on`.

From a shell, the equivalent command is:

```bash
claude plugin install autonomous --marketplace DrShushen/claude-autonomous
```

To uninstall the plugin, run `claude plugin uninstall autonomous@claude-autonomous`, and to remove the marketplace as well, run `claude plugin marketplace remove claude-autonomous`.

## Usage

| Command | Effect |
| --- | --- |
| `/autonomous on [checkpoint] [reminder]` | Turns autonomous mode on for the session, with the saved settings or the numbers given: `/autonomous on 85 5` puts the checkpoint at 85% of the context window and the reminder level 5 points before it |
| `/autonomous off` | Turns autonomous mode off |
| `/autonomous info`, or `/autonomous` alone | Shows whether autonomous mode is on, the context usage, the checkpoint, the reminder level and the settings |
| `/autonomous configure` | Changes the saved settings through a series of questions |

The command's output is Markdown, which Claude also receives. In the terminal and the apps, the plugin draws the output's title in colour (green for a change made, amber for one not made), notes in amber and the rest as Markdown.

The command takes effect immediately, even while Claude is in the middle of a turn. Numbers given to `/autonomous on` hold for the session only, whereas `/autonomous configure` changes the saved settings (and those of the running session, when autonomous mode is on).

The reminder does not name the handover file or its contents, so Claude follows the project's instructions on handovers (for example, to write `continue.md` in the task's folder). For a project without such instructions, name the file in the reminder text.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `checkpointAt` | 85 | Percentage of the context window at which the checkpoint lies |
| `reminderBefore` | 5 | How many percentage points before the checkpoint the reminder level lies |
| `pastCheckpoint` | `remind` | What happens when Claude keeps working past the checkpoint: `remind` reminds Claude again with each tool call, whereas `refuse` refuses every tool call except Write and Edit |
| `reminderText` | The reminder shown above | The text of the reminder, which can use the placeholders below |
| `stopCheckText` | The stop check shown above | The text of the stop check, which Claude receives when it ends a turn before the reminder (it can use the placeholders below) |
| `continuePrompt` | The prompt shown above | The prompt that starts the new turn after the compaction |

The reminder text and the stop check text can use these placeholders, shown here with their values at 799,950 of 1,000,000 tokens and the default levels:

| Placeholder | Stands for | Example |
| --- | --- | --- |
| `{tokens}` | The tokens in the context | 799,950 |
| `{window}` | The size of the context window in tokens | 1,000,000 |
| `{used}` | The tokens as a percentage of the window, rounded down to one decimal place | 79.9 |
| `{reminder}` | The reminder level as a percentage of the window | 80 |
| `{reminderTokens}` | The reminder level in tokens | 800,000 |
| `{checkpoint}` | The checkpoint as a percentage of the window | 85 |

Change the settings with `/autonomous configure`, or with `/plugin configure autonomous@claude-autonomous`, where an empty field stands for the default.

## How it works

- **Reminder:** after each tool call in the main conversation, the plugin gets the context usage, which is the figure that `/context` and the status line show. Once the usage reaches the reminder level, the plugin attaches the reminder to the tool's result as context that only Claude receives. If Claude ends its turn at the reminder level before a tool call has delivered the reminder, the plugin delivers the reminder through Claude Code's Stop hook, which runs when Claude is about to end a turn and can keep the turn going.
- **Stop check:** a turn that Claude ends before the reminder would leave the session stalled until you return, because the plugin compacts the conversation and continues the work only after the reminder. The plugin therefore uses the Stop hook to keep such a turn going with the stop check, after which Claude either confirms that it meant to stop or carries on. If Claude ends the turn again straight after the stop check, the turn ends, whereas Claude receives the stop check again if it ends the turn after further tool calls. Claude receives no stop check while background tasks (subagents, shell commands and monitors) or scheduled wake-ups will resume the session.
- **Compaction:** when Claude's turn ends after the reminder, the plugin compacts the conversation as `/compact` does, with instructions for the summary to keep the handover file's path. Claude Code does not allow a compaction while a turn runs, which is why the reminder includes the instruction to end the turn. The plugin's end-of-turn hook only marks the compaction as due, and a timer started with the session starts the compaction about a second later, once the turn has ended (the comment on `startCompactionTimer` in `hooks/checkpoint.ts` explains why, with an example).
- **Continuation:** once the compaction has finished, the plugin submits the prompt after compaction, which starts a new turn.
- **Claude Code's auto-compaction:** if Claude Code compacts the conversation first, the plugin submits the same prompt into the running turn.
- **State:** autonomous mode is saved with the transcript, so `/resume` brings it back.

## Limitations

- If Claude replies to the stop check without a tool call, the turn ends, even when the reply only says that Claude will carry on.
- Claude receives no stop check while a background task runs, so a task that never finishes, such as a server, leaves Claude without stop checks for as long as it runs.
- A turn that starts between the end of Claude's turn and the compaction (for example, a question you type) delays the compaction until that turn ends.
- The figures describe the context as of the last API response, so a large tool result counts only from Claude's next request onwards.
- The plugin tracks the main conversation only. Subagents have separate contexts, which Claude Code compacts by itself.
- If Claude keeps working after the reminder, the plugin can only remind Claude again or refuse tool calls, and Claude Code's auto-compaction remains the last resort.

## Development

To work on the plugin, clone the repository and use the plugin commands of the Claude Code CLI:

```bash
git clone https://github.com/DrShushen/claude-autonomous
cd claude-autonomous
claude plugin validate .   # Checks the manifests and the hooks module
claude plugin test .       # Runs tests/*.test.ts against the Claude Code engine
claude --plugin-dir .      # Starts a session with the plugin loaded from this folder
```

Type checking needs the plugin API types, which Claude Code writes to `.claude-plugin/types/` when an interactive session loads the plugin through `claude --plugin-dir .`. After such a session, run `npx -p typescript tsc -p .`.

To make a clone your installed copy, add it as a marketplace and install the plugin from it. Claude Code then loads the plugin directly from the clone, so your changes take effect after `/reload-plugins`:

```bash
claude plugin marketplace add /path/to/claude-autonomous
claude plugin install autonomous@claude-autonomous
```

## Licence

The plugin is available under the [MIT License](LICENSE).
