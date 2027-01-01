import type { Context } from '@opencode/plugin/tui/context'

import { shortPath } from '../src/words.ts'
import { limitsOf, modelName, pricesOf } from './prices.ts'
import type { ModelFacts } from './prices.ts'
import type { Known } from './watch.ts'

type Settings = { auto?: boolean; buffer?: number | string }
type Shelved = ReturnType<typeof pricesOf> & { models: Map<string, ModelFacts> }

/** How long the models and the settings of a folder are taken to be the same. */
const FRESH = 60_000

/** What opencode knows beside the sessions: its models with their limits and prices, its settings, its skills. */
export class Shelf {
  private readonly context: Context
  private readonly onChange: () => void
  private readonly models = new Map<string, { at: number; shelved: Shelved }>()
  private readonly settings = new Map<string, { at: number; found: Settings }>()

  constructor(context: Context, onChange: () => void) {
    this.context = context
    this.onChange = onChange
  }

  known(session: string, model: string | undefined): Known {
    const { data, ui, app } = this.context
    const info = data.session.get(session)
    const directory = info?.location.directory
    const { table, sizes, models } = this.modelsIn(directory)
    // The next request goes to the model that is selected.
    const next = ui.model.current()
    const facts = (next && models.get(modelName({ providerID: next.providerID, id: next.modelID }))) ?? models.get(model ?? '')
    return {
      facts: {
        window: 0, ...(facts && limitsOf(facts, this.settingsIn(directory))), agent: `opencode ${app.version}`,
        usd: data.session.cost(session), skillSources: this.skillsIn(directory),
      },
      prices: table, sizes, undoneFrom: info?.revert?.messageID,
    }
  }

  private modelsIn(directory: string | undefined): Shelved {
    const { model } = this.context.data.location
    const at = directory === undefined ? undefined : { directory }
    const kept = this.models.get(directory ?? '')
    if (kept !== undefined && Date.now() - kept.at < FRESH && kept.shelved.models.size > 0) return kept.shelved
    const list = model.list(at) as unknown as ModelFacts[] | undefined
    if (list === undefined) void model.sync(at).then(this.onChange, () => undefined)
    const shelved = { ...pricesOf(list ?? []), models: new Map((list ?? []).map(one => [modelName(one), one])) }
    this.models.set(directory ?? '', { at: Date.now(), shelved })
    return shelved
  }

  private settingsIn(directory: string | undefined): Settings {
    const kept = this.settings.get(directory ?? '')
    if (kept !== undefined && Date.now() - kept.at < FRESH) return kept.found
    this.settings.set(directory ?? '', { at: Date.now(), found: kept?.found ?? {} })
    void this.context.client.config.get(directory === undefined ? {} : { location: { directory } }).then(entries => {
      const found: Settings = {}
      for (const entry of entries) {
        if (entry.type !== 'document') continue
        const { auto, buffer } = entry.info.compaction ?? {}
        Object.assign(found, auto !== undefined && { auto }, buffer !== undefined && { buffer })
      }
      this.settings.set(directory ?? '', { at: Date.now(), found })
      if (found.auto !== kept?.found.auto || found.buffer !== kept?.found.buffer) this.onChange()
    }).catch(() => undefined)
    return kept?.found ?? {}
  }

  /** The folder that each skill is kept in. */
  private skillsIn(directory: string | undefined): Record<string, string> {
    const list = this.context.data.location.skill.list(directory === undefined ? undefined : { directory }) ?? []
    return Object.fromEntries(list.map(({ name, path }) => [name, shortPath(path.replace(/\/[^/]+\/SKILL\.md$/i, ''))]))
  }
}
