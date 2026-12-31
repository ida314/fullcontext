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

That starts a session with your copy loaded, and saving a file reloads it. If you also have Full Context installed, turn that one off first with `claude plugin disable fullcontext@fullcontext`.

Before you open a pull request, run the same checks as GitHub does, and the type check:

```sh
claude plugin validate .
claude plugin test .
npx --package typescript@5 tsc -p .
```

The type check needs types that Claude Code writes to `.claude-plugin/types/` when it first loads your copy.

## Where things are

- `hooks/` draws. `register.tsx` is everything on the screen, and `pulse.tsx` is the blinking square.
- `src/` holds the logic. Only `live.ts` talks to Claude Code, and the rest is plain code that tests can call directly.
  - `follow.ts`, `parts.ts`, `tokens.ts` and `ledger.ts` turn the transcript into the contents of the window.
  - `bar.ts` and `palette.ts` lay out and color the squares.
  - `detail.ts`, `cards.ts`, `pane.ts` and `segment.ts` word the cards and the pane, and `texts.ts` reads back what was sent.
  - `pricing.ts` and `money.ts` work out costs.
- `tests/` runs against sessions made up in `transcript.ts`.

## Conventions

- Branch from `main`, and keep each pull request to one change.
- Write commit subjects as `area: what it does`, such as `bar: fix the last square`.
- Add a test for any behavior you change, with made-up data. Never commit a real transcript.
- Add no dependencies. The mod runs as it is, without a build step.
- Do not guess. Mark an estimate with `~`, and where something cannot be known, say that it is unavailable.
- Draw only with characters that every monospace font has, and check colors in a terminal with 256 colors too.
- Leave `version` in `.claude-plugin/plugin.json` as it is. It goes up with each release, which is how Claude Code knows there is an update.
