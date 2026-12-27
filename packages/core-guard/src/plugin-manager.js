/**
 * Isolated Plugin Manager with error boundaries and persisted toggle state.
 * Plugins cannot mutate CipherGap's vendored files or bypass RateLimitGuard.
 */

const ENABLED_KEY_PREFIX = "plugin_enabled:";

export class PluginManager {
  /**
   * @param {{
   *   store: import('./local-store.js').LocalStore,
   *   guard: import('./rate-limit-guard.js').RateLimitGuard,
   *   bridge: object,
   *   logger?: { warn?: (...args: any[]) => void, error?: (...args: any[]) => void },
   * }} deps
   */
  constructor({ store, guard, bridge, logger = console }) {
    this.store = store;
    this.guard = guard;
    this.bridge = bridge;
    this.logger = logger;
    this._registry = new Map();
    this._mounted = new Map();
  }

  register(plugin) {
    if (!plugin?.id || typeof plugin.mount !== "function") {
      throw new TypeError("Plugin requires an `id` string and a `mount(ctx)` function.");
    }
    if (this._registry.has(plugin.id)) {
      throw new Error(`Plugin already registered: ${plugin.id}`);
    }
    this._registry.set(plugin.id, {
      id: plugin.id,
      title: plugin.title ?? plugin.id,
      titleFa: plugin.titleFa ?? plugin.title ?? plugin.id,
      description: plugin.description ?? "",
      defaultEnabled: plugin.defaultEnabled !== false,
      mount: plugin.mount,
      unmount: typeof plugin.unmount === "function" ? plugin.unmount : null,
    });
  }

  async isEnabled(id) {
    const def = this._registry.get(id);
    if (!def) return false;
    const saved = await this.store.get(`${ENABLED_KEY_PREFIX}${id}`);
    return typeof saved === "boolean" ? saved : def.defaultEnabled;
  }

  async list() {
    const out = [];
    for (const def of this._registry.values()) {
      out.push({
        id: def.id,
        title: def.title,
        titleFa: def.titleFa,
        description: def.description,
        enabled: await this.isEnabled(def.id),
        mounted: this._mounted.has(def.id),
      });
    }
    return out;
  }

  _buildContext(id) {
    return Object.freeze({
      pluginId: id,
      guard: this.guard,
      store: this.store,
      bridge: this.bridge,
    });
  }

  async enable(id) {
    const def = this._registry.get(id);
    if (!def) throw new Error(`Unknown plugin: ${id}`);
    await this.store.set(`${ENABLED_KEY_PREFIX}${id}`, true);
    if (!this._mounted.has(id)) {
      await this._mountOne(def);
    }
  }

  async disable(id) {
    const def = this._registry.get(id);
    if (!def) throw new Error(`Unknown plugin: ${id}`);
    await this.store.set(`${ENABLED_KEY_PREFIX}${id}`, false);
    await this._unmountOne(id);
  }

  async _mountOne(def) {
    try {
      const cleanup = await def.mount(this._buildContext(def.id));
      this._mounted.set(def.id, typeof cleanup === "function" ? cleanup : def.unmount);
      return true;
    } catch (err) {
      this.logger?.error?.(`[PluginManager] Failed to mount ${def.id}:`, err);
      return false;
    }
  }

  async _unmountOne(id) {
    const cleanup = this._mounted.get(id);
    this._mounted.delete(id);
    if (typeof cleanup === "function") {
      try {
        await cleanup();
      } catch (err) {
        this.logger?.warn?.(`[PluginManager] Error unmounting ${id}:`, err);
      }
    }
  }

  async mountAll() {
    const results = {};
    for (const def of this._registry.values()) {
      if (await this.isEnabled(def.id)) {
        results[def.id] = await this._mountOne(def);
      } else {
        results[def.id] = false;
      }
    }
    return results;
  }

  async unmountAll() {
    for (const id of [...this._mounted.keys()]) {
      await this._unmountOne(id);
    }
  }
}
