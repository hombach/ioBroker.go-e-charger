"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ForeignStateCache = void 0;
class ForeignStateCache {
    adapter;
    states = new Map();
    subscribedIds = new Set();
    trackedIds = new Set();
    constructor(adapter) {
        this.adapter = adapter;
    }
    async init(ids, alreadySubscribedIds) {
        const uniqueIds = new Set();
        for (const rawId of ids) {
            if (typeof rawId !== "string") {
                continue;
            }
            const trimmed = rawId.trim();
            if (trimmed) {
                uniqueIds.add(trimmed);
            }
        }
        for (const id of uniqueIds) {
            this.trackedIds.add(id);
            try {
                if (!(await this.adapter.getForeignObjectAsync(id))) {
                    this.adapter.log.warn(`Foreign state object ${id} does not exist - waiting for updates`);
                }
                if (!alreadySubscribedIds?.has(id) && !this.subscribedIds.has(id)) {
                    this.adapter.subscribeForeignStates(id);
                    this.subscribedIds.add(id);
                }
                const initialState = await this.adapter.getForeignStateAsync(id);
                this.states.set(id, initialState ?? null);
            }
            catch (error) {
                this.states.set(id, null);
                this.adapter.log.error(`[ForeignStateCache] Error initializing foreign state ${id}: ${String(error)}`);
            }
        }
    }
    handleStateChange(id, state) {
        if (!this.trackedIds.has(id)) {
            return false;
        }
        this.states.set(id, state ?? null);
        return true;
    }
    isTracked(id) {
        return this.trackedIds.has(id);
    }
    getState(id) {
        if (typeof id !== "string") {
            return null;
        }
        const trimmed = id.trim();
        if (!trimmed) {
            return null;
        }
        return this.states.get(trimmed) ?? null;
    }
    getValue(id) {
        return this.getState(id)?.val ?? null;
    }
    dispose() {
        for (const id of this.subscribedIds) {
            this.adapter.unsubscribeForeignStates(id);
        }
        this.subscribedIds.clear();
        this.trackedIds.clear();
        this.states.clear();
    }
}
exports.ForeignStateCache = ForeignStateCache;
//# sourceMappingURL=foreignStateCache.js.map