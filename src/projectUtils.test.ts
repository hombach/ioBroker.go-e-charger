import { strict as assert } from "node:assert";
import type * as utils from "@iobroker/adapter-core";
import { ProjectUtils } from "./lib/projectUtils";

interface Calls {
	created: string[];
	extended: string[];
	objectReads: string[];
	writes: { id: string; val: unknown; ack: boolean }[];
}

function fakeAdapter(
	existingObjects: string[] = [],
	state: ioBroker.State | null = { val: 1, ack: true, ts: 0, lc: 0, from: "test" },
): { adapter: utils.AdapterInstance; calls: Calls } {
	const calls: Calls = { created: [], extended: [], objectReads: [], writes: [] };
	const adapter = {
		setObjectNotExistsAsync: (id: string) => {
			calls.created.push(id);
			return Promise.resolve();
		},
		extendObject: (id: string) => {
			calls.extended.push(id);
			return Promise.resolve();
		},
		getObjectAsync: (id: string) => {
			calls.objectReads.push(id);
			return Promise.resolve(existingObjects.includes(id) ? { _id: id } : null);
		},
		getStateAsync: () => Promise.resolve(state),
		setState: (id: string, state: { val: unknown; ack: boolean }) => {
			calls.writes.push({ id, val: state.val, ack: state.ack });
			return Promise.resolve();
		},
		log: { debug: () => {}, error: () => {} },
	} as unknown as utils.AdapterInstance;
	return { adapter, calls };
}

describe("ProjectUtils object-existence cache", () => {
	it("creates an object only on the first write", async () => {
		const { adapter, calls } = fakeAdapter();
		const pu = new ProjectUtils(adapter);
		await pu.checkAndSetValueNumber("a.b", 1);
		await pu.checkAndSetValueNumber("a.b", 2);
		await pu.checkAndSetValue("a.c", "x");
		await pu.checkAndSetValue("a.c", "y");
		assert.deepEqual(calls.created, ["a.b", "a.c"]);
	});

	it("is shared by all helpers of one adapter instance, but not across instances", async () => {
		const one = fakeAdapter();
		await new ProjectUtils(one.adapter).checkAndSetValueBoolean("x", true);
		await new ProjectUtils(one.adapter).checkAndSetValueBoolean("x", false);
		assert.deepEqual(one.calls.created, ["x"]);
		const two = fakeAdapter();
		await new ProjectUtils(two.adapter).checkAndSetValueBoolean("x", true);
		assert.deepEqual(two.calls.created, ["x"]);
	});

	it("always merges in forceMode", async () => {
		const { adapter, calls } = fakeAdapter();
		const pu = new ProjectUtils(adapter);
		await pu.checkAndSetValueNumber("a", 1, "-", undefined, "value", false, false, true);
		await pu.checkAndSetValueNumber("a", 1, "-", undefined, "value", false, false, true);
		assert.deepEqual(calls.extended, ["a", "a"]);
		assert.deepEqual(calls.created, []);
	});

	it("is reset after the TTL", async () => {
		const { adapter, calls } = fakeAdapter();
		const pu = new ProjectUtils(adapter);
		const realNow = Date.now;
		try {
			await pu.checkAndSetValueNumber("a", 1);
			const later = realNow() + 3_600_001;
			Date.now = () => later;
			await pu.checkAndSetValueNumber("a", 1);
		} finally {
			Date.now = realNow;
		}
		assert.deepEqual(calls.created, ["a", "a"]);
		assert.equal(calls.writes.length, 2, "the value is written again after the TTL as well");
	});

	it("getStateValue reads the object DB only until the object is known", async () => {
		const { adapter, calls } = fakeAdapter(["s"]);
		const pu = new ProjectUtils(adapter);
		assert.equal(await pu.getStateValue("s"), 1);
		assert.equal(await pu.getStateValue("s"), 1);
		assert.deepEqual(calls.objectReads, ["s"]);
		await pu.checkAndSetValueNumber("t", 5);
		await pu.getStateValue("t");
		assert.deepEqual(calls.objectReads, ["s"], "objects created by checkAndSet* are known");
		assert.equal(await pu.getStateValue("missing"), null);
		assert.equal(await pu.getStateValue("missing"), null);
		assert.deepEqual(calls.objectReads, ["s", "missing", "missing"], "missing objects are not cached");
	});
});

describe("ProjectUtils write-on-change", () => {
	it("skips identical values of read-only states and writes changed ones", async () => {
		const { adapter, calls } = fakeAdapter();
		const pu = new ProjectUtils(adapter);
		for (const v of [1, 1, 2, 2, 1]) {
			await pu.checkAndSetValueNumber("n", v);
		}
		assert.deepEqual(
			calls.writes.map(w => w.val),
			[1, 2, 1],
		);
		assert.ok(calls.writes.every(w => w.ack));
	});

	it("handles NaN, 0/-0 and booleans", async () => {
		const { adapter, calls } = fakeAdapter();
		const pu = new ProjectUtils(adapter);
		await pu.checkAndSetValueNumber("n", Number.NaN);
		await pu.checkAndSetValueNumber("n", Number.NaN);
		await pu.checkAndSetValueNumber("n", 0);
		await pu.checkAndSetValueNumber("n", -0);
		await pu.checkAndSetValueBoolean("b", false);
		await pu.checkAndSetValueBoolean("b", false);
		await pu.checkAndSetValueBoolean("b", true);
		assert.equal(calls.writes.filter(w => w.id === "n").length, 3, "NaN once, 0, then -0 (Object.is)");
		assert.deepEqual(
			calls.writes.filter(w => w.id === "b").map(w => w.val),
			[false, true],
		);
	});

	it("ignores undefined/null/empty values as before", async () => {
		const { adapter, calls } = fakeAdapter();
		const pu = new ProjectUtils(adapter);
		await pu.checkAndSetValueNumber("n", undefined as unknown as number);
		await pu.checkAndSetValueBoolean("b", null as unknown as boolean);
		await pu.checkAndSetValue("s", "   ");
		assert.equal(calls.writes.length, 0);
		await pu.checkAndSetValue("s", "a");
		await pu.checkAndSetValue("s", "a");
		await pu.checkAndSetValue("s", "b");
		assert.deepEqual(
			calls.writes.map(w => w.val),
			["a", "b"],
		);
	});

	it("always writes writeable states (Settings.*), so a user write with ack=false is acknowledged", async () => {
		const { adapter, calls } = fakeAdapter();
		const pu = new ProjectUtils(adapter);
		await pu.checkAndSetValueBoolean("Wallbox_0.Settings.ChargeNOW", false, "-", "switch", true);
		await pu.checkAndSetValueBoolean("Wallbox_0.Settings.ChargeNOW", false, "-", "switch", true);
		assert.equal(calls.writes.length, 2);
	});

	it("keeps dontUpdate semantics: no write while a state exists", async () => {
		const { adapter, calls } = fakeAdapter();
		const pu = new ProjectUtils(adapter);
		await pu.checkAndSetValueNumber("Wallbox_0.Settings.ChargeCurrent", 6, "-", "A", "level", true, true);
		assert.equal(calls.writes.length, 0);
	});

	it("writes again after forgetValue (state written directly, e.g. reset to null on an outage)", async () => {
		const { adapter, calls } = fakeAdapter();
		const pu = new ProjectUtils(adapter);
		await pu.checkAndSetValueBoolean("Wallbox_0.Power.ChargingAllowed", true);
		await pu.checkAndSetValueNumber("Wallbox_0.Power.Charge", 5);
		await pu.checkAndSetValueNumber("Wallbox_1.Power.Charge", 5);
		pu.forgetValue("Wallbox_0.Power.ChargingAllowed");
		await pu.checkAndSetValueBoolean("Wallbox_0.Power.ChargingAllowed", true);
		pu.forgetValue("Wallbox_0.");
		await pu.checkAndSetValueNumber("Wallbox_0.Power.Charge", 5);
		await pu.checkAndSetValueNumber("Wallbox_1.Power.Charge", 5);
		assert.deepEqual(
			calls.writes.map(w => w.id),
			[
				"Wallbox_0.Power.ChargingAllowed",
				"Wallbox_0.Power.Charge",
				"Wallbox_1.Power.Charge",
				"Wallbox_0.Power.ChargingAllowed",
				"Wallbox_0.Power.Charge",
			],
		);
	});
});

describe("ProjectUtils isLikeEmpty", () => {
	const pu = new ProjectUtils(fakeAdapter().adapter);
	const cases: [unknown, boolean][] = [
		[null, true],
		[undefined, true],
		["", true],
		["   ", true],
		['"[]{}"', true],
		[{}, true],
		[[], true],
		[[[], {}], true],
		[{ val: 0 }, false],
		[{ val: false }, false],
		[{ val: null, ack: true, ts: 0 }, false],
		[0, false],
		[false, false],
		["x", false],
		[[0], false],
		[{ a: 1 }, false],
	];
	for (const [input, expected] of cases) {
		it(JSON.stringify(input) ?? String(input), () => {
			assert.equal(pu.isLikeEmpty(input), expected);
		});
	}
});

describe("ProjectUtils dontUpdate: seed or acknowledge settings on startup", () => {
	const st = (val: unknown, ack: boolean): ioBroker.State => ({ val, ack, ts: 0, lc: 0, from: "test" }) as ioBroker.State;
	const id = "Wallbox_0.Settings.Charge3Phase";
	const cc = "Wallbox_0.Settings.ChargeCurrent";

	it("writes the default with ack=true for a fresh state", async () => {
		const { adapter, calls } = fakeAdapter([], null);
		await new ProjectUtils(adapter).checkAndSetValueBoolean(id, false, "-", "switch", true, true);
		assert.deepEqual(calls.writes, [{ id, val: false, ack: true }]);
	});

	it("writes the default with ack=true when val is null or undefined", async () => {
		for (const val of [null, undefined]) {
			const { adapter, calls } = fakeAdapter([], st(val, false));
			await new ProjectUtils(adapter).checkAndSetValueBoolean(id, false, "-", "switch", true, true);
			assert.deepEqual(calls.writes, [{ id, val: false, ack: true }]);
		}
	});

	it("writes the default when the stored value has the wrong type", async () => {
		const { adapter, calls } = fakeAdapter([], st("abc", true));
		await new ProjectUtils(adapter).checkAndSetValueNumber(cc, 6, "-", "A", "level", true, true);
		assert.deepEqual(calls.writes, [{ id: cc, val: 6, ack: true }]);
	});

	it("confirms a valid unacknowledged user value with ack=true", async () => {
		const { adapter, calls } = fakeAdapter([], st(true, false));
		await new ProjectUtils(adapter).checkAndSetValueBoolean(id, false, "-", "switch", true, true);
		assert.deepEqual(calls.writes, [{ id, val: true, ack: true }]);
		const num = fakeAdapter([], st(16, false));
		await new ProjectUtils(num.adapter).checkAndSetValueNumber(cc, 6, "-", "A", "level", true, true);
		assert.deepEqual(num.calls.writes, [{ id: cc, val: 16, ack: true }]);
	});

	it("does not rewrite a valid acknowledged value", async () => {
		const { adapter, calls } = fakeAdapter([], st(false, true));
		await new ProjectUtils(adapter).checkAndSetValueBoolean(id, true, "-", "switch", true, true);
		assert.equal(calls.writes.length, 0);
	});
});
