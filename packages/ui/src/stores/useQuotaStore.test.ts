import { beforeEach, describe, expect, mock, test } from "bun:test"
import type { ProviderResult } from "@/types"
import { installFakeRuntimeFetch, resetFakeRuntimeFetch } from "@/lib/test-runtime-fetch"

let runtimeKey = "url:https://instance-a"
let isInitialized = true
// The Host resolves every quota read through a workspace: `/api/quota/providers`
// rejects a request with no `workspaceId`, so a store instance without one can
// answer nothing. The fixtures below report themselves ready the same way the
// real boot does, with the catalog's workspace published.
const workspaceId: string = "ws-quota-test"
const fetched: string[] = []

type StubPayload = { usageDropdownProviders: string[] } | { extensions: never[] } | ProviderResult
let quotaRequestsFail = false
// The saved "show in Work Status" list; an empty array is every provider unchecked.
let savedDropdown: string[] = ["claude"]
let quotaFails = false;
// What `/api/quota/providers` names; null answers 500, as a restarting OpenCode does.
let configuredProviders: string[] | null = []
let listGate: Promise<void> | null = null
// Holds a quota request open until the test lets it answer.
let quotaGate: (() => Promise<void>) | null = null
const json = (body: StubPayload) => new Response(
  JSON.stringify(body),
  { status: 200, headers: { "content-type": "application/json" } },
)

// Spread the real modules so the overrides stay a patch: `mock.module` is
// process-global, and a partial replacement would break every other module
// that imports something else from these files.
const runtimeSwitch = await import("@/lib/runtime-switch")
mock.module("@/lib/runtime-switch", () => ({ ...runtimeSwitch, getRuntimeKey: () => runtimeKey }))

// The seam handler keys on the URL pathname: query parameters (workspaceId)
// ride in the URL now, so path assertions stay on the plain route.
let claudeGateForSwitch: Promise<void> | null = null
const quotaTransport = async (path: string): Promise<Response> => {
  const pathname = path.split("?")[0]
  fetched.push(pathname)
  if (quotaRequestsFail) throw new Error("network down")
  if (pathname.startsWith("/api/config/settings")) return json({ usageDropdownProviders: savedDropdown })
  // The extensions' usage providers, read beside the settings; none installed here.
  if (pathname === "/api/quota/extensions") return json({ extensions: [] })
  if (pathname === "/api/quota/providers" && listGate) await listGate
  if (pathname === "/api/quota/providers") return configuredProviders ? Response.json({ providers: configuredProviders }) : new Response("{}", { status: 500 })
  if (pathname === "/api/quota/claude" && claudeGateForSwitch) await claudeGateForSwitch
  if (quotaGate) await quotaGate()
  // A reachable instance reporting a provider failure, which is different
  // from the transport failure `quotaRequestsFail` models.
  if (quotaFails) return json({ providerId: "claude", providerName: "Claude", ok: false, configured: true, error: "authentication failed", usage: null, fetchedAt: 2 })
  return json({ providerId: "claude", providerName: "Claude", ok: true, configured: true, usage: null, fetchedAt: 1 })
}

installFakeRuntimeFetch(quotaTransport)

const configStoreModule = await import("@/stores/useConfigStore")
mock.module("@/stores/useConfigStore", () => ({
  ...configStoreModule,
  useConfigStore: { ...configStoreModule.useConfigStore, getState: () => ({ isInitialized, workspaceId }) },
}))

const { useQuotaStore } = await import("./useQuotaStore")
// The store's own loaders, restored after a test that stubs them.
const realLoadSettings = useQuotaStore.getState().loadSettings
const realLoadExtensionProviders = useQuotaStore.getState().loadExtensionProviders
// Dynamic imports are deliberate in this module-loading test: mocks must be installed before the store and persistence modules initialize.
const { invalidateSettingsCache } = await import("@/lib/persistence")

describe("Usage quotas are loaded once per ready instance", () => {
  beforeEach(() => {
    resetFakeRuntimeFetch()
    installFakeRuntimeFetch(quotaTransport)
    runtimeKey = "url:https://instance-a"
    isInitialized = true
    fetched.length = 0
    quotaRequestsFail = false
    savedDropdown = ["claude"]
    configuredProviders = ["claude"]
    useQuotaStore.getState().resetForRuntimeSwitch()
    invalidateSettingsCache()
  })

  test("nothing is fetched while the instance has not reported itself initialised", async () => {
    isInitialized = false
    await useQuotaStore.getState().ensureLoadedForRuntime()

    expect(fetched).toHaveLength(0)
    expect(useQuotaStore.getState().loadedRuntimeKey).toBeNull()

    // The instance finishes starting up: the same call now performs the load
    // that a mount-time fetch would have answered "nothing configured".
    isInitialized = true
    await useQuotaStore.getState().ensureLoadedForRuntime()

    expect(fetched.length).toBeGreaterThan(0)
    expect(useQuotaStore.getState().results.length).toBeGreaterThan(0)
  })

  test("an authoritatively empty provider selection is an answered read, not an unread one", async () => {
    // Every provider unchecked in the usage dropdown. Returning before the
    // phase write left the panel saying "usage has not loaded" forever.
    // The instance's saved list is empty. The settings read is stubbed so the
    // test does not depend on the shared settings cache; what it checks is the
    // phase write for a selection that is authoritatively empty.
    useQuotaStore.setState({
      savedDropdownProviderIds: [],
      dropdownProviderIds: [],
      loadSettings: async () => undefined,
      loadExtensionProviders: async () => undefined,
    })
    try {
      await useQuotaStore.getState().ensureLoadedForRuntime()
    } finally {
      useQuotaStore.setState({ loadSettings: realLoadSettings, loadExtensionProviders: realLoadExtensionProviders })
    }

    const state = useQuotaStore.getState()
    expect(state.phase).toBe("ready")
    expect(state.loadedRuntimeKey).toBe(runtimeKey)
    expect(state.lastUpdated).not.toBeNull()
    expect(state.results).toEqual([])
    // Nothing to ask for means no provider was asked about.
    expect(fetched.some((path) => path === "/api/quota/claude")).toBe(false)
  })

  test("a saved selection naming only removed providers resolves empty and counts as answered", async () => {
    savedDropdown = ["google", "antigravity"]
    await useQuotaStore.getState().ensureLoadedForRuntime({ refresh: true })

    const state = useQuotaStore.getState()
    expect(state.dropdownProviderIds).toEqual([])
    expect(state.phase).toBe("ready")
    expect(state.loadedRuntimeKey).toBe(runtimeKey)
    expect(state.lastUpdated).not.toBeNull()
    expect(fetched.filter((path) => path.startsWith("/api/quota/") && path !== "/api/quota/extensions")).toEqual([])
  })

  test("a second ask for the same instance does not refetch", async () => {
    await useQuotaStore.getState().ensureLoadedForRuntime()
    const afterFirst = fetched.length
    await useQuotaStore.getState().ensureLoadedForRuntime()

    expect(fetched.length).toBe(afterFirst)
  })

  test("a switch drops the previous instance's quotas and reloads for the new one", async () => {
    await useQuotaStore.getState().ensureLoadedForRuntime()
    expect(useQuotaStore.getState().results.length).toBeGreaterThan(0)

    useQuotaStore.getState().resetForRuntimeSwitch()
    expect(useQuotaStore.getState().results).toEqual([])
    expect(useQuotaStore.getState().lastUpdated).toBeNull()

    runtimeKey = "url:https://instance-b"
    fetched.length = 0
    await useQuotaStore.getState().ensureLoadedForRuntime()

    expect(fetched.length).toBeGreaterThan(0)
    expect(useQuotaStore.getState().loadedRuntimeKey).toBe("url:https://instance-b")
  })

  test("a quota still in flight for the previous instance cannot land in the new one", async () => {
    const pending = useQuotaStore.getState().fetchProviderQuota("claude")
    useQuotaStore.getState().resetForRuntimeSwitch()
    await pending

    expect(useQuotaStore.getState().results).toEqual([])
  })

  test("a transient runtime key loads nothing", async () => {
    runtimeKey = "mobile-disconnected"
    await useQuotaStore.getState().ensureLoadedForRuntime()

    expect(fetched).toHaveLength(0)
  })

  test("a failed load is not recorded as loaded, so the next ask retries it", async () => {
    quotaRequestsFail = true
    await useQuotaStore.getState().ensureLoadedForRuntime()

    expect(useQuotaStore.getState().loadedRuntimeKey).toBeNull()

    quotaRequestsFail = false
    fetched.length = 0
    await useQuotaStore.getState().ensureLoadedForRuntime()

    expect(fetched.length).toBeGreaterThan(0)
    expect(useQuotaStore.getState().loadedRuntimeKey).toBe("url:https://instance-a")
  })

  test("concurrent asks share one load", async () => {
    await Promise.all([
      useQuotaStore.getState().ensureLoadedForRuntime(),
      useQuotaStore.getState().ensureLoadedForRuntime(),
    ])

    expect(fetched.filter((path) => path === "/api/quota/claude")).toHaveLength(1)
  })

  test("a switch drops the previous instance's display settings", async () => {
    await useQuotaStore.getState().ensureLoadedForRuntime()
    expect(useQuotaStore.getState().dropdownProviderIds).toEqual(["claude"])
    useQuotaStore.getState().setDisplayMode("remaining")

    useQuotaStore.getState().resetForRuntimeSwitch()

    // `dropdownProviderIds` decides which providers get queried, so carrying it
    // over would ask the new instance through the old one's selection.
    expect(useQuotaStore.getState().dropdownProviderIds.length).toBeGreaterThan(1)
    expect(useQuotaStore.getState().displayMode).toBe("usage")
  })
})

describe("Quotas are requested only for providers with a credential", () => {
  const requested = () => fetched.filter((path) => path.startsWith("/api/quota/") && path !== "/api/quota/providers" && path !== "/api/quota/extensions")

  beforeEach(() => {
    resetFakeRuntimeFetch()
    installFakeRuntimeFetch(quotaTransport)
    fetched.length = 0
    quotaRequestsFail = false
    quotaFails = false
    configuredProviders = ["claude", "github-copilot-addon"]
    useQuotaStore.getState().resetForRuntimeSwitch()
  })

  test("one list read replaces a request per unconfigured provider, and they still have results", async () => {
    await useQuotaStore.getState().fetchAllQuotas()

    expect(requested()).toEqual(["/api/quota/claude"])
    const { results } = useQuotaStore.getState()
    expect(results.find((entry) => entry.providerId === "claude")?.configured).toBe(true)
    expect(results.find((entry) => entry.providerId === "codex")).toMatchObject({ configured: false, usage: null, error: "Not configured" })
  })

  test("a provider list that failed is one error, not a request per provider", async () => {
    // A failed catalog read used to fan out to every provider, which turned one
    // outage into 26 failure rows. "Could not say" is an error state, never an
    // authoritative "nothing is configured".
    configuredProviders = null
    const answered = await useQuotaStore.getState().fetchQuotas(["claude", "codex"])

    expect(answered).toBe(false)
    expect(requested()).toEqual([])
    expect(useQuotaStore.getState().phase).toBe("error")
    expect(useQuotaStore.getState().error).toBe("Quota provider catalog unavailable")
  })

  test("a removed credential clears the sample and the error of the account it belonged to", async () => {
    await useQuotaStore.getState().fetchQuotas(["claude"])
    useQuotaStore.setState({ refreshErrors: { claude: "boom" }, error: "boom" })
    configuredProviders = []
    await useQuotaStore.getState().fetchQuotas(["claude"])

    const state = useQuotaStore.getState()
    expect(state.results.find((entry) => entry.providerId === "claude")?.configured).toBe(false)
    expect(state.refreshErrors).toEqual({})
    expect(state.error).toBeNull()
  })

  test("an instance with no credentials counts as answered, so the load is not retried", async () => {
    configuredProviders = []
    await useQuotaStore.getState().ensureLoadedForRuntime()

    expect(useQuotaStore.getState().loadedRuntimeKey).toBe(runtimeKey)
    expect(requested()).toEqual([])
  })

  test("a load whose configured providers all failed stays unloaded, so the next ask retries", async () => {
    configuredProviders = ["claude"]
    quotaRequestsFail = false
    const failing = useQuotaStore.getState().fetchProviderQuota
    useQuotaStore.setState({ fetchProviderQuota: async () => false })
    await useQuotaStore.getState().ensureLoadedForRuntime()
    useQuotaStore.setState({ fetchProviderQuota: failing })

    expect(useQuotaStore.getState().loadedRuntimeKey).toBeNull()
  })

  test("overlapping loads share one list read and show as loading while it runs", async () => {
    let release = () => { }
    listGate = new Promise((resolve) => { release = resolve })
    const load = useQuotaStore.getState().fetchAllQuotas()
    const second = useQuotaStore.getState().fetchAllQuotas()
    await Promise.resolve()

    expect(useQuotaStore.getState().isLoading).toBe(true)
    release()
    listGate = null
    await Promise.all([load, second])
    expect(fetched.filter((path) => path === "/api/quota/providers")).toHaveLength(1)
    expect(useQuotaStore.getState().isLoading).toBe(false)
  })

  test("an instance with no credentials stops showing as loading", async () => {
    configuredProviders = []
    await useQuotaStore.getState().fetchQuotas(["claude"])

    expect(useQuotaStore.getState().isLoading).toBe(false)
  })

  test("an account switch goes straight to the provider it names", async () => {
    configuredProviders = []
    await useQuotaStore.getState().fetchQuotas(["claude"], { invalidate: true })

    expect(fetched).toEqual(["/api/quota/claude"])
  })
})

describe("A provider-account switch re-reads the trackers", () => {
  beforeEach(() => {
    resetFakeRuntimeFetch()
    installFakeRuntimeFetch(quotaTransport)
    runtimeKey = "url:https://instance-a"
    isInitialized = true
    fetched.length = 0
    quotaRequestsFail = false
    quotaFails = false
    quotaGate = null
    configuredProviders = ["claude"]
    useQuotaStore.getState().resetForRuntimeSwitch()
  })

  test("a switch to an account whose fetch fails does not keep showing the old account's usage", async () => {
    // The failure mode this guards: after a switch the numbers did not move, so
    // the credential looked unchanged. They did not move because the new
    // account's fetch failed and the old account's sample was preserved.
    await useQuotaStore.getState().ensureLoadedForRuntime()
    expect(useQuotaStore.getState().results.some((r) => r.providerId === "claude")).toBe(true)

    quotaFails = true
    await useQuotaStore.getState().fetchQuotas(["claude"], { invalidate: true })

    // The old account's sample is gone; what remains is this account's failure.
    const entry = useQuotaStore.getState().results.find((r) => r.providerId === "claude")
    expect(entry?.usage).toBeNull()
    expect(entry?.ok).toBe(false)
    expect(useQuotaStore.getState().refreshErrors.claude).toBeTruthy()
  })

  test("a periodic refresh still preserves the last sample when a fetch fails", async () => {
    // The other half of the rule: a blip must not blank a surface showing real
    // numbers for the same account.
    await useQuotaStore.getState().ensureLoadedForRuntime()
    const before = useQuotaStore.getState().results.find((r) => r.providerId === "claude")

    quotaFails = true
    await useQuotaStore.getState().fetchQuotas(["claude"])

    const after = useQuotaStore.getState().results.find((r) => r.providerId === "claude")
    expect(after?.fetchedAt).toBe(before?.fetchedAt)
    expect(useQuotaStore.getState().refreshErrors.claude).toBeTruthy()
  })

  test("a switch does not reuse a request in flight for the previous account", async () => {
    await useQuotaStore.getState().ensureLoadedForRuntime()
    fetched.length = 0

    // The stub resolves synchronously, so the in-flight request is stood in for
    // with one that has not answered yet. What matters is that the switch does
    // not hand back that request's promise.
    let release = (): void => { }
    const gate = new Promise<void>((resolve) => { release = resolve })
    claudeGateForSwitch = gate
    try {
      const superseded = useQuotaStore.getState().fetchProviderQuota("claude")
      // The real transport chain awaits auth-header merging before the gated
      // request reaches it; the switch must find that request in flight.
      for (let step = 0; step < 30; step += 1) await Promise.resolve()
      const afterSwitch = useQuotaStore.getState().fetchProviderQuota("claude", true)

      release()
      expect(await superseded).toBe(false)
      expect(await afterSwitch).toBe(true)
      expect(useQuotaStore.getState().refreshErrors.claude).toBeUndefined()
      // Two requests: the switch asked again rather than waiting for the first.
      expect(fetched.filter((path) => path === "/api/quota/claude")).toHaveLength(2)
    } finally {
      claudeGateForSwitch = null
    }
  })

  test("the provider stays fetching while the request that superseded another is still out", async () => {
    const releases: Array<() => void> = []
    quotaGate = () => new Promise<void>((resolve) => { releases.push(resolve) })

    // The switch aborts the first request, which settles at once while the
    // replacement is still waiting on the network.
    const superseded = useQuotaStore.getState().fetchProviderQuota("claude")
    const afterSwitch = useQuotaStore.getState().fetchProviderQuota("claude", true)
    expect(await superseded).toBe(false)
    expect(useQuotaStore.getState().isFetchingProvider.claude).toBe(true)

    while (releases.length === 0) await new Promise((resolve) => setTimeout(resolve, 0))
    releases[0]()
    await afterSwitch
    expect(useQuotaStore.getState().isFetchingProvider.claude).toBe(false)
  })
})
