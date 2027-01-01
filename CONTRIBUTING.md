# Contributing

Bug reports, ideas and pull requests are welcome.

- **Bugs:** use the issue form. Never attach a transcript, because it holds your whole conversation.
- **Small fixes** can go straight to a pull request.
- **Larger changes:** open an issue first, so that we agree on the change before you spend time on it.

## Running it

```sh
git clone https://github.com/ida314/fullcontext
cd fullcontext
claude --plugin-dir .
```

That starts a session with your copy loaded, in place of an installed one, and saving a file reloads it.

- **opencode:** add the folder's full path to `plugins` in `~/.config/opencode/opencode.json`. After a change, run `opencode service restart` and start opencode again.
- **Codex CLI:** run `codex mcp add fullcontext -- node "$PWD/codex/server.ts"`, then choose Full Context in `/statusline`. Start Codex again after a change.

Before you open a pull request, run the same checks as GitHub does, and the type check:

```sh
claude plugin validate .
claude plugin test .
npx --package typescript@5 tsc -p .
```

The type check needs types that Claude Code writes to `.claude-plugin/types/` when it first loads your copy. What is in `opencode/` and `codex/` has one of its own:

```sh
npm install --no-save --ignore-scripts typescript@5 @types/node@22 @opencode/plugin@2.5.1 @opentui/core@0.9 @opentui/solid@0.9 solid-js@1.9
npx tsc -p opencode
npx tsc -p codex
```

## Where things are

- `hooks/` draws in Claude Code. `register.tsx` is everything on the screen, and `pulse.tsx` is the blinking square.
- `opencode/` is the plugin for opencode.
  - `server.ts` runs in opencode's server. With `recorder.ts` and `record.ts`, it puts on record what each request held, and `rpc.ts` is how the terminal asks for that.
  - `tui.tsx` draws. `watch.ts`, `reader.ts`, `stored.ts` and `shape.ts` turn the records and opencode's own messages into the contents of the window, and `shelf.ts` and `prices.ts` get prices and limits.
- `codex/` is the footer for Codex CLI.
  - `server.ts` is the program that Codex starts, `provider.ts` answers what it asks, and `footer.ts` draws.
  - `thread.ts`, `session.ts` and `items.ts` turn the session's file into the contents of the window.
- `src/` holds the logic, most of it for every agent. Only `live.ts` talks to Claude Code, and the rest is plain code that tests can call directly.
  - `follow.ts`, `parts.ts`, `tokens.ts` and `ledger.ts` turn Claude Code's transcript into the contents of the window.
  - `account.ts` fits sizes to what the API counted, and adds up what each item has cost.
  - `bar.ts` and `palette.ts` lay out and color the squares.
  - `detail.ts`, `cards.ts`, `pane.ts` and `segment.ts` word the cards and the pane, and `texts.ts` reads back what was sent.
  - `pricing.ts` and `money.ts` work out costs.
- `tests/` runs against sessions made up in `transcript.ts`, `opencode-session.ts` and `codex-session.ts`.

## Conventions

- Branch from `main`, and keep each pull request to one change.
- Write commit subjects as `area: what it does`, such as `bar: fix the last square`.
- Add a test for any behavior you change, with made-up data. Never commit a real transcript.
- Add no dependencies. The mod runs as it is, without a build step.
- Do not guess. Mark an estimate with `~`, and where something cannot be known, say that it is unavailable.
- Draw only with characters that every monospace font has, and check colors in a terminal with 256 colors too.
- Leave `version` as it is in `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json` and `package.json`. All three go up with each release, which is how an agent knows there is an update.
