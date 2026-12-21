/**
 * Minimal adapter surface required by {@link ForeignStateCache}.
 */
export interface ForeignStateCacheAdapter {
	/** Checks whether a foreign object exists (one-time startup check). */
	getForeignObjectAsync(id: string): Promise<ioBroker.Object | null | undefined>;
	/** Reads the initial value of a foreign state once on startup. */
	getForeignStateAsync(id: string): Promise<ioBroker.State | null | undefined>;
	/** Subscribes to live updates of a foreign state. */
	subscribeForeignStates(pattern: string): void;
	/** Unsubscribes from live updates of a foreign state on unload. */
	unsubscribeForeignStates(pattern: string): void;
	/** Logger for missing-object warnings and read errors. */
	log: {
		/** Logs a warning. */
		warn(message: string): void;
		/** Logs an error. */
		error(message: string): void;
	};
}

/**
 * In-memory cache for configured foreign ioBroker states.
 *
 * Subscribes to each configured foreign state ID once at adapter startup, seeds its initial
 * value once via `getForeignStateAsync`, and keeps the full `ioBroker.State | null` (including
 * `val` and `ts`) up to date from `onStateChange`. Periodic polling loops then read from memory
 * without hitting `js-controller`.
 */
export class ForeignStateCache {
	private readonly adapter: ForeignStateCacheAdapter;
	private readonly states = new Map<string, ioBroker.State | null>();
	private readonly subscribedIds = new Set<string>();
	private readonly trackedIds = new Set<string>();

	/**
	 * Creates a new foreign-state cache bound to one adapter instance.
	 *
	 * @param adapter - Adapter (or test double) providing foreign state access and subscriptions.
	 */
	constructor(adapter: ForeignStateCacheAdapter) {
		this.adapter = adapter;
	}

	/**
	 * Subscribes to and seeds the given foreign state IDs once. Empty/whitespace IDs are ignored
	 * and duplicates are deduplicated. IDs already subscribed elsewhere (for example the grid
	 * meter state) can be passed in `alreadySubscribedIds` so they are still tracked and seeded
	 * here without issuing a duplicate `subscribeForeignStates` call.
	 *
	 * @param ids - Foreign state IDs to track.
	 * @param alreadySubscribedIds - Optional set of IDs already subscribed by another subsystem.
	 */
	async init(ids: readonly (string | undefined | null)[], alreadySubscribedIds?: ReadonlySet<string>): Promise<void> {
		const uniqueIds = new Set<string>();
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
			} catch (error) {
				this.states.set(id, null);
				this.adapter.log.error(`[ForeignStateCache] Error initializing foreign state ${id}: ${String(error)}`);
			}
		}
	}

	/**
	 * Handles an `onStateChange` event. Updates the cached state if `id` is tracked by this cache.
	 * A deleted state (`null` or `undefined`) clears the cached entry to `null`.
	 *
	 * @param id - Full state ID from `onStateChange`.
	 * @param state - New state object, or `null`/`undefined` when deleted.
	 * @returns `true` if `id` is tracked by this cache, `false` otherwise.
	 */
	handleStateChange(id: string, state: ioBroker.State | null | undefined): boolean {
		if (!this.trackedIds.has(id)) {
			return false;
		}
		this.states.set(id, state ?? null);
		return true;
	}

	/**
	 * Returns whether `id` is tracked by this cache.
	 *
	 * @param id - Full state ID.
	 * @returns `true` when tracked.
	 */
	isTracked(id: string): boolean {
		return this.trackedIds.has(id);
	}

	/**
	 * Returns the cached full state object (including `val` and `ts`), or `null` if unknown,
	 * unconfigured, or deleted.
	 *
	 * @param id - Configured foreign state ID (trimmed before lookup).
	 * @returns Cached `ioBroker.State` or `null`.
	 */
	getState(id: string | undefined | null): ioBroker.State | null {
		if (typeof id !== "string") {
			return null;
		}
		const trimmed = id.trim();
		if (!trimmed) {
			return null;
		}
		return this.states.get(trimmed) ?? null;
	}

	/**
	 * Returns the cached state value (`state.val`), or `null` if unknown, unconfigured, or deleted.
	 *
	 * @param id - Configured foreign state ID (trimmed before lookup).
	 * @returns Cached value or `null`.
	 */
	getValue(id: string | undefined | null): ioBroker.StateValue | null {
		return this.getState(id)?.val ?? null;
	}

	/**
	 * Unsubscribes all foreign states subscribed by this cache and clears all in-memory state.
	 */
	dispose(): void {
		for (const id of this.subscribedIds) {
			this.adapter.unsubscribeForeignStates(id);
		}
		this.subscribedIds.clear();
		this.trackedIds.clear();
		this.states.clear();
	}
}
