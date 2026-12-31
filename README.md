# Full Context

**Visualize the context window of your agentic coders while you work.**

![One row of small colored squares under a coding agent's prompt](assets/bar.png)

Full Context adds a row of squares under your coding agent's prompt that maps the context window from its first token to its last. Each square is a slice of the window, colored by what fills it. It runs in Claude Code today: see [Compatibility](#compatibility) for other agents.

- **Point at a square** to see what it holds, how big it is and what it has cost.
- **Click a square** to enlarge it.
- **Run `/fullcontext`** to see a more complete view.


<!--
The video goes here. On github.com, open this file in the editor and drag in an MP4 (H.264, up to 10 MB). GitHub puts a link where you drop it: keep that link on a line of its own under the heading, and delete this note and both comment marks.

## Demo

-->

## Compatibility

| Agent | Status | Tested with | Conditions |
| --- | --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/overview) | ✅ Supported | 2.1.358 on Linux, inside and outside tmux | The one-line install needs 2.1.275 or later. Pointing and clicking need fullscreen mode. |
| Claude Code on macOS and Windows | ❔ Untested | – | – |
| Codex CLI | ❌ Not supported | – | – |
| OpenCode | ❌ Not supported | – | – |

Agents that are not listed are not supported.

## Install

### Claude Code

Type this at the prompt in Claude Code:

```
/plugin install fullcontext --marketplace ida314/fullcontext
```

Answer `y` to add the marketplace, then press Enter to install it for yourself in every project. The bar appears under the prompt. From a shell, this does the same:

```sh
claude plugin install fullcontext --marketplace ida314/fullcontext
```

Pointing and clicking need Claude Code's [fullscreen mode](https://code.claude.com/docs/en/fullscreen). If the squares do not react, run `/tui fullscreen` once.

**To update it,** type `/plugin marketplace update fullcontext`. Other sessions that are already open get the new version with `/reload-plugins`. To have it updated for you, run `/plugin`, go to **Marketplaces**, select `fullcontext` and turn on auto-update.

**To remove it,** run `claude plugin marketplace remove fullcontext`. That removes the mod too.

## Reading the bar

The first square holds the first tokens of the last request, and free space comes last. How much each square stands for depends on the window and your terminal: with a 200k window and room for 120 squares, it is about 1,700 tokens. Blocks such as the system prompt always get at least one square, regardless of their size.

A square that holds several things takes the color of what fills most of it.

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

This is how it works in Claude Code:

- **Order:** Claude Code records each request in the session's transcript, as a list of fingerprints of the messages it sent. Full Context matches those with the messages themselves, so the order on the bar is the order the model got.
- **Sizes:** the total of each request is the API's own count. A message added on its own is therefore exact. Where several were added together, the split between them is an estimate, marked `~`.
- **Costs:** each item is priced by whether it was read from the prompt cache, written to it or neither, at Anthropic's list prices for your model. On a subscription, this is what the same use would cost on the API, not something you are charged.
- **Prices:** they come from Anthropic's public pricing page, checked once a day. Each card shows their date. A model that is not on the page shows "no price".
- **Missing replies:** a transcript can lack some of the model's replies. Their cost is then worked out from the requests around them, and the full view says for how many.

## What leaves your machine

Full Context reads the session's transcript on your own disk and sends it nowhere. It makes two kinds of request:

- Once a day, it fetches Anthropic's public [pricing page](https://platform.claude.com/docs/en/about-claude/pricing). That request says nothing about you or your session.
- If you press **count exactly** in the full view, Claude Code has the API count your context, as it does for `/context`.

## Good to know

- It draws in the terminal, for the main conversation. Subagents have windows of their own, which it does not show.
- Without fullscreen mode or a mouse, the bar and `/fullcontext` still work.
- A card takes rows above the prompt, so the conversation moves up while one is open. The `[-]` beside a card hides them, and `ctrl+x ctrl+a` brings them back.
- In terminals narrower than 110 columns, the pane opens above the prompt instead of beside the conversation, and the bar stands under your own status line instead of above it.
- Claude Code hides the rows under the prompt while it asks for a permission, and the bar with them.
- The model's thinking shows only its size, because the transcript does not hold its text.
- In the system prompt, the labels "fixed" and "editable" are Full Context's own. Claude Code does not report that.

### If the bar says "order unavailable"

Full Context depends on the request records in the transcript, and their format is not documented, so a new version of Claude Code can change it. When the records are missing or do not match, the bar gives the reason and shows only how full the window is, instead of guessing. Update Full Context first. If that does not help, [open an issue](https://github.com/ida314/fullcontext/issues/new?template=bug.yml) with the reason it gives.

## Contributing

Bug reports and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
