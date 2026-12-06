import { describe, expect, it, vi } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import plugin, { isUsableModelList } from "./server";

interface ModelsEntry {
  id: string;
  displayName: string;
}

type ModelsFn = (input: { providerId: string }) => Promise<{
  models: ModelsEntry[];
  selectedOnlyModels: ModelsEntry[];
}>;

function modelEntry(id: string): ModelsEntry {
  return { id, displayName: id };
}

function createHarness(models: ModelsFn): { bb: BbPluginApi; catalog: () => Promise<unknown> } {
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
  const bb = {
    settings: {
      define: () => ({
        get: async () => ({ autoOpen: true }),
      }),
    },
    storage: {
      kv: {
        get: async () => [],
        set: async () => {},
      },
    },
    sdk: {
      providers: {
        catalog: async () => [
          { id: "provider-a", displayName: "Provider A", enabled: true, pluginEnabled: true },
        ],
        models,
      },
    },
    rpc: {
      register: (
        _contract: unknown,
        registered: Record<string, (input: unknown) => Promise<unknown>>,
      ) => {
        for (const [name, handler] of Object.entries(registered)) handlers.set(name, handler);
      },
    },
    log: { debug: vi.fn() },
  };
  return {
    bb: bb as unknown as BbPluginApi,
    catalog: () => handlers.get("catalog")!(null),
  };
}

describe("plugin server", () => {
  it("retries a provider whose model fetch failed instead of caching the failure", async () => {
    let fail = true;
    const models = vi.fn(async (): Promise<{
      models: ModelsEntry[];
      selectedOnlyModels: ModelsEntry[];
    }> => {
      if (fail) throw new Error("gateway busy");
      return { models: [modelEntry("alpha")], selectedOnlyModels: [] };
    });
    const { bb, catalog } = createHarness(models);
    await plugin(bb);

    const empty = (await catalog()) as { providers: { models: { id: string }[] }[] };
    expect(empty.providers[0]?.models).toEqual([]);

    fail = false;
    const recovered = (await catalog()) as { providers: { models: { id: string }[] }[] };
    expect(recovered.providers[0]?.models.map((entry) => entry.id)).toEqual(["alpha"]);
    expect(models).toHaveBeenCalledTimes(2);
  });

  it("keeps serving a successful model list from cache within the TTL", async () => {
    const models = vi.fn(async () => ({
      models: [modelEntry("alpha")],
      selectedOnlyModels: [],
    }));
    const { bb, catalog } = createHarness(models);
    await plugin(bb);

    await catalog();
    const second = (await catalog()) as { providers: { models: { id: string }[] }[] };

    expect(second.providers[0]?.models.map((entry) => entry.id)).toEqual(["alpha"]);
    expect(models).toHaveBeenCalledTimes(1);
  });

  it("treats an empty or failed model list as not cacheable", () => {
    expect(isUsableModelList({ models: [], more: [] })).toBe(false);
    expect(isUsableModelList({ models: [{ id: "alpha", displayName: "alpha", reasoning: [] }], more: [] })).toBe(true);
    expect(isUsableModelList({ models: [], more: [{ id: "extra", displayName: "extra", reasoning: [] }] })).toBe(true);
  });
});
