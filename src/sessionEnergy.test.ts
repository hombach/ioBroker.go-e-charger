import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { join } from "node:path";
import type * as utils from "@iobroker/adapter-core";
import { apiV2OnlyStatusUrl, apiV2StatusUrl, normalizeStatusV2 } from "./lib/chargeManagerUtils";
import { DatapointWriter, sessionEnergyKWh, type DatapointTarget } from "./lib/datapoints";
import { ProjectUtils } from "./lib/projectUtils";

interface FakeAdapter {
	[key: string]: any;
	readCharger(iWB: number, wasOnline: boolean | null): Promise<void>;
	Read_ChargerAPIV2(iWB: number): Promise<void>;
}

const localRequire = createRequire(join(__dirname, "sessionEnergy.test.ts"));

// adapter-core exits when it is loaded outside an ioBroker installation, so load the adapter class with a stub
function loadAdapterFactory(): () => FakeAdapter {
	const loader = Module as unknown as { _load: (request: string, ...args: unknown[]) => unknown };
	const original = loader._load;
	const mainFile = localRequire.resolve("./main");
	loader._load = function (request: string, ...args: unknown[]): unknown {
		if (request === "@iobroker/adapter-core") {
			return {
				Adapter: class {
					on(): void {}
				},
			};
		}
		return original.call(this, request, ...args);
	};
	try {
		return localRequire(mainFile) as () => FakeAdapter;
	} finally {
		loader._load = original;
		delete localRequire.cache[mainFile];
	}
}

let adapterFactory: (() => FakeAdapter) | undefined;
function getAdapterFactory(): () => FakeAdapter {
	adapterFactory ??= loadAdapterFactory();
	return adapterFactory;
}

const v2Base: Record<string, unknown> = {
	...(JSON.parse(readFileSync(join(__dirname, "..", "test", "fixtures", "api-v2-status-core-60.4.json"), "utf8")) as Record<string, unknown>),
	car: 2,
};
const v1Base: Record<string, unknown> = {
	...(JSON.parse(readFileSync(join(__dirname, "..", "test", "fixtures", "api-v1-status-gemini-60.6-car4-release-withdrawn.json"), "utf8")) as Record<
		string,
		unknown
	>),
	rbc: 1,
	rbt: 1000,
};

type Mode = "v1" | "gen3" | "core";

interface Harness {
	adapter: FakeAdapter;
	control: { data: Record<string, unknown>; rejectFilter: boolean; disableV2: boolean };
	objects: Map<string, { type: string; common: Record<string, unknown> }>;
	values: Map<string, unknown>;
	requests: string[];
	errors: string[];
	id: string;
	sessionWrites(): { id: string; val: unknown; ack: boolean }[];
	poll(extra: Record<string, unknown>): Promise<void>;
}

function harness(mode: Mode): Harness {
	const adapter = getAdapterFactory()();
	const objects = new Map<string, { type: string; common: Record<string, unknown> }>();
	const values = new Map<string, unknown>();
	const writes: { id: string; val: unknown; ack: boolean }[] = [];
	const requests: string[] = [];
	const errors: string[] = [];
	const id = "Wallbox_1.statistics.sessionEnergy";
	const control = {
		data: {} as Record<string, unknown>,
		rejectFilter: false,
		disableV2: false,
	};
	const store = {
		setObjectNotExistsAsync: (name: string, obj: { type: string; common: Record<string, unknown> }) => {
			if (!objects.has(name)) {
				objects.set(name, obj);
			}
			return Promise.resolve();
		},
		extendObject: (name: string, obj: { type: string; common: Record<string, unknown> }) => {
			objects.set(name, obj);
			return Promise.resolve();
		},
		getObjectAsync: (name: string) => Promise.resolve(objects.get(name) ?? null),
		setState: (name: string, state: { val: unknown; ack: boolean }) => {
			values.set(name, state.val);
			writes.push({ id: name, ...state });
			return Promise.resolve();
		},
		log: { debug: () => {}, error: (message: string) => errors.push(message) },
	};
	Object.assign(adapter, {
		config: { wallBoxList: [{ ipAddress: "192.0.2.10" }, { ipAddress: "192.0.2.11" }] },
		wallboxInfoList: [{}, { HardwareMin3: mode !== "v1", ApiMode: mode === "core" ? "v2" : "v1", Reported: {}, ReleaseRejects: 0 }],
		projectUtils: new ProjectUtils(store as unknown as utils.AdapterInstance),
		datapointWriter: new DatapointWriter(store as DatapointTarget),
		log: {
			debug: () => {},
			info: () => {},
			warn: () => {},
			error: (message: string) => errors.push(message),
		},
		setWallboxHardwareLimits: () => {},
		wallboxLabel: () => "wallbox 1",
		writeRfidCards: () => Promise.resolve(),
		setUnlockedByRFID: () => Promise.resolve(),
		setState: store.setState,
		getObjectAsync: store.getObjectAsync,
		handleStatusReadFailure: (_iWB: number, error: unknown) => {
			errors.push(String(error));
			return Promise.resolve();
		},
		axiosInstance: {
			get: (url: string) => {
				requests.push(url);
				const parsed = new URL(url);
				if (parsed.pathname === "/status") {
					return Promise.resolve({ data: JSON.stringify(control.data) });
				}
				if (control.disableV2) {
					return Promise.reject(Object.assign(new Error("Not found"), { isAxiosError: true, response: { status: 404 } }));
				}
				const filter = parsed.searchParams.get("filter");
				if (filter !== null) {
					if (control.rejectFilter) {
						return Promise.reject(Object.assign(new Error("Bad request"), { isAxiosError: true, response: { status: 400 } }));
					}
					const selected: Record<string, unknown> = {};
					for (const key of filter.split(",")) {
						if (Object.prototype.hasOwnProperty.call(control.data, key)) {
							selected[key] = control.data[key];
						}
					}
					return Promise.resolve({ data: JSON.stringify(selected) });
				}
				return Promise.resolve({ data: JSON.stringify(control.data) });
			},
		},
	});
	return {
		adapter,
		control,
		objects,
		values,
		requests,
		errors,
		id,
		sessionWrites: () => writes.filter(w => w.id === id),
		async poll(extra: Record<string, unknown>): Promise<void> {
			control.data = { ...(mode === "v1" || control.disableV2 ? v1Base : v2Base), ...extra };
			await adapter.readCharger(1, true);
			assert.deepEqual(errors, []);
		},
	};
}

describe("session energy (#921)", () => {
	it("converts API V1 dws (deca-watt-seconds) to kWh", () => {
		assert.equal(sessionEnergyKWh({ dws: 0 }, "v1"), 0);
		assert.equal(sessionEnergyKWh({ dws: 360000 }, "v1"), 1);
		assert.equal(sessionEnergyKWh({ dws: "720000" }, "v1"), 2);
		assert.equal(sessionEnergyKWh({ dws: 360 }, "v1"), 0.001);
		assert.equal(sessionEnergyKWh({ dws: 1234567 }, "v1"), 3.429);
	});

	it("converts API V2 wh to kWh rounded to 3 decimals", () => {
		assert.equal(sessionEnergyKWh({ wh: 0 }, "v2"), 0);
		assert.equal(sessionEnergyKWh({ wh: 1000 }, "v2"), 1);
		assert.equal(sessionEnergyKWh({ wh: 1234.4 }, "v2"), 1.234);
		assert.equal(sessionEnergyKWh({ wh: 1234.6 }, "v2"), 1.235);
		assert.equal(sessionEnergyKWh(normalizeStatusV2({ wh: 6486.381836 }), "v2"), 6.486);
	});

	it("uses only the key of the API the status came from", () => {
		assert.equal(sessionEnergyKWh({ wh: 1000 }, "v1"), null);
		assert.equal(sessionEnergyKWh({ dws: 360000 }, "v2"), null);
	});

	it("ignores null, missing and invalid values in both APIs", () => {
		for (const value of [null, undefined, "", "  ", "abc", NaN, Infinity, -Infinity, -1, false, true, [], {}]) {
			assert.equal(sessionEnergyKWh({ dws: value }, "v1"), null);
			assert.equal(sessionEnergyKWh({ wh: value }, "v2"), null);
		}
		assert.equal(sessionEnergyKWh({}, "v1"), null);
		assert.equal(sessionEnergyKWh({}, "v2"), null);
	});

	it("requests wh with both API V2 filters", () => {
		for (const url of [apiV2StatusUrl("192.0.2.11", false), apiV2OnlyStatusUrl("192.0.2.11", false)]) {
			const keys = (new URL(url).searchParams.get("filter") ?? "").split(",");
			assert.equal(keys.filter(key => key === "wh").length, 1, url);
			assert.ok(!keys.includes("dwo"), "the writable energy limit is not part of this change");
		}
	});

	for (const mode of ["v1", "gen3", "core"] as const) {
		const key = mode === "v1" ? "dws" : "wh";
		const factor = mode === "v1" ? 360 : 1; // raw units per Wh

		it(`creates and updates the read-only session energy state (${mode})`, async () => {
			const h = harness(mode);
			await h.poll({ [key]: 2500 * factor });
			assert.equal(h.requests.length, 1, "one status request per cycle");
			assert.equal(new URL(h.requests[0]).pathname, mode === "v1" ? "/status" : "/api/status");
			assert.deepEqual(h.objects.get(h.id), {
				type: "state",
				common: {
					name: "sessionEnergy",
					type: "number",
					role: "value.energy.consumed",
					desc: "Energy charged since the car was connected",
					read: true,
					write: false,
					unit: "kWh",
				},
				native: {},
			});
			assert.deepEqual(h.sessionWrites(), [{ id: h.id, val: 2.5, ack: true }]);
			assert.ok(!h.objects.has("Wallbox_0.statistics.sessionEnergy"));

			await h.poll({ [key]: 2500 * factor });
			await h.poll({ [key]: 2500.1 * factor });
			assert.equal(h.sessionWrites().length, 1, "unchanged rounded value is not written again");

			await h.poll({ [key]: 3000 * factor });
			await h.poll({ [key]: 0 });
			assert.deepEqual(
				h.sessionWrites().map(w => w.val),
				[2.5, 3, 0],
			);
		});

		it(`keeps the previous value when the session energy is null, missing or invalid (${mode})`, async () => {
			const h = harness(mode);
			for (const extra of [{}, { [key]: null }, { [key]: "invalid" }, { [key]: -5 }]) {
				await h.poll(extra);
			}
			assert.equal(h.objects.has(h.id), false);
			assert.deepEqual(h.sessionWrites(), []);

			await h.poll({ [key]: 1000 * factor });
			for (const extra of [{}, { [key]: null }, { [key]: "invalid" }]) {
				await h.poll(extra);
			}
			assert.deepEqual(h.sessionWrites(), [{ id: h.id, val: 1, ack: true }]);
		});
	}

	for (const mode of ["gen3", "core"] as const) {
		it(`reads session energy from an unfiltered API V2 response after HTTP 400 (${mode})`, async () => {
			const h = harness(mode);
			h.control.rejectFilter = true;
			await h.poll({ wh: 1500 });
			assert.equal(h.requests.length, 2);
			assert.equal(h.requests[1], "http://192.0.2.11/api/status");
			assert.equal(h.values.get(h.id), 1.5);
		});
	}

	it("falls back to API V1 dws when API V2 is disabled", async () => {
		const h = harness("gen3");
		h.control.disableV2 = true;
		await h.poll({ dws: 540000 });
		assert.deepEqual(
			h.requests.map(url => new URL(url).pathname),
			["/api/status", "/status"],
		);
		assert.equal(h.values.get(h.id), 1.5);
	});

	it("reads session energy with the separate API V2 read", async () => {
		const h = harness("gen3");
		h.control.data = { ...v2Base, wh: 4200 };
		await h.adapter.Read_ChargerAPIV2(1);
		assert.deepEqual(h.errors, []);
		assert.equal(h.values.get(h.id), 4.2);
	});
});
