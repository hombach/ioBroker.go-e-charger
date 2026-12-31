/**
 * Diagnostic datapoints of a go-e Charger (#922): temperatures, error code, modelStatus, per-phase
 * values, WiFi, cable lock, cable coding and serial number.
 *
 * Everything here is a pure mapping from a raw status object (API V1 or API V2 dialect) to a list of
 * {@link Datapoint}s, plus {@link DatapointWriter}, which only writes what changed. Every key may be
 * missing - gen 1/2 chargers have no API V2, a go-e CORE has no API V1, firmware differs - and a missing,
 * null or malformed key simply yields no datapoint: no error, no log message, no made-up value.
 *
 * Key meanings follow the official go-eCharger-API-v2 key list (apikeys-en.md) and the API V1 document.
 */

/** Value of a datapoint; `null` means "no value known" and is valid for every state type in ioBroker */
export type DatapointValue = string | number | null;

/** One read-only state below `Wallbox_<n>`, as produced by {@link diagnosticDatapoints} */
export interface Datapoint {
	/** state ID relative to the wallbox, e.g. `info.errorCode` */
	id: string;
	/** ioBroker state type */
	type: "number" | "string";
	/** official ioBroker state role */
	role: string;
	/** description of the state */
	desc: string;
	/** unit of a number state */
	unit?: string;
	/** value to text map of a number state */
	states?: Record<string, string>;
	/** the reading */
	value: DatapointValue;
}

/** API dialect of a status object: API V1 (`/status`, scaled units) or API V2 (`/api/status`) */
export type StatusApi = "v1" | "v2";

/** Highest number of temperature sensors (`tma`) published as `info.temperature<n>` */
export const MAX_TEMPERATURE_SENSORS = 8;

/**
 * API V2 keys the diagnostic datapoints need on top of what the regular API V2 read (of a gen 3+ charger
 * that also has API V1) requests already. Includes `wst` and `sse` so gen 3+ chargers do not need a
 * separate API V1 `/status` poll to publish WiFi state and serial number. A key a charger does not have
 * is ignored by it and simply gives no datapoint.
 */
export const DIAGNOSTIC_V2_KEYS: readonly string[] = ["err", "tma", "cus", "rssi", "wst", "sse"];

/**
 * API V2 keys of the diagnostic datapoints that are added to the read of a charger without API V1
 * (go-e CORE / PRO). Only `err`: the status of a go-e CORE 60.4 has `err` and `modelStatus`, but none of
 * the other keys (no `tma`, `cus`, `rssi`, `wst`, `sse`, `cbl`), and that read is limited to keys the CORE
 * is known to have (#939).
 */
export const DIAGNOSTIC_V2_ONLY_KEYS: readonly string[] = ["err"];

/** States (relative to `Wallbox_<n>`) that carry a live reading and are reset to `null` while the charger is unreachable */
export const LIVE_DIAGNOSTIC_STATES: readonly string[] = [
	...[1, 2, 3].flatMap(phase => [`Power.CurrentL${phase}`, `Power.PowerL${phase}`, `Power.PowerFactorL${phase}`]),
	"Power.VoltageN",
	...Array.from({ length: MAX_TEMPERATURE_SENSORS }, (_, index) => `info.temperature${index + 1}`),
	"info.temperatureController",
	"info.errorCode",
	"info.errorCodeString",
	"info.modelStatus",
	"info.modelStatusString",
	"info.wifiState",
	"info.wifiSignal",
	"info.cableLockState",
];

/** API V2 `err` (go-eCharger-API-v2 key list); the codes 20-24 are reserved */
const ERROR_TEXT_V2: Readonly<Record<number, string>> = {
	0: "No error",
	1: "Residual current (FiAc)",
	2: "DC residual current (FiDc)",
	3: "Phase disturbance",
	4: "Overvoltage",
	5: "Overcurrent",
	6: "Diode fault",
	7: "Invalid proximity pilot (PP, cable coding)",
	8: "Invalid ground (earthing)",
	9: "Contactor stuck",
	10: "Contactor missing",
	11: "Residual current, unknown type (FiUnknown)",
	12: "Unknown error",
	13: "Overtemperature",
	14: "No communication",
	15: "Status lock stuck open",
	16: "Status lock stuck locked",
	20: "Reserved (20)",
	21: "Reserved (21)",
	22: "Reserved (22)",
	23: "Reserved (23)",
	24: "Reserved (24)",
};

/** API V1 `err` (go-eCharger API V1 document): any other code means "internal"; 0 is the example value without error */
const ERROR_TEXT_V1: Readonly<Record<number, string>> = {
	0: "No error",
	1: "RCCB (residual current device)",
	3: "Phase disturbance",
	8: "No ground (earthing detection)",
};

/** API V2 `modelStatus` (go-eCharger-API-v2 key list): why the charger charges or not right now */
export const MODEL_STATUS_TEXT: Readonly<Record<number, string>> = {
	0: "Not charging: no data from the charge controller",
	1: "Not charging: overtemperature",
	2: "Not charging: waiting for RFID/app authorization (access control)",
	3: "Charging: force state on",
	4: "Not charging: force state off",
	5: "Not charging: scheduler",
	6: "Not charging: energy limit reached",
	7: "Charging: electricity price low (aWATTar)",
	8: "Charging: automatic stop, test charge",
	9: "Charging: automatic stop, not enough time left",
	10: "Charging: automatic stop",
	11: "Charging: automatic stop, no clock",
	12: "Charging: PV surplus",
	13: "Charging: fallback go-e default",
	14: "Charging: fallback go-e scheduler",
	15: "Charging: fallback default",
	16: "Not charging: fallback go-e aWATTar",
	17: "Not charging: fallback aWATTar",
	18: "Not charging: fallback automatic stop",
	19: "Charging: car compatibility keep-alive",
	20: "Charging: charge pause not allowed",
	22: "Not charging: simulating unplugging",
	23: "Not charging: phase switch",
	24: "Not charging: minimum pause duration",
	26: "Not charging: error",
	27: "Not charging: load management does not want to charge",
	28: "Not charging: OCPP does not want to charge",
	29: "Not charging: reconnect delay",
	30: "Not charging: adapter blocking",
	31: "Not charging: underfrequency control",
	32: "Not charging: unbalanced load",
	33: "Charging: discharging the PV battery",
	34: "Not charging: grid monitoring",
	35: "Not charging: OCPP fallback",
};

/** `wst` (WiFi STA status, same codes in API V1 and API V2) */
const WIFI_STATE_TEXT: Readonly<Record<number, string>> = {
	0: "Idle",
	1: "SSID not available",
	2: "Scan completed",
	3: "Connected",
	4: "Connect failed",
	5: "Connection lost",
	6: "Disconnected",
	8: "Connecting",
	9: "Disconnecting",
	10: "No WiFi shield",
};

/** API V2 `cus` (cable unlock status) */
const CABLE_LOCK_TEXT: Readonly<Record<number, string>> = {
	0: "Unknown",
	1: "Unlocked",
	2: "Unlock failed",
	3: "Locked",
	4: "Lock failed",
	5: "Lock/unlock power-out",
};

/**
 * Converts a text map into the string-keyed `common.states` of ioBroker.
 *
 * @param texts text per number
 * @returns the same map with string keys
 */
function statesOf(texts: Readonly<Record<number, string>>): Record<string, string> {
	return Object.fromEntries(Object.entries(texts));
}

/**
 * Reads a number from a status value. API V1 delivers many numbers as strings.
 *
 * @param raw value from the status object
 * @returns the finite number, `null` for anything else (missing key, null, text, NaN, Infinity)
 */
export function numberOf(raw: unknown): number | null {
	const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const round = (value: number, decimals: number): number => {
	const factor = 10 ** decimals;
	return Math.round(value * factor) / factor;
};

/**
 * Energy since the car was connected (#921).
 *
 * API V1 reports dws in deca-watt-seconds (10 Ws), API V2 reports wh in Wh.
 *
 * @param status raw status object of the read
 * @param status.dws API V1 session energy in deca-watt-seconds
 * @param status.wh API V2 session energy in Wh
 * @param api API the status object comes from
 * @returns energy in kWh rounded to 3 decimals, or null when the key is missing, null or invalid
 */
export function sessionEnergyKWh(status: { dws?: unknown; wh?: unknown }, api: StatusApi): number | null {
	const raw = numberOf(api === "v1" ? status.dws : status.wh);
	if (raw === null || raw < 0) {
		return null;
	}
	return round(raw / (api === "v1" ? 360000 : 1000), 3);
}

/**
 * Temperature sensors from the `tma` array, one datapoint per sensor (in °C). Entries that are not
 * numbers are skipped, but keep their position, so `info.temperature2` always is the second sensor.
 *
 * @param tma raw `tma` value
 * @returns the datapoints, empty when there is no array
 */
export function temperatureDatapoints(tma: unknown): Datapoint[] {
	if (!Array.isArray(tma)) {
		return [];
	}
	const points: Datapoint[] = [];
	tma.slice(0, MAX_TEMPERATURE_SENSORS).forEach((raw: unknown, index) => {
		const value = numberOf(raw);
		if (value !== null) {
			points.push({
				id: `info.temperature${index + 1}`,
				type: "number",
				role: "value.temperature",
				desc: `Temperature of sensor ${index + 1}`,
				unit: "°C",
				value: round(value, 1),
			});
		}
	});
	return points;
}

/**
 * Error code and its text.
 *
 * API V1 and API V2 use different codes (V1 knows 1 = RCCB, 3 = phase, 8 = no ground and calls everything
 * else internal), so the text depends on the API the code came from. API V2 reports `null` for an
 * internal error - the charger is in error without a code, which is published as such.
 *
 * @param err raw `err` value
 * @param api API the value came from
 * @returns code and text, empty when the key is missing or malformed
 */
export function errorDatapoints(err: unknown, api: StatusApi): Datapoint[] {
	const code = (value: number | null): Datapoint => ({
		id: "info.errorCode",
		type: "number",
		role: "value",
		desc: "Error code of the charger, 0 = no error (API V2 codes; chargers with API V1 only: 1 = RCCB, 3 = phase, 8 = no ground, other = internal)",
		value,
	});
	const text = (value: string): Datapoint => ({
		id: "info.errorCodeString",
		type: "string",
		role: "text",
		desc: "Error of the charger as text",
		value,
	});
	if (err === null && api === "v2") {
		return [code(null), text("Internal error (no error code)")];
	}
	const number = numberOf(err);
	if (number === null) {
		return [];
	}
	const known = (api === "v1" ? ERROR_TEXT_V1 : ERROR_TEXT_V2)[number];
	const unknown = api === "v1" ? `Internal error (code ${number})` : `Unknown error (code ${number})`;
	return [code(number), text(known ?? unknown)];
}

/**
 * `modelStatus` (API V2 only): the charger's own reason why it charges or not, as number and text.
 *
 * @param modelStatus raw `modelStatus` value
 * @returns number and text, empty when the key is missing or malformed
 */
export function modelStatusDatapoints(modelStatus: unknown): Datapoint[] {
	const number = numberOf(modelStatus);
	if (number === null) {
		return [];
	}
	return [
		{
			id: "info.modelStatus",
			type: "number",
			role: "value",
			desc: "Charger's own reason why it charges or not (modelStatus)",
			states: statesOf(MODEL_STATUS_TEXT),
			value: number,
		},
		{
			id: "info.modelStatusString",
			type: "string",
			role: "text",
			desc: "Charger's own reason why it charges or not (modelStatus) as text",
			value: MODEL_STATUS_TEXT[number] ?? `Unknown model status (${number})`,
		},
	];
}

/**
 * Voltage, current, power and power factor per phase from the `nrg` array.
 *
 * `nrg` is U L1-L3, N (V), I L1-L3, P L1-L3, N, total, pf L1-L3, N. API V1 reports the currents in
 * 0.1 A, the phase powers in 0.1 kW and the power factors in %; API V2 reports A and W. The unit of the API V2
 * power factors is not documented, so they are only published from API V1.
 *
 * Follows the go-e app logic of the API V1 document, as `Power.VoltageL1` does: when only phase 1 is present
 * in front of the contactor (`Math.floor(pha / 8) === 1`) and N reads higher than L1, the supply is single-phase with L
 * and N swapped; the power and power factor of N then are those of L1, and the other way round.
 *
 * Each value is published on its own when it is a number: a short array or a malformed entry only drops
 * that value. The voltages of L1-L3 are published by the existing `Power.VoltageL1..L3`.
 *
 * @param nrg raw `nrg` value
 * @param phaseFlags API V1 phase bit field (`pha`), `NaN` when unknown
 * @param api API the values came from, which decides their units
 * @returns the datapoints, empty when there is no array
 */
export function phaseDatapoints(nrg: unknown, phaseFlags: number, api: StatusApi): Datapoint[] {
	if (!Array.isArray(nrg)) {
		return [];
	}
	const at = (index: number): number | null => numberOf(nrg[index]);
	const l1Voltage = at(0);
	const neutralVoltage = at(3);
	const swapped =
		Number.isInteger(phaseFlags) && Math.floor(phaseFlags / 8) === 1 && l1Voltage !== null && neutralVoltage !== null && neutralVoltage > l1Voltage;
	const points: Datapoint[] = [];
	const neutral = swapped ? l1Voltage : neutralVoltage;
	if (neutral !== null && neutral >= 0) {
		points.push({
			id: "Power.VoltageN",
			type: "number",
			role: "value.voltage",
			desc: "Measured voltage of the neutral conductor",
			unit: "V",
			value: round(neutral, 2),
		});
	}
	for (let phase = 1; phase <= 3; phase++) {
		const current = at(3 + phase);
		if (current !== null) {
			points.push({
				id: `Power.CurrentL${phase}`,
				type: "number",
				role: "value.current",
				desc: `Measured current of grid phase L${phase}`,
				unit: "A",
				value: round(api === "v1" ? current / 10 : current, 2),
			});
		}
		const power = swapped && phase === 1 ? at(10) : at(6 + phase);
		if (power !== null) {
			points.push({
				id: `Power.PowerL${phase}`,
				type: "number",
				role: "value.power",
				desc: `Measured power of grid phase L${phase}`,
				unit: "W",
				value: Math.round(api === "v1" ? power * 100 : power),
			});
		}
		const powerFactor = api === "v1" ? (swapped && phase === 1 ? at(15) : at(11 + phase)) : null;
		if (powerFactor !== null) {
			points.push({
				id: `Power.PowerFactorL${phase}`,
				type: "number",
				role: "value",
				desc: `Power factor of grid phase L${phase}`,
				unit: "%",
				value: round(powerFactor, 1),
			});
		}
	}
	return points;
}

/** Options of {@link diagnosticDatapoints} */
export interface DiagnosticOptions {
	/** API the status object comes from */
	api: StatusApi;
	/** API V1 phase bit field (`pha`) for the L/N swap of single-phase supplies, `NaN` when unknown */
	phaseFlags: number;
	/** publish the per-phase values of `nrg` (only from the read that delivers `nrg` unconverted) */
	phaseDetails: boolean;
	/** publish `err` (the API V2 error codes win over the API V1 ones, which mean something else) */
	includeError: boolean;
}

/**
 * Maps a raw status object to all diagnostic datapoints it contains. Keys that are missing, null or
 * malformed give no datapoint.
 *
 * @param status raw status object (API V1 `/status` or API V2 `/api/status`)
 * @param options see {@link DiagnosticOptions}
 * @returns the datapoints, relative to `Wallbox_<n>`
 */
export function diagnosticDatapoints(status: Record<string, unknown>, options: DiagnosticOptions): Datapoint[] {
	const points: Datapoint[] = [...temperatureDatapoints(status.tma)];
	const controller = numberOf(status.tmp);
	if (controller !== null) {
		points.push({
			id: "info.temperatureController",
			type: "number",
			role: "value.temperature",
			desc: "Temperature of the controller (API V1 tmp)",
			unit: "°C",
			value: controller,
		});
	}
	if (options.includeError && status.err !== undefined) {
		points.push(...errorDatapoints(status.err, options.api));
	}
	points.push(...modelStatusDatapoints(status.modelStatus));
	if (options.phaseDetails) {
		points.push(...phaseDatapoints(status.nrg, options.phaseFlags, options.api));
	}
	const cableLimit = numberOf(status.cbl);
	if (cableLimit !== null) {
		points.push({
			id: "info.cableCurrentLimit",
			type: "number",
			role: "value.current",
			desc: "Current limit coded in the plugged cable (0 = no cable coding)",
			unit: "A",
			value: cableLimit,
		});
	}
	const cableLock = numberOf(status.cus);
	if (cableLock !== null) {
		points.push({
			id: "info.cableLockState",
			type: "number",
			role: "value",
			desc: "Cable lock state (API V2 cus)",
			states: statesOf(CABLE_LOCK_TEXT),
			value: cableLock,
		});
	}
	const wifiState = numberOf(status.wst);
	if (wifiState !== null) {
		points.push({
			id: "info.wifiState",
			type: "number",
			role: "value",
			desc: "WiFi connection status of the charger",
			states: statesOf(WIFI_STATE_TEXT),
			value: wifiState,
		});
	}
	const wifiSignal = numberOf(status.rssi);
	if (wifiSignal !== null) {
		points.push({
			id: "info.wifiSignal",
			type: "number",
			role: "value.rssi",
			desc: "WiFi signal strength of the charger",
			unit: "dBm",
			value: wifiSignal,
		});
	}
	if (typeof status.sse === "string" && status.sse.trim() !== "") {
		points.push({
			id: "info.serialNumber",
			type: "string",
			role: "info.serial",
			desc: "Serial number of the charger",
			value: status.sse.trim(),
		});
	}
	return points;
}

/** What {@link DatapointWriter} needs from the adapter */
export interface DatapointTarget {
	/** creates or updates an object, keeping its other settings (e.g. history) */
	extendObject(id: string, object: ioBroker.PartialObject): Promise<unknown>;
	/** writes a state */
	setState(id: string, state: { val: DatapointValue; ack: boolean }): Promise<unknown>;
}

/**
 * Writes {@link Datapoint}s as read-only states and only writes a value when it differs from the one
 * written last, so a charger polled every few seconds does not produce a state change per datapoint and
 * cycle. The object of a datapoint is created (or refreshed) once per adapter run, before its first value.
 */
export class DatapointWriter {
	private readonly objectsReady = new Set<string>();
	private readonly lastValues = new Map<string, DatapointValue>();

	/**
	 * @param target adapter functions used to write objects and states
	 */
	constructor(private readonly target: DatapointTarget) {}

	/**
	 * Writes the datapoints that changed since the last call.
	 *
	 * @param basePath object ID of the wallbox (e.g. `Wallbox_0`)
	 * @param datapoints datapoints relative to `basePath`
	 */
	async write(basePath: string, datapoints: readonly Datapoint[]): Promise<void> {
		for (const point of datapoints) {
			const id = `${basePath}.${point.id}`;
			if (this.lastValues.has(id) && this.lastValues.get(id) === point.value) {
				continue;
			}
			if (!this.objectsReady.has(id)) {
				await this.target.extendObject(id, {
					type: "state",
					common: {
						name: point.id.split(".").pop() ?? point.id,
						type: point.type,
						role: point.role,
						desc: point.desc,
						read: true,
						write: false,
						...(point.unit !== undefined ? { unit: point.unit } : {}),
						...(point.states !== undefined ? { states: point.states } : {}),
					},
					native: {},
				});
				this.objectsReady.add(id);
			}
			await this.target.setState(id, { val: point.value, ack: true });
			this.lastValues.set(id, point.value);
		}
	}

	/**
	 * Forgets the last written value of a state, e.g. because it was reset to `null` from outside: the next
	 * reading is written even if it equals the one before the reset.
	 *
	 * @param id full object ID of the state
	 */
	forget(id: string): void {
		this.lastValues.delete(id);
	}
}
