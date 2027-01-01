# Full Context

[![Checks](https://github.com/ida314/fullcontext/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/ida314/fullcontext/actions/workflows/checks.yml)
[![Version](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fida314%2Ffullcontext%2Fmain%2F.claude-plugin%2Fplugin.json&query=%24.version&label=version)](https://github.com/ida314/fullcontext/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Needs Claude Code 2.1.287 or later](https://img.shields.io/badge/Claude_Code-2.1.287%2B-d97757)](#claude-code)
[![Needs opencode 2.5.1 or later](https://img.shields.io/badge/opencode-2.5.1%2B-6b7280)](#opencode)
[![Needs Codex CLI 0.178.0 or later](https://img.shields.io/badge/Codex_CLI-0.178.0%2B-0f766e)](#codex-cli)

**See what fills your TUI agent's context window, in the order it was sent, and what each piece costs.**

![Recording of Full Context in a TUI agent. The pointer moves along the row of squares under the prompt, and a card gives the size and cost of each part: MCP servers, tools, system prompt, CLAUDE.md, skills, and a file that the agent read. A click on the yellow squares opens a pane that lists every skill. At the end, a card shows the free space and the room left before auto-compact](assets/demo.gif)

Full Context is a mod for TUI agents, the coding agents that run in your terminal. It adds one row of squares at the prompt that maps the context window from its first token to its last. Each square is a slice of the window, colored by what fills it. When a session fills up or gets expensive, you can see which file, tool output, skill or MCP server is behind it.

- **Point at a square** to see what it holds, how big it is and what it has cost in this session.
- **Click a square** to read what is in it: the file, the tool output, the system prompt.
- **Run `/fullcontext`** to see everything at once, largest first or in order.

**Supported agents:** Claude Code, [opencode](https://opencode.ai) and [Codex CLI](https://github.com/openai/codex), where it is the bar alone. See [Compatibility](#compatibility) for what each of them lacks and where it has been tested.

## Install

### Claude Code

Type this at the prompt in Claude Code 2.1.287 or later:

```
/plugin install fullcontext --marketplace ida314/fullcontext
```

Answer `y` to add the marketplace, then press Enter to install it for yourself in every project. The bar appears under the prompt.

From a shell, with Claude Code 2.1.292 or later, this does the same:

```sh
claude plugin install fullcontext --marketplace ida314/fullcontext
```

Pointing and clicking need Claude Code's [fullscreen mode](https://code.claude.com/docs/en/fullscreen). If the squares do not react, run `/tui fullscreen` once.

**To update it,** type `/plugin marketplace update fullcontext`. Other sessions that are already open get the new version with `/reload-plugins`. To have it updated for you, run `/plugin`, go to **Marketplaces**, select `fullcontext` and turn on auto-update.

**To remove it,** run `claude plugin marketplace remove fullcontext`. That removes the mod too.

### opencode

Run this in a shell, with opencode 2.5.1 or later. The second line interrupts whatever opencode is working on:

```sh
opencode plugin add github:ida314/fullcontext
opencode service restart
```

Then start opencode again. The bar appears above the prompt. In a session from before, it says "order unavailable" until your next message.

**To update it,** run `opencode plugin update github:ida314/fullcontext`. **To remove it,** run `opencode plugin remove github:ida314/fullcontext`. After either, run `opencode service restart` and start opencode again.

### Codex CLI

Run this in a shell, with Codex 0.178.0 or later and [Node.js](https://nodejs.org) 22.18 or later:

```sh
codex plugin marketplace add ida314/fullcontext
codex plugin add fullcontext@fullcontext
```

Then type `/statusline` in Codex, select **Choose a status line provider** and then **Full Context**. The bar takes the place of Codex's footer, so a second line shows what that has by default: the model, the folder and the thread's name. If it says "Status line unavailable" instead, check the version with `node --version`.

**To update it,** run `codex plugin marketplace upgrade fullcontext` and start Codex again.

**To remove it,** select **Default status line** in the same list. Then run `codex plugin remove fullcontext@fullcontext` and `codex plugin marketplace remove fullcontext`.

## What is using up my context window?

Point at the longest stretches of one color to find out. In the recording above, a real Claude Code session, the window holds:

- **Tool outputs:** about 94,600 tokens. Reading one file took 14,600 of them.
- **Skills:** about 10,700 tokens, only for the list of 57 installed skills.
- **`CLAUDE.md` and memory:** about 9,700 tokens.
- **MCP servers:** about 8,200 tokens.
- **The rest:** tool definitions, the system prompt and smaller items.

All of it is sent again with every request, at a lower price while the prompt cache is warm. When the cache goes cold, caching that whole window again would cost about $1.26 at API list prices.

## In Claude Code, why not just `/context`?

| | `/context` | Full Context |
| --- | --- | --- |
| When you see it | When you run it | While you work, under the prompt |
| Layout | A grid by category | One row, in the order the model got it |
| Cost of each item | – | What it cost in the last request and so far, and what caching it again would cost |
| Reading an item | – | Click it to read what was sent |

Keep `/context` for its advice on what to trim, which Full Context does not give.

## Compatibility

| Where | Status | Missing |
| --- | --- | --- |
| Claude Code in a terminal on Linux | ✅ Tested with 2.1.358, inside and outside tmux | – |
| opencode in a terminal on Linux | ✅ Tested with 2.5.1 and 2.7.0, inside tmux | No `c` (count exactly). No bar in `opencode mini`, which loads no plugins. On most models other than Claude, the position of the tools is not known |
| Codex CLI in a terminal on Linux | ✅ Tested with 0.178.0 and 0.180.0, inside tmux | The bar only, so no hover cards, no clicking, no `/fullcontext`, no costs and no `c`. Always 60 squares, whatever the terminal's width. On GPT-5.5, the position of the tools is not known |
| Any of them in a terminal on macOS and Windows | ❔ Not tested yet. If you try it, [say how it went](https://github.com/ida314/fullcontext/issues) | |
| The Claude desktop app and the VS Code panel | ❌ The bar is not drawn there. An editor's built-in terminal counts as a terminal | |
| Other agents | ❌ Not supported | |

## Reading the bar

![One row of small colored squares under a TUI agent's prompt](assets/bar.png)

The first square holds the first tokens of the last request, and free space comes last. How much each square stands for depends on the window and your terminal: with a 200k window and room for 120 squares, it is about 1,700 tokens. Blocks such as the system prompt always get at least one square, regardless of their size.

A square that holds several things takes the color of what fills most of it.

Some models get the tool definitions apart from the messages, so nothing tells whether those come before the system prompt or after it. They then stand at the left end, with a gap behind them, and their card says "Position not known".

| Color | What it is |
| --- | --- |
| Sky blue | Tool definitions |
| Mint | MCP servers: their tool definitions and instructions |
| Violet | System prompt |
| Dark magenta | Environment and reminders: what the agent adds by itself |
| Salmon | Instruction files, such as `CLAUDE.md`, and memory |
| Yellow | Skills: the list of them, and any that were loaded |
| Blue | Subagent types |
| Red | Compaction summary |
| Gold | Your messages |
| Green | The model's replies |
| Dark green | The model's thinking |
| Light grey | Tool calls |
| Grey | Tool outputs |
| White | A message that Full Context could not identify |
| Dark grey | Free space |
| Dark grey, hollow | Auto-compact reserve: the agent compacts the conversation before it gets here |

While inference is running, the first free square blinks. Hollow squares in a color are estimates of what has not been sent yet: before your first message, and just after a compaction.

### Point at a square

![A card above the prompt that describes one large tool output](assets/hover.png)

The first line says what the square holds, its size, its share of the window and what it has cost so far in this session. The rest says where it lies in the window, how much its type grew in the last turn, what it cost in the last request, what caching it again would cost, and details that depend on the type. For a tool output, that is the file or command, whether it failed, and whether it was cut short.

### Click a square

![A pane beside the conversation that lists what one square holds](assets/click.png)

A pane opens with everything in that part of the window, in order: each section of the system prompt, each tool definition, each file, message, tool call and output. Long calls and outputs start as one line, and **expand** shows them whole.

### The full view

**Full view** in that pane, or `/fullcontext`, shows the whole window at once: the room left before auto-compact and about how many turns that is, the state of the prompt cache, the cost so far, and every item by type, largest first. Each row starts with the token at which the item begins. This is also the place to find your own messages, which are usually too small to color a square.

Press `o` to see everything in order instead, and Esc to close it.

## Where the numbers come from

In Claude Code:

- **Order:** Claude Code records each request in the session's transcript, as a list of fingerprints of the messages it sent. Full Context matches those with the messages themselves, so the order on the bar is the order the model got.
- **Sizes:** the total of each request is the API's own count. A message added on its own is therefore exact. Where several were added together, the split between them is an estimate, marked `~`.
- **Costs:** each item is priced by whether it was read from the prompt cache, written to it or neither, at Anthropic's list prices for your model. On a subscription, this is what the same use would cost on the API, not something you are charged.
- **Prices:** they come from Anthropic's public pricing page, checked once a day. Each card shows their date. A model that is not on the page shows "no price".
- **Missing replies:** a transcript can lack some of the model's replies. Their cost is then worked out from the requests around them, and the full view says for how many.

In opencode:

- **Order:** Full Context sees each request as opencode builds it, and compares it with what leaves for the provider. If the two differ, the bar says "order unavailable".
- **Sizes:** the total of each request is the provider's own count, as opencode reports it. Splits are estimates, as above.
- **Costs:** they come from the prices opencode has for your model, so a free model shows $0. They start with the first request after you install Full Context.

In Codex CLI:

- **Order:** Codex records the instructions, tools and messages of each session in a file, as it sends them. Full Context reads that, follows compactions, forks and steps back to an earlier message, and cuts long outputs where Codex cuts them.
- **Sizes:** the total next to the bar is the count that Codex reports. With a `~`, it includes an estimate of what was added since.

## What leaves your machine

Full Context reads your session on your own computer and sends it nowhere. In opencode and Codex, it makes no requests over the internet. In Claude Code, it makes two kinds:

- Once a day, it fetches Anthropic's public [pricing page](https://platform.claude.com/docs/en/about-claude/pricing). That request says nothing about you or your session.
- If you press **count exactly** in the full view, Claude Code has the API count your context, as it does for `/context`.

It starts no programs, calls no model and leaves your prompts and tool calls as they are. What it saves depends on the agent:

- **Claude Code:** the prices and the window sizes it last saw.
- **opencode:** what each request held, as sizes, names and message ids, with the instructions, tool definitions and notes that opencode or a plugin added. What you and the model wrote is not copied. All of it is in opencode's own storage and is deleted 30 days after the session's last request. If you remove Full Context before that, it stays there.
- **Codex CLI:** nothing.

It runs with your permissions, so check that for yourself before you install it. For the [mod](https://code.claude.com/docs/en/plugins/mods/overview) in Claude Code, this lists every event it handles and every call it makes, without running it:

```sh
git clone https://github.com/ida314/fullcontext
claude plugin validate ./fullcontext
```

There are no dependencies and no build step: what is in `hooks/`, `opencode/`, `codex/` and `src/` is what runs.

## Good to know

In Claude Code:

- It draws in the terminal, for the main conversation. Subagents have windows of their own, which it does not show.
- Without fullscreen mode or a mouse, the bar and `/fullcontext` still work.
- A card takes rows above the prompt, so the conversation moves up while one is open. The `[-]` beside a card hides them, and `ctrl+x ctrl+a` brings them back.
- In terminals narrower than 110 columns, the pane opens above the prompt instead of beside the conversation, and the bar stands under your own status line instead of above it.
- Claude Code hides the rows under the prompt while it asks for a permission, and the bar with them.
- The model's thinking shows only its size, because the transcript does not hold its text.
- In the system prompt, the labels "fixed" and "editable" are Full Context's own. Claude Code does not report that.

In opencode:

- A card floats over the conversation, above the bar. A click opens the pane beside the conversation, and the prompt keeps the keys.
- The session of a subagent has a bar of its own.

In Codex CLI:

- While you look at a subagent, the bar shows the subagent's window.
- Codex starts a small Node.js program for each open session, which takes about 60 MB of memory.
- In terminals narrower than 80 columns, the totals go below the bar, and the last squares are left out if they do not fit.
- The auto-compact reserve begins where Codex compacts by default. If you set `model_auto_compact_token_limit` yourself, the bar does not know about it.
- On GPT-5.6 and GPT-5.5, Codex adds about 200 tokens of advice on plugins to the window as soon as you have any plugin. On GPT-6, it adds nothing.

### If the bar says "order unavailable"

Full Context depends on records that the agent keeps for itself, such as the transcript in Claude Code. Their format is not documented, so a new version of the agent can change it. When the records are missing or do not match, the bar gives the reason and shows only how full the window is, instead of guessing. Update Full Context first. If that does not help, [open an issue](https://github.com/ida314/fullcontext/issues/new?template=bug.yml) with the reason it gives.

## Contributing

Bug reports and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). If Full Context showed you something about your sessions that you did not know, a star helps other people find it.

## License

[MIT](LICENSE)
