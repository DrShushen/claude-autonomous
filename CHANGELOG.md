# Changelog

## 0.2.0 (2026-12-04)

- When Claude ends a turn before the reminder, the plugin sends Claude a stop check, after which Claude either confirms that it meant to stop or carries on. The setting `stopCheckText` holds the text of the stop check.
- When Claude ends a turn at the reminder level before a tool call has delivered the reminder, Claude receives the reminder in that turn, whereas the plugin previously submitted it as a prompt after the turn.
- The reminder text and the stop check text take the placeholders `{tokens}`, `{window}`, `{used}`, `{reminder}`, `{reminderTokens}` and `{checkpoint}`.
- The usage in `{used}` and in `/autonomous info` is rounded down to one decimal place.
- The note that tells Claude that autonomous mode is on also gives the reminder level in tokens.
- `/autonomous configure` offers the three texts under one choice, "Texts that Claude receives".

## 0.1.0 (2026-12-03)

First release.
