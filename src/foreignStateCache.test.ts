import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ForeignStateCache, type ForeignStateCacheAdapter } from "./lib/foreignStateCache";

interface FakeAdapterHarness {
	adapter: ForeignStateCacheAdapter;
	objects: Map<string, ioBroker.Object>;
	states: Map<string, ioBroker.State | null>;
	objectReads: string[];
	stateReads: string[];
	subscribed: string[];
	unsubscribed: string[];
	warnings: string[];
	errors: string[];
	failOnStateRead?: Set<string>;
}

function createHarness(): FakeAdapterHarness {
	const objects = new Map<string, ioBroker.Object>();
	const states = new Map<string, ioBroker.State | null>();
	const objectReads: string[] = [];
	const stateReads: string[] = [];
	const subscribed: string[] = [];
	const unsubscribed: string[] = [];
	const warnings: string[] = [];
	const errors: string[] = [];
	const failOnStateRead = new Set<string>();

	const adapter: ForeignStateCacheAdapter = {
		getForeignObjectAsync(id: string) {
			objectReads.push(id);
			return Promise.resolve(objects.get(id) ?? null);
		},
		getForeignStateAsync(id: string) {
			stateReads.push(id);
			if (failOnStateRead.has(id)) {
				return Promise.reject(new Error(`read failed for ${id}`));
			}
			return Promise.resolve(states.get(id) ?? null);
		},
		subscribeForeignStates(pattern: string) {
			subscribed.push(pattern);
		},
		unsubscribeForeignStates(pattern: string) {
			unsubscribed.push(pattern);
		},
		log: {
			warn(message: string) {
				warnings.push(message);
			},
			error(message: string) {
				errors.push(message);
			},
		},
	};

	return { adapter, objects, states, objectReads, stateReads, subscribed, unsubscribed, warnings, errors, failOnStateRead };
}

function makeState(val: ioBroker.StateValue, ts = 1_700_000_000_000, ack = true): ioBroker.State {
	return { val, ack, ts, lc: ts, from: "system.adapter.test.0" };
}

describe("ForeignStateCache", () => {
	it("subscribes and seeds deduplicated non-empty foreign IDs once, then serves reads from memory with zero DB calls", async () => {
		const h = createHarness();
		h.objects.set("pv.0.power", {
			_id: "pv.0.power",
			type: "state",
			common: { name: "PV", type: "number", role: "value.power", read: true, write: false },
			native: {},
		});
		h.objects.set("house.0.load", {
			_id: "house.0.load",
			type: "state",
			common: { name: "Load", type: "number", role: "value.power", read: true, write: false },
			native: {},
		});
		h.objects.set("bat.0.soc", {
			_id: "bat.0.soc",
			type: "state",
			common: { name: "SoC", type: "number", role: "value.battery", read: true, write: false },
			native: {},
		});

		const initialSoc = makeState(72, 1_700_000_123_456);
		h.states.set("pv.0.power", makeState(4500));
		h.states.set("house.0.load", makeState(0));
		h.states.set("bat.0.soc", initialSoc);

		const cache = new ForeignStateCache(h.adapter);
		await cache.init(["  pv.0.power ", "", "   ", undefined, null, "house.0.load", "pv.0.power", "bat.0.soc"]);

		assert.deepEqual(h.subscribed, ["pv.0.power", "house.0.load", "bat.0.soc"]);
		assert.deepEqual(h.stateReads, ["pv.0.power", "house.0.load", "bat.0.soc"]);
		assert.deepEqual(h.objectReads, ["pv.0.power", "house.0.load", "bat.0.soc"]);
		assert.equal(h.warnings.length, 0);

		// Simulate 10 polling cycles: zero additional DB reads
		for (let i = 0; i < 10; i++) {
			assert.equal(cache.getValue("pv.0.power"), 4500);
			assert.equal(cache.getValue("  pv.0.power  "), 4500);
			assert.equal(cache.getValue("house.0.load"), 0, "falsy numeric 0 is preserved");
			const soc = cache.getState("bat.0.soc");
			assert.equal(soc?.val, 72);
			assert.equal(soc?.ts, 1_700_000_123_456, "timestamp preserved for staleness checks");
		}
		assert.equal(h.stateReads.length, 3, "no repeated getForeignStateAsync calls during polling");
		assert.equal(h.objectReads.length, 3, "no repeated getForeignObjectAsync calls during polling");
	});

	it("updates values and timestamps on onStateChange and clears deleted states to null", async () => {
		const h = createHarness();
		h.objects.set("bat.0.soc", {
			_id: "bat.0.soc",
			type: "state",
			common: { name: "SoC", type: "number", role: "value.battery", read: true, write: false },
			native: {},
		});
		h.states.set("bat.0.soc", makeState(50, 1000));

		const cache = new ForeignStateCache(h.adapter);
		await cache.init(["bat.0.soc"]);

		assert.equal(cache.handleStateChange("untracked.0.state", makeState(99, 2000)), false);
		assert.equal(cache.getState("untracked.0.state"), null);

		assert.equal(cache.handleStateChange("bat.0.soc", makeState(88, 5000)), true);
		assert.equal(cache.getValue("bat.0.soc"), 88);
		assert.equal(cache.getState("bat.0.soc")?.ts, 5000);

		// State deleted -> null
		assert.equal(cache.handleStateChange("bat.0.soc", null), true);
		assert.equal(cache.getState("bat.0.soc"), null);
		assert.equal(cache.getValue("bat.0.soc"), null);

		// Undefined also clears to null
		assert.equal(cache.handleStateChange("bat.0.soc", makeState(60, 6000)), true);
		assert.equal(cache.handleStateChange("bat.0.soc", undefined), true);
		assert.equal(cache.getState("bat.0.soc"), null);
	});

	it("avoids duplicate subscribeForeignStates for alreadySubscribedIds while still tracking and seeding them", async () => {
		const h = createHarness();
		h.objects.set("grid.0.power", {
			_id: "grid.0.power",
			type: "state",
			common: { name: "Grid", type: "number", role: "value.power", read: true, write: false },
			native: {},
		});
		h.states.set("grid.0.power", makeState(-1200, 3000));

		const cache = new ForeignStateCache(h.adapter);
		await cache.init(["grid.0.power"], new Set(["grid.0.power"]));

		assert.deepEqual(h.subscribed, [], "already subscribed elsewhere");
		assert.equal(cache.isTracked("grid.0.power"), true);
		assert.equal(cache.getValue("grid.0.power"), -1200);

		assert.equal(cache.handleStateChange("grid.0.power", makeState(-800, 4000)), true);
		assert.equal(cache.getValue("grid.0.power"), -800);

		cache.dispose();
		assert.deepEqual(h.unsubscribed, [], "does not unsubscribe IDs owned by another subsystem");
	});

	it("warns once on missing foreign objects, isolates read errors, and unsubscribes + clears on dispose", async () => {
		const h = createHarness();
		h.objects.set("good.0.val", {
			_id: "good.0.val",
			type: "state",
			common: { name: "Good", type: "number", role: "value", read: true, write: false },
			native: {},
		});
		h.states.set("good.0.val", makeState(123));
		h.failOnStateRead?.add("broken.0.val");

		const cache = new ForeignStateCache(h.adapter);
		await cache.init(["missing.0.val", "broken.0.val", "good.0.val"]);

		assert.equal(h.warnings.length, 2, "missing.0.val and broken.0.val warned once at startup");
		assert.equal(h.errors.length, 1, "broken.0.val error logged without aborting good.0.val");
		assert.equal(cache.getValue("missing.0.val"), null);
		assert.equal(cache.getValue("broken.0.val"), null);
		assert.equal(cache.getValue("good.0.val"), 123);

		cache.dispose();
		assert.deepEqual(h.unsubscribed, ["missing.0.val", "broken.0.val", "good.0.val"]);
		assert.equal(cache.getValue("good.0.val"), null);
		assert.equal(cache.isTracked("good.0.val"), false);
	});

	it("eliminates periodic asyncGetForeignState/asyncGetForeignStateVal and polling getStateValue reads from main.ts", () => {
		const mainSource = readFileSync(join(__dirname, "main.ts"), "utf8");
		const count = (needle: string): number => mainSource.split(needle).length - 1;
		assert.equal(count("asyncGetForeignState"), 0, "no periodic asyncGetForeignState/asyncGetForeignStateVal calls left in main.ts");
		assert.equal(count("getStateValue(`Wallbox_${iWB}.Power.Charge`)"), 1, "Power.Charge only read once on offline startup");
		assert.equal(count("getStateValue(`Wallbox_${iWB}.statistics.chargedEnergy`)"), 1, "chargedEnergy only read once on offline startup");
		assert.equal(count("getStateValue(`Wallbox_${iWB}.Power.ChargingAllowed`)"), 1, "ChargingAllowed only read once on offline startup");
	});
});
