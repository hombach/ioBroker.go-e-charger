import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_V2_ONLY_STATUS_KEYS, apiV2OnlyStatusUrl, LIVE_WALLBOX_STATES } from "./lib/chargeManagerUtils";
import {
	type Datapoint,
	DatapointWriter,
	type DatapointValue,
	DIAGNOSTIC_V2_KEYS,
	DIAGNOSTIC_V2_ONLY_KEYS,
	diagnosticDatapoints,
	errorDatapoints,
	LIVE_DIAGNOSTIC_STATES,
	MAX_TEMPERATURE_SENSORS,
	MODEL_STATUS_TEXT,
	modelStatusDatapoints,
	numberOf,
	phaseDatapoints,
	temperatureDatapoints,
} from "./lib/datapoints";

const mainSource = readFileSync(join(__dirname, "..", "src", "main.ts"), "utf8");

// value of a datapoint by its ID, undefined when the datapoint is not there
const valueOf = (points: Datapoint[], id: string): DatapointValue | undefined => points.find(point => point.id === id)?.value;
const ids = (points: Datapoint[]): string[] => points.map(point => point.id);

// API V1 /status of a 3-phase charger: U L1-L3, N (V), I (0.1 A), P (0.1 kW), N, total (0.01 kW), pf (%)
const nrgV1 = [231, 232, 233, 2, 160, 161, 162, 37, 37, 37, 0, 1110, 98, 97, 96, 0];
// API V2: U L1-L3, N (V), I (A), P (W), N, total, pf
const nrgV2 = [231.2, 232.1, 233.4, 1.5, 16.04, 16.1, 16.2, 3700.4, 3710.6, 3720, 0, 11131, 0.98, 0.97, 0.96, 0];

describe("diagnostic datapoints (#922)", () => {
	describe("numberOf", () => {
		it("reads numbers and numeric strings", () => {
			assert.equal(numberOf(5), 5);
			assert.equal(numberOf(-1.5), -1.5);
			assert.equal(numberOf("12"), 12);
			assert.equal(numberOf(" 3.5 "), 3.5);
			assert.equal(numberOf(0), 0);
			assert.equal(numberOf("0"), 0);
		});
		it("reads everything else as unknown", () => {
			for (const [index, raw] of [undefined, null, "", "  ", "abc", Number.NaN, Infinity, {}, [], true].entries()) {
				assert.equal(numberOf(raw), null, `case ${index}`);
			}
		});
	});

	describe("temperatureDatapoints (tma)", () => {
		it("publishes one datapoint per sensor in °C", () => {
			const points = temperatureDatapoints([24.55, 31]);
			assert.deepEqual(ids(points), ["info.temperature1", "info.temperature2"]);
			assert.deepEqual(
				points.map(point => point.value),
				[24.6, 31],
			);
			for (const point of points) {
				assert.equal(point.unit, "°C");
				assert.equal(point.role, "value.temperature");
				assert.equal(point.type, "number");
			}
		});
		it("keeps the position of a sensor whose reading is missing", () => {
			const points = temperatureDatapoints([20, null, "x", 22]);
			assert.deepEqual(ids(points), ["info.temperature1", "info.temperature4"]);
		});
		it("accepts numeric strings", () => {
			assert.equal(valueOf(temperatureDatapoints(["27.5"]), "info.temperature1"), 27.5);
		});
		it("publishes nothing without an array and caps the number of sensors", () => {
			for (const raw of [undefined, null, 25, "25", {}, []]) {
				assert.deepEqual(temperatureDatapoints(raw), []);
			}
			assert.equal(temperatureDatapoints(Array.from({ length: 20 }, () => 20)).length, MAX_TEMPERATURE_SENSORS);
		});
	});

	describe("errorDatapoints (err)", () => {
		it("API V2: code and text of the documented codes", () => {
			const none = errorDatapoints(0, "v2");
			assert.deepEqual(
				none.map(point => [point.id, point.value]),
				[
					["info.errorCode", 0],
					["info.errorCodeString", "No error"],
				],
			);
			assert.equal(valueOf(errorDatapoints(1, "v2"), "info.errorCodeString"), "Residual current (FiAc)");
			assert.equal(valueOf(errorDatapoints(9, "v2"), "info.errorCodeString"), "Contactor stuck");
			assert.equal(valueOf(errorDatapoints(13, "v2"), "info.errorCodeString"), "Overtemperature");
			assert.equal(valueOf(errorDatapoints(16, "v2"), "info.errorCodeString"), "Status lock stuck locked");
			assert.equal(valueOf(errorDatapoints(22, "v2"), "info.errorCodeString"), "Reserved (22)");
		});
		it("API V2: an unknown code is kept and named as unknown", () => {
			assert.equal(valueOf(errorDatapoints(99, "v2"), "info.errorCode"), 99);
			assert.equal(valueOf(errorDatapoints(99, "v2"), "info.errorCodeString"), "Unknown error (code 99)");
			assert.equal(valueOf(errorDatapoints(17, "v2"), "info.errorCodeString"), "Unknown error (code 17)");
		});
		it("API V2: null is an internal error without code", () => {
			const points = errorDatapoints(null, "v2");
			assert.equal(valueOf(points, "info.errorCode"), null);
			assert.equal(valueOf(points, "info.errorCodeString"), "Internal error (no error code)");
		});
		it("API V1: its own codes, as numbers or strings; everything else is internal", () => {
			assert.equal(valueOf(errorDatapoints("0", "v1"), "info.errorCodeString"), "No error");
			assert.equal(valueOf(errorDatapoints("1", "v1"), "info.errorCodeString"), "RCCB (residual current device)");
			assert.equal(valueOf(errorDatapoints(3, "v1"), "info.errorCodeString"), "Phase disturbance");
			assert.equal(valueOf(errorDatapoints("8", "v1"), "info.errorCodeString"), "No ground (earthing detection)");
			assert.equal(valueOf(errorDatapoints("10", "v1"), "info.errorCodeString"), "Internal error (code 10)");
			assert.equal(valueOf(errorDatapoints("10", "v1"), "info.errorCode"), 10);
		});
		it("publishes nothing for a missing or malformed value", () => {
			for (const [index, raw] of [undefined, "", "abc", {}, Number.NaN].entries()) {
				assert.deepEqual(errorDatapoints(raw, "v2"), [], `case ${index}`);
				assert.deepEqual(errorDatapoints(raw, "v1"), [], `case ${index}`);
			}
			assert.deepEqual(errorDatapoints(null, "v1"), []);
		});
	});

	describe("modelStatusDatapoints", () => {
		it("publishes number and text", () => {
			const points = modelStatusDatapoints(2);
			assert.deepEqual(
				points.map(point => [point.id, point.value]),
				[
					["info.modelStatus", 2],
					["info.modelStatusString", "Not charging: waiting for RFID/app authorization (access control)"],
				],
			);
			assert.equal(valueOf(modelStatusDatapoints(12), "info.modelStatusString"), "Charging: PV surplus");
			assert.equal(valueOf(modelStatusDatapoints(35), "info.modelStatusString"), "Not charging: OCPP fallback");
		});
		it("maps the number to its text in the object as well", () => {
			const number = modelStatusDatapoints(3)[0];
			assert.equal(number.states?.["3"], "Charging: force state on");
			assert.equal(number.states?.["23"], "Not charging: phase switch");
			assert.equal(Object.keys(number.states ?? {}).length, Object.keys(MODEL_STATUS_TEXT).length);
		});
		it("names a code it does not know as unknown", () => {
			assert.equal(valueOf(modelStatusDatapoints(21), "info.modelStatusString"), "Unknown model status (21)");
			assert.equal(valueOf(modelStatusDatapoints(200), "info.modelStatus"), 200);
		});
		it("publishes nothing for a missing or malformed value", () => {
			for (const raw of [undefined, null, "", "x", {}]) {
				assert.deepEqual(modelStatusDatapoints(raw), []);
			}
		});
	});

	describe("phaseDatapoints (nrg)", () => {
		it("API V1: 0.1 A, 0.1 kW and % become A, W and %", () => {
			const points = phaseDatapoints(nrgV1, 56, "v1");
			assert.equal(valueOf(points, "Power.CurrentL1"), 16);
			assert.equal(valueOf(points, "Power.CurrentL2"), 16.1);
			assert.equal(valueOf(points, "Power.CurrentL3"), 16.2);
			assert.equal(valueOf(points, "Power.PowerL1"), 3700);
			assert.equal(valueOf(points, "Power.PowerL3"), 3700);
			assert.equal(valueOf(points, "Power.PowerFactorL1"), 98);
			assert.equal(valueOf(points, "Power.PowerFactorL3"), 96);
			assert.equal(valueOf(points, "Power.VoltageN"), 2);
			assert.equal(points.length, 10);
		});
		it("API V2: A and W as reported, no power factor (its unit is not documented)", () => {
			const points = phaseDatapoints(nrgV2, 56, "v2");
			assert.equal(valueOf(points, "Power.CurrentL1"), 16.04);
			assert.equal(valueOf(points, "Power.PowerL1"), 3700);
			assert.equal(valueOf(points, "Power.PowerL2"), 3711);
			assert.equal(valueOf(points, "Power.VoltageN"), 1.5);
			assert.ok(!ids(points).some(id => id.startsWith("Power.PowerFactor")));
		});
		it("units, roles and types", () => {
			const points = phaseDatapoints(nrgV1, 56, "v1");
			const expected: Record<string, [string, string]> = {
				Current: ["A", "value.current"],
				PowerL: ["W", "value.power"],
				PowerFactor: ["%", "value"],
				VoltageN: ["V", "value.voltage"],
			};
			for (const point of points) {
				const key = Object.keys(expected).find(prefix => point.id.startsWith(`Power.${prefix}`));
				assert.ok(key, point.id);
				assert.deepEqual([point.unit, point.role], expected[key]);
				assert.equal(point.type, "number");
			}
		});
		it("a single-phase supply with L and N swapped: power and power factor follow the voltage", () => {
			// pha 8: only L1 in front of the contactor; N (230 V) reads higher than L1 (2 V)
			const nrg = [2, 0, 0, 230, 100, 0, 0, 5, 0, 0, 23, 230, 50, 0, 0, 99];
			const points = phaseDatapoints(nrg, 8, "v1");
			assert.equal(valueOf(points, "Power.PowerL1"), 2300);
			assert.equal(valueOf(points, "Power.PowerFactorL1"), 99);
			assert.equal(valueOf(points, "Power.VoltageN"), 2);
			// the same readings without the swap condition are taken as they are
			const plain = phaseDatapoints(nrg, 56, "v1");
			assert.equal(valueOf(plain, "Power.PowerL1"), 500);
			assert.equal(valueOf(plain, "Power.VoltageN"), 230);
			assert.equal(valueOf(phaseDatapoints(nrg, Number.NaN, "v1"), "Power.PowerL1"), 500);
		});
		it("a missing or malformed entry only drops its own value", () => {
			const points = phaseDatapoints([230, 230, 230, 0, 100, "x", null], 56, "v1");
			assert.deepEqual(ids(points).sort(), ["Power.CurrentL1", "Power.VoltageN"]);
		});
		it("publishes nothing without an array", () => {
			for (const raw of [undefined, null, "1,2,3", {}, 5]) {
				assert.deepEqual(phaseDatapoints(raw, 56, "v1"), []);
				assert.deepEqual(phaseDatapoints(raw, 56, "v2"), []);
			}
		});
		it("does not publish a negative neutral voltage", () => {
			assert.equal(valueOf(phaseDatapoints([230, 0, 0, -3], 56, "v1"), "Power.VoltageN"), undefined);
		});
	});

	describe("diagnosticDatapoints", () => {
		const options = { api: "v1" as const, phaseFlags: 56, phaseDetails: true, includeError: true };

		it("API V1 status of a gen 2 charger (no API V2)", () => {
			const status = { car: "1", err: "0", cbl: "0", tmp: "30", wst: "3", nrg: nrgV1, fwv: "040.0", sse: "000123", tma: [25.5, 26] };
			const points = diagnosticDatapoints(status, options);
			assert.equal(valueOf(points, "info.errorCode"), 0);
			assert.equal(valueOf(points, "info.cableCurrentLimit"), 0);
			assert.equal(valueOf(points, "info.temperatureController"), 30);
			assert.equal(valueOf(points, "info.temperature2"), 26);
			assert.equal(valueOf(points, "info.wifiState"), 3);
			assert.equal(valueOf(points, "info.serialNumber"), "000123");
			assert.equal(valueOf(points, "Power.CurrentL1"), 16);
			// keys only API V2 has stay away
			for (const id of ["info.modelStatus", "info.modelStatusString", "info.cableLockState", "info.wifiSignal"]) {
				assert.equal(valueOf(points, id), undefined, id);
			}
		});

		it("API V2 status", () => {
			const status = { err: 0, tma: [30.1, 31.2], cus: 3, rssi: -62, modelStatus: 12, cbl: 16, wst: 3, sse: "000456", nrg: nrgV2 };
			const points = diagnosticDatapoints(status, { api: "v2", phaseFlags: 56, phaseDetails: true, includeError: true });
			assert.equal(valueOf(points, "info.cableLockState"), 3);
			assert.equal(valueOf(points, "info.wifiSignal"), -62);
			assert.equal(valueOf(points, "info.modelStatusString"), "Charging: PV surplus");
			assert.equal(valueOf(points, "info.cableCurrentLimit"), 16);
			assert.equal(valueOf(points, "info.temperature1"), 30.1);
			assert.equal(valueOf(points, "Power.CurrentL1"), 16.04);
			assert.equal(valueOf(points, "info.errorCodeString"), "No error");
		});

		it("a status without any of the keys (v1 charger without API V2, firmware differences) gives nothing and does not throw", () => {
			assert.deepEqual(diagnosticDatapoints({}, options), []);
			assert.deepEqual(diagnosticDatapoints({ car: "1", amp: "16", fwv: "040.0" }, options), []);
			assert.deepEqual(diagnosticDatapoints({}, { ...options, api: "v2" }), []);
		});

		it("malformed values give nothing and do not throw", () => {
			const status = { tma: "hot", tmp: {}, err: [], modelStatus: "n/a", nrg: "1,2,3", cbl: null, cus: undefined, wst: "x", rssi: NaN, sse: 123 };
			assert.deepEqual(diagnosticDatapoints(status, options), []);
			assert.deepEqual(diagnosticDatapoints(status, { ...options, api: "v2" }), []);
		});

		it("the serial number is trimmed and an empty one is dropped", () => {
			assert.equal(valueOf(diagnosticDatapoints({ sse: " 000123 " }, options), "info.serialNumber"), "000123");
			assert.deepEqual(diagnosticDatapoints({ sse: "  " }, options), []);
		});

		it("includeError: false leaves the error out (API V2 codes win over API V1 ones)", () => {
			const points = diagnosticDatapoints({ err: "3", cbl: "13" }, { ...options, includeError: false });
			assert.deepEqual(ids(points), ["info.cableCurrentLimit"]);
		});

		it("phaseDetails: false leaves the per-phase values out", () => {
			const points = diagnosticDatapoints({ nrg: nrgV1, cbl: 13 }, { ...options, phaseDetails: false });
			assert.deepEqual(ids(points), ["info.cableCurrentLimit"]);
		});

		it("every datapoint has a unique ID, an official role and a unit where there is one", () => {
			const status = { err: 4, tma: [1, 2], tmp: 3, cus: 1, rssi: -50, modelStatus: 1, cbl: 16, wst: 3, sse: "1", nrg: nrgV1 };
			const points = diagnosticDatapoints(status, options);
			assert.equal(new Set(ids(points)).size, points.length);
			const roles = ["value", "value.temperature", "value.current", "value.voltage", "value.power", "value.rssi", "text", "info.serial"];
			for (const point of points) {
				assert.ok(roles.includes(point.role), `${point.id} ${point.role}`);
				assert.equal(point.type === "number" ? "number" : "string", typeof point.value, point.id);
				if (point.role !== "value" && point.type === "number") {
					assert.ok(point.unit, point.id);
				}
				if (point.type === "string") {
					assert.equal(point.unit, undefined);
				}
			}
		});
	});

	describe("live states and API V2 keys", () => {
		it("all live diagnostic datapoints are reset when the charger becomes unreachable", () => {
			for (const state of LIVE_DIAGNOSTIC_STATES) {
				assert.ok(LIVE_WALLBOX_STATES.includes(state), state);
			}
			assert.equal(new Set(LIVE_WALLBOX_STATES).size, LIVE_WALLBOX_STATES.length);
			// whatever a full status publishes is live, except the identity data
			const everything = diagnosticDatapoints(
				{
					err: 0,
					tma: Array.from({ length: MAX_TEMPERATURE_SENSORS }, () => 20),
					tmp: 1,
					cus: 1,
					rssi: -1,
					modelStatus: 1,
					cbl: 16,
					wst: 3,
					sse: "1",
					nrg: nrgV1,
				},
				{ api: "v1", phaseFlags: 56, phaseDetails: true, includeError: true },
			);
			for (const point of everything) {
				if (point.id === "info.serialNumber" || point.id === "info.cableCurrentLimit") {
					assert.ok(!LIVE_WALLBOX_STATES.includes(point.id), point.id);
				} else {
					assert.ok(LIVE_WALLBOX_STATES.includes(point.id), point.id);
				}
			}
		});

		it("the keys are added to the existing reads, no extra request", () => {
			assert.deepEqual([...DIAGNOSTIC_V2_KEYS], ["err", "tma", "cus", "rssi", "wst", "sse"]);
			for (const key of DIAGNOSTIC_V2_ONLY_KEYS) {
				assert.ok(API_V2_ONLY_STATUS_KEYS.includes(key), key);
			}
			const filter = new URL(apiV2OnlyStatusUrl("192.0.2.1", false)).searchParams.get("filter")?.split(",") ?? [];
			// only keys the go-e CORE 60.4 has: its status holds err and modelStatus, but no tma, cus, rssi, wst or sse
			assert.deepEqual([...DIAGNOSTIC_V2_ONLY_KEYS], ["err"]);
			for (const key of ["err", "modelStatus", "nrg"]) {
				assert.ok(filter.includes(key), key);
			}
			assert.equal(new Set(API_V2_ONLY_STATUS_KEYS).size, API_V2_ONLY_STATUS_KEYS.length);
			// the filter of the regular API V2 read (gen 3+ chargers with API V1) is built from DIAGNOSTIC_V2_KEYS via apiV2StatusUrl
			assert.ok(mainSource.includes("apiV2StatusUrl(ipAddress, info.ApiV2Unfiltered)"));
			assert.equal((mainSource.match(/api\/status\?filter=/g) ?? []).length, 1);
		});

		it("is wired into both parsers and cannot fail a status read", () => {
			assert.ok(mainSource.includes('await this.publishDiagnostics(iWB, status, "v1", Number(status.pha));'));
			assert.ok(mainSource.includes('await this.publishDiagnostics(iWB, status, "v2", phaseFlagsFromV2(status.pha));'));
			const publish = mainSource.slice(mainSource.indexOf("private async publishDiagnostics"));
			const body = publish.slice(0, publish.indexOf("\n\t}\n"));
			assert.ok(body.includes("try {") && body.includes("catch (error)"));
			assert.ok(body.includes('phaseDetails: api === (info.HardwareMin3 ? "v2" : "v1")'));
			assert.ok(body.includes('includeError: api === "v2" || !info.HardwareMin3'));
			// a live reset lets the next reading through
			assert.ok(mainSource.includes("this.datapointWriter.forget(id);"));
		});
	});

	describe("DatapointWriter", () => {
		const point = (id: string, value: DatapointValue, extra: Partial<Datapoint> = {}): Datapoint => ({
			id,
			type: typeof value === "string" ? "string" : "number",
			role: typeof value === "string" ? "text" : "value",
			desc: "d",
			value,
			...extra,
		});
		const makeWriter = (): {
			writer: DatapointWriter;
			objects: { id: string; object: any }[];
			states: { id: string; state: { val: DatapointValue; ack: boolean } }[];
		} => {
			const objects: { id: string; object: any }[] = [];
			const states: { id: string; state: { val: DatapointValue; ack: boolean } }[] = [];
			const writer = new DatapointWriter({
				extendObject: (id, object) => {
					objects.push({ id, object });
					return Promise.resolve();
				},
				setState: (id, state) => {
					states.push({ id, state });
					return Promise.resolve();
				},
			});
			return { writer, objects, states };
		};

		it("creates a read-only object once and writes the first value with ack", async () => {
			const { writer, objects, states } = makeWriter();
			await writer.write("Wallbox_0", [point("Power.CurrentL1", 16, { unit: "A", role: "value.current" })]);
			assert.equal(objects.length, 1);
			assert.equal(objects[0].id, "Wallbox_0.Power.CurrentL1");
			assert.deepEqual(objects[0].object, {
				type: "state",
				common: { name: "CurrentL1", type: "number", role: "value.current", desc: "d", read: true, write: false, unit: "A" },
				native: {},
			});
			assert.deepEqual(states, [{ id: "Wallbox_0.Power.CurrentL1", state: { val: 16, ack: true } }]);
		});

		it("writes only what changed", async () => {
			const { writer, objects, states } = makeWriter();
			await writer.write("Wallbox_0", [point("info.a", 1), point("info.b", "x")]);
			await writer.write("Wallbox_0", [point("info.a", 1), point("info.b", "x")]);
			assert.equal(states.length, 2);
			await writer.write("Wallbox_0", [point("info.a", 2), point("info.b", "x")]);
			assert.equal(states.length, 3);
			assert.deepEqual(states[2], { id: "Wallbox_0.info.a", state: { val: 2, ack: true } });
			assert.equal(objects.length, 2); // the objects are created once
		});

		it("keeps the wallboxes apart", async () => {
			const { writer, states } = makeWriter();
			await writer.write("Wallbox_0", [point("info.a", 1)]);
			await writer.write("Wallbox_1", [point("info.a", 1)]);
			assert.deepEqual(
				states.map(entry => entry.id),
				["Wallbox_0.info.a", "Wallbox_1.info.a"],
			);
		});

		it("writes null and a value after null", async () => {
			const { writer, states } = makeWriter();
			await writer.write("Wallbox_0", [point("info.errorCode", null)]);
			await writer.write("Wallbox_0", [point("info.errorCode", null)]);
			await writer.write("Wallbox_0", [point("info.errorCode", 0)]);
			assert.deepEqual(
				states.map(entry => entry.state.val),
				[null, 0],
			);
		});

		it("writes an unchanged reading again after forget (state was reset from outside)", async () => {
			const { writer, objects, states } = makeWriter();
			await writer.write("Wallbox_0", [point("Power.PowerL1", 3700)]);
			writer.forget("Wallbox_0.Power.PowerL1");
			await writer.write("Wallbox_0", [point("Power.PowerL1", 3700)]);
			assert.equal(states.length, 2);
			assert.equal(objects.length, 1);
		});

		it("puts a states map into the object", async () => {
			const { writer, objects } = makeWriter();
			await writer.write("Wallbox_0", modelStatusDatapoints(3));
			const common = objects.find(entry => entry.id === "Wallbox_0.info.modelStatus")?.object.common;
			assert.equal(common.states["3"], "Charging: force state on");
			assert.equal(common.write, false);
			const text = objects.find(entry => entry.id === "Wallbox_0.info.modelStatusString")?.object.common;
			assert.equal(text.states, undefined);
		});

		it("an empty list writes nothing", async () => {
			const { writer, objects, states } = makeWriter();
			await writer.write("Wallbox_0", []);
			assert.equal(objects.length + states.length, 0);
		});
	});
});
