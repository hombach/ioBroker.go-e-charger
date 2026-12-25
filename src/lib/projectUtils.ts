import type * as utils from "@iobroker/adapter-core";
import type { ChargePowerTrack } from "./chargeManagerUtils";

/**
 * IWallboxInfo
 */
export interface IWallboxInfo {
	/**
	 * ID of charger
	 */
	ID: number;
	/**
	 * IP address of the charger
	 */
	ipAddress: string;
	/**
	 * Read-only mode - no control commands are sent to this charger
	 */
	readOnlyMode: boolean;
	/**
	 * Whether the last API V1 read reached the charger (`null` before the first read).
	 * Mirrors `Wallbox_<n>.info.connection`, which is only written when this changes.
	 */
	Online: boolean | null;
	/**
	 * Firmware version
	 */
	Firmware: string;
	/**
	 * Hardware version
	 */
	Hardware: string;
	/**
	 * Hardware version is minimum V3, so API V2 is available
	 */
	HardwareMin3: boolean;
	/**
	 * The last API V2 read delivered RFID card data (`cards` or `c<i>n/e/i`), so the API V1 RFID keys are not needed
	 */
	RfidFromV2: boolean;
	/**
	 * HTTP API the charger is read and controlled with: `v1` (API V1, plus API V2 on gen 3+) or `v2`
	 * (API V2 only, for chargers without API V1 such as the go-e CORE / PRO - #939)
	 */
	ApiMode: "v1" | "v2";
	/**
	 * Whether the API of the charger is known: it answered on API V1, or on API V2 while API V1 failed.
	 * While false, a charger that does not answer on API V1 is probed on API V2 again every few cycles.
	 */
	ApiDetected: boolean;
	/**
	 * Cycles until the next API V2 detection of a charger whose API is not known yet
	 */
	ApiDetectCountdown: number;
	/**
	 * The charger refused the filtered API V2 read with HTTP 400 and answered the full status - it is read
	 * without filter from then on (API V2 only, safety net for #939)
	 */
	ApiV2Unfiltered: boolean;
	/**
	 * `modelStatus` of the last API V2 read - why the charger charges or not (2 = waits for RFID/app
	 * authorization); `NaN` when unknown
	 */
	ModelStatus: number;
	/**
	 * `trx` of the last API V2 read: `null` = no transaction, 0 = without card, otherwise card index + 1;
	 * `undefined` when not reported
	 */
	Transaction: number | null | undefined;
	/**
	 * Whether the "waits for RFID/app authorization" hint was logged for the current wait, so it is logged
	 * once per wait and not every cycle
	 */
	AuthWaitLogged: boolean;
	/**
	 * Whether the ChargeManager switches phases automatically (`Settings.PhaseMode` = 0). Only ever true
	 * when the instance settings allow automatic switching for this wallbox and the hardware supports it
	 * (or is not known yet, because the charger has not answered since adapter start).
	 */
	AutoPhase: boolean;
	/**
	 * GridPhases
	 */
	GridPhases: number;
	/**
	 * ChargeNOW
	 */
	ChargeNOW: boolean;
	/**
	 * ChargeManager
	 */
	ChargeManager: boolean;
	/**
	 * ChargeCurrent
	 */
	ChargeCurrent: number;
	/**
	 * ChargePower
	 */
	ChargePower: number;
	/**
	 * Mirrors `Wallbox_<n>.Power.ChargingAllowed` in memory so polling loops do not re-read it from js-controller
	 */
	ChargingAllowed: boolean;
	/**
	 * Mirrors `Wallbox_<n>.statistics.chargedEnergy` (lifetime kWh) in memory for global statistics
	 */
	ChargedEnergy: number;
	/**
	 * Manual 1-/3-phase request from `Settings.Charge3Phase`; drives ChargeNOW and ChargeManager
	 * when automatic phase switching is off. Never written by the automatic switching.
	 */
	Charge3Phase: boolean;
	/**
	 * Target phase mode the automatic ChargeManager phase switching wants this cycle (true = 3-phase).
	 * Kept separate from the manual {@link Charge3Phase} request so the automation never overwrites it.
	 */
	ManagedCharge3Phase: boolean;
	/**
	 * EnabledPhases
	 */
	EnabledPhases: number;
	/**
	 * `psm` the charger last reported (0 = its own automatic phase switching, 1 = one phase, 2 = three phases); `NaN` when unknown
	 */
	PhaseSwitchMode: number;
	/**
	 * Phases the charger charges on (API V1 `pha` bits 0-2, after the contactor)
	 */
	ActivePhases: number;
	/**
	 * Whether the hint that the adapter overrides the charger's automatic phase switching (`psm` 0) was logged
	 */
	PhaseAutoNoticeLogged: boolean;
	/**
	 * MeasuredMaxChargeAmp
	 */
	MeasuredMaxChargeAmp: number;
	/** Highest measured phase current in amperes, not rounded (`MeasuredMaxChargeAmp` is) */
	MeasuredMaxPhaseCurrent: number;
	/**
	 * Whether the configured battery policy currently permits EV charging
	 */
	BatteryReady: boolean;
	/**
	 * go-e car state (1 = no vehicle, 2 = charging, 3 = waiting for vehicle, 4 = finished; 0 = unknown)
	 */
	CarState: number;
	/**
	 * MinAmp
	 */
	MinAmp: number;
	/**
	 * MaxAmp
	 */
	MaxAmp: number;
	/**
	 * Maximum charging current the charger hardware/cable accepts (0 = unknown)
	 */
	HardwareMaxAmp: number;
	/**
	 * Minimum charging current the charger hardware accepts (0 = unknown)
	 */
	HardwareMinAmp: number;
	/**
	 * DelayOff
	 */
	DelayOff: number;
	/**
	 * Consecutive cycles a pending automatic one-/three-phase switch has held (anti-flapping dwell)
	 */
	PhaseSwitchDelay: number;
	/**
	 * Consecutive cycles the wallbox has drawn clearly below its commanded current (dwell before the
	 * installation budget reclaims its unused capacity for other wallboxes)
	 */
	ReclaimDelay: number;
	/**
	 * Last published reason for the current charging decision, so a change is logged only once
	 */
	ChargeState: string;
	/**
	 * Charge release and currents the charger reported in the last successful API V1 read
	 */
	Reported: Partial<Record<"alw" | "amp" | "amx", number>>;
	/**
	 * Charge release last written to the charger, or `null` while none was written since the last
	 * failed read. Compared against the reported one to notice a release the charger ignored.
	 */
	RequestedAllow: number | null;
	/**
	 * Consecutive cycles the charger reported a charge release other than the requested one
	 */
	ReleaseRejects: number;
	/**
	 * Consecutive cycles the connected vehicle ignored an active charge release
	 */
	IdleReleaseDelay: number;
	/**
	 * Charge release was withdrawn because the vehicle stopped charging; blocks re-enabling
	 */
	IdleReleaseLatched: boolean;
	/**
	 * Whether a vehicle was connected at any point of the running ChargeNOW session. Only then does
	 * "no vehicle" mean unplugged - before that ChargeNOW is still waiting for one.
	 */
	ChargeNowSawVehicle: boolean;
	/**
	 * Whether the vehicle drew power at any point during the running ChargeNOW session. Only then
	 * does "no power" mean the charge ended - before that the vehicle has not started charging yet.
	 */
	ChargeNowSawCharging: boolean;
	/**
	 * Consecutive cycles the connected vehicle drew no power during ChargeNOW (counted apart from
	 * {@link IWallboxInfo.IdleReleaseDelay}, which is reset every cycle while ChargeNOW runs)
	 */
	ChargeNowIdleDelay: number;
	/**
	 * Whether the adapter itself gave the current charge release. Only such a release is withdrawn
	 * while ChargeNOW and ChargeManager are both switched off; one given elsewhere is left alone.
	 */
	ReleasedByAdapter: boolean;
	/**
	 * Whether the ChargeManager controlled this charger in the previous cycle. When it takes over,
	 * its controller state is seeded from the charger instead of carried over from an earlier run.
	 */
	ChargeManagerRunning: boolean;
	/** `frc` from the last API V2 read, `NaN` without one */
	ForceState: number;
	/** Minimum time between two phase switches (`mptwt`) in milliseconds */
	PhaseToggleWaitMs: number;
	/** When the adapter last switched the phase mode, `null` if not since the start */
	LastPhaseSwitchMs: number | null;
	/** Phase count decided on or requested that waits for the charge release, `null` if none */
	PendingPhases: number | null;
	/** Charging power learned from the connected vehicle (admin `learnChargePower`), see `trackChargePower` */
	ChargePowerTrack: ChargePowerTrack;
	/**
	 * CurrentHysteresis
	 */
	CurrentHysteresis: number;
	/**
	 * SetOptAmp
	 */
	SetOptAmp: number;
	/**
	 * SetOptAllow
	 */
	SetOptAllow: boolean;
	/**
	 * SetAmp
	 */
	SetAmp: number;
	/**
	 * SetAllow
	 */
	SetAllow: boolean;
}

/* ═══════════════════════════════════════════════════════════════════════════════════════════════
 * ║  SHARED REGION — class ProjectUtils                                                            ║
 * ║  Keep this block IDENTICAL across all of my own ioBroker adapters                              ║
 * ║  (tibberlink, go-e-charger, chargemaster, goodwe-pv, teslafi, …).                              ║
 * ║  Everything ABOVE this banner is adapter-specific and must NOT be copied.                      ║
 * ║  When you change anything below, bump the date and propagate the block to the other adapters.  ║
 * ║  Last changed: 2026-08-09                                                                      ║
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */

/**
 * ProjectUtils
 */
/** How long object IDs and written values are remembered before they are checked / written again (self-healing). */
export const KNOWN_OBJECTS_TTL_MS = 3_600_000;

/** Object IDs known to exist and values last written with ack, shared by all helpers of one adapter instance. */
const knownObjects = new WeakMap<utils.AdapterInstance, { ids: Set<string>; values: Map<string, ioBroker.StateValue>; since: number }>();

/**
 * ProjectUtils
 */
export class ProjectUtils {
	adapter: utils.AdapterInstance;

	/**
	 * constructor
	 *
	 * @param adapter - ioBroker adapter instance
	 */
	constructor(adapter: utils.AdapterInstance) {
		this.adapter = adapter;
	}

	/**
	 * Returns the cache entry of the adapter instance; it is reset every {@link KNOWN_OBJECTS_TTL_MS}, so an object
	 * deleted by the user is created again and every value is written again at the latest after that time.
	 *
	 * @returns The shared cache entry.
	 */
	private cacheEntry(): { ids: Set<string>; values: Map<string, ioBroker.StateValue>; since: number } {
		let entry = knownObjects.get(this.adapter);
		if (!entry || Date.now() - entry.since > KNOWN_OBJECTS_TTL_MS) {
			entry = { ids: new Set<string>(), values: new Map<string, ioBroker.StateValue>(), since: Date.now() };
			knownObjects.set(this.adapter, entry);
		}
		return entry;
	}

	/**
	 * Returns the set of object IDs known to exist (shared by all ProjectUtils helpers of the adapter instance).
	 *
	 * @returns The shared set of relative object IDs.
	 */
	protected knownObjectIds(): Set<string> {
		return this.cacheEntry().ids;
	}

	/**
	 * Creates an object if it does not exist yet (or merges it in forceMode). Objects created or found once are
	 * remembered, so following writes of the same state skip the object DB.
	 *
	 * @param id - Relative object ID.
	 * @param obj - Object to create.
	 * @param forceMode - true: always merge the object (extendObject), e.g. to update roles on start.
	 * @returns Resolves when the object exists.
	 */
	protected async ensureObject(id: string, obj: ioBroker.SettableObject, forceMode = false): Promise<void> {
		const ids = this.knownObjectIds();
		if (forceMode) {
			await this.adapter.extendObject(id, obj);
		} else if (!ids.has(id)) {
			await this.adapter.setObjectNotExistsAsync(id, obj);
		}
		ids.add(id);
	}

	/**
	 * Writes a value with ack, skipping the write if exactly this value was written by ProjectUtils before
	 * (write-on-change). Only used for read-only states: writeable states (e.g. Settings.*) are always written,
	 * so a user write with ack=false is never left unacknowledged.
	 *
	 * @param id - Relative state ID.
	 * @param value - Value to write.
	 * @param writeable - Whether the state is writeable by users.
	 * @returns Resolves when the value is written (or skipped).
	 */
	/**
	 * Writes a checkAndSet* value, or with dontUpdate only seeds / confirms an existing state:
	 * - missing state, val null/undefined or a value of the wrong type: write the default value (ack=true)
	 * - valid value with ack=false (e.g. written while the adapter was stopped): confirm that value (ack=true)
	 * - valid value with ack=true: no write
	 *
	 * @param stateName - Relative state ID.
	 * @param value - Value (default with dontUpdate) to write.
	 * @param writeable - Whether the state is writeable.
	 * @param dontUpdate - Keep an existing valid state value.
	 * @param type - Expected value type of the state.
	 */
	private async writeOrConfirm(
		stateName: string,
		value: ioBroker.StateValue,
		writeable: boolean,
		dontUpdate: boolean,
		type: "string" | "number" | "boolean",
	): Promise<void> {
		if (!dontUpdate) {
			await this.writeValue(stateName, value, writeable);
			return;
		}
		const existing = await this.adapter.getStateAsync(stateName);
		const val = existing?.val;
		const valid = val !== null && val !== undefined && typeof val === type && !(type === "number" && Number.isNaN(val));
		if (!existing || !valid) {
			await this.writeValue(stateName, value, writeable);
		} else if (!existing.ack) {
			await this.writeValue(stateName, val, writeable);
		}
	}

	private async writeValue(id: string, value: ioBroker.StateValue, writeable: boolean): Promise<void> {
		const values = this.cacheEntry().values;
		if (!writeable && values.has(id) && Object.is(values.get(id), value)) {
			return;
		}
		await this.adapter.setState(id, { val: value, ack: true });
		if (writeable) {
			values.delete(id);
		} else {
			values.set(id, value);
		}
	}

	/**
	 * Forgets the last written value of a state (or of all states below a prefix ending with "."), so the next
	 * checkAndSet* call writes it again. Call this whenever a state written by ProjectUtils is also written
	 * directly with adapter.setState().
	 *
	 * @param idOrPrefix - Relative state ID, or a prefix ending with ".".
	 */
	forgetValue(idOrPrefix: string): void {
		const values = this.cacheEntry().values;
		if (idOrPrefix.endsWith(".")) {
			for (const id of [...values.keys()]) {
				if (id.startsWith(idOrPrefix)) {
					values.delete(id);
				}
			}
		} else {
			values.delete(idOrPrefix);
		}
	}

	/**
	 * Replaces all characters not allowed in ioBroker object IDs with an underscore.
	 *
	 * Use this whenever a segment of an object ID is built from external data,
	 * e.g. names or IDs received from a device API.
	 *
	 * @param text - The raw text to be used as part of an object ID.
	 * @returns The sanitized text, safe for use in object IDs.
	 */
	sanitizeIdSegment(text: string): string {
		return text.replace(this.adapter.FORBIDDEN_CHARS, "_").trim();
	}

	/**
	 * Retrieves the value of a given state by its name.
	 *
	 * @param stateName - A string representing the name of the state to retrieve.
	 * @returns A Promise that resolves with the value of the state if it exists, otherwise resolves with null.
	 */
	async getStateValue(stateName: string): Promise<any> {
		try {
			const stateObject = await this.getState(stateName);
			return stateObject?.val ?? null; // errors have already been handled in getState()
		} catch (error) {
			this.adapter.log.error(`[getStateValue](${stateName}): ${error as Error}`);
			return null;
		}
	}

	/**
	 * Retrieves the state object by its name.
	 *
	 * @param stateName - A string representing the name of the state to retrieve.
	 * @returns A Promise that resolves with the object of the state if it exists, otherwise resolves with null.
	 */
	private async getState(stateName: string): Promise<ioBroker.State | null | undefined> {
		try {
			if (await this.verifyStateAvailable(stateName)) {
				// Get state value, so like: {val: false, ack: true, ts: 1591117034451, }
				const stateValueObject = await this.adapter.getStateAsync(stateName);
				if (!this.isLikeEmpty(stateValueObject)) {
					return stateValueObject;
				}
				throw new Error(`Unable to retrieve info from state '${stateName}'.`);
			}
		} catch (error) {
			this.adapter.log.error(`[asyncGetState](${stateName}): ${error as Error}`);
			return null;
		}
	}

	/**
	 * Verifies the availability of a state by its name.
	 *
	 * @param stateName - A string representing the name of the state to verify.
	 * @returns A Promise that resolves with true if the state exists, otherwise resolves with false.
	 */
	private async verifyStateAvailable(stateName: string): Promise<boolean> {
		const ids = this.knownObjectIds();
		if (ids.has(stateName)) {
			return true;
		}
		const stateObject = await this.adapter.getObjectAsync(stateName); // Check state existence
		if (!stateObject) {
			this.adapter.log.debug(`[verifyStateAvailable](${stateName}): State does not exist.`);
			return false;
		}
		ids.add(stateName);
		return true;
	}

	/**
	 * Get foreign state value
	 *
	 * @param stateName - Full path to state, like 0_userdata.0.other.isSummer
	 * @returns State value, or null if error
	 */
	// eslint-disable-next-line @typescript-eslint/no-redundant-type-constituents
	async asyncGetForeignStateVal(stateName: string): Promise<any | null> {
		try {
			const stateObject = await this.asyncGetForeignState(stateName);
			if (stateObject == null) {
				return null;
			} // errors thrown already in asyncGetForeignState()
			return stateObject.val;
		} catch (error) {
			this.adapter.log.error(`[asyncGetForeignStateValue](${stateName}): ${error as Error}`);
			return null;
		}
	}

	/**
	 * Get foreign state
	 *
	 * @param stateName - Full path to state, like 0_userdata.0.other.isSummer
	 * @returns State object: {val: false, ack: true, ts: 1591117034451, …}, or null if error
	 */
	async asyncGetForeignState(stateName: string): Promise<ioBroker.State | null> {
		try {
			const stateObject = await this.adapter.getForeignObjectAsync(stateName); // Check state existence
			if (!stateObject) {
				throw new Error(`State '${stateName}' does not exist.`);
			} else {
				// Get state value, so like: {val: false, ack: true, ts: 1591117034451, …}
				const stateValueObject = await this.adapter.getForeignStateAsync(stateName);
				if (!this.isLikeEmpty(stateValueObject)) {
					return stateValueObject ?? null;
				}
				throw new Error(`Unable to retrieve info from state '${stateName}'.`);
			}
		} catch (error) {
			this.adapter.log.error(`[asyncGetForeignState](${stateName}): ${error as Error}`);
			return null;
		}
	}

	/**
	 * Checks if the given input variable is effectively empty.
	 *
	 * This method examines the provided `inputVar` to determine if it contains any meaningful data.
	 * It performs a series of transformations to strip out whitespace and common punctuation, then checks if the result is an empty string.
	 *
	 * @param inputVar - The state variable to check, which can be of type `ioBroker.State`, `null`, or `undefined`.
	 * @returns A boolean indicating whether the input variable is considered empty (`true` if empty, `false` otherwise).
	 */
	isLikeEmpty(inputVar: unknown): boolean {
		if (inputVar === undefined || inputVar === null) {
			return true;
		}
		switch (typeof inputVar) {
			case "string":
				return isEmptyText(inputVar);
			case "object":
				if (Array.isArray(inputVar)) {
					return inputVar.every(item => this.isLikeEmpty(item));
				}
				for (const key in inputVar) {
					if (Object.prototype.hasOwnProperty.call(inputVar, key) && !isEmptyText(key)) {
						return false;
					}
				}
				return true;
			default:
				return false; // numbers (incl. 0) and booleans (incl. false) are content
		}
	}

	/**
	 * Checks if a string state exists, creates it if necessary, and updates its value.
	 *
	 * @param stateName - A string representing the name of the state.
	 * @param value - The string value to set for the state.
	 * @param description - Optional description for the state (default is "-").
	 * @param role - Optional role type for the state (default is "text").
	 * @param writeable - Optional boolean indicating if the state should be writeable (default is false).
	 * @param dontUpdate - Optional boolean indicating if the state should not be updated if it already exists (default is false).
	 * @param forceMode - Optional boolean indicating if the state should be reinitiated if it already exists (default is false).
	 * @returns A Promise that resolves when the state is checked, created (if necessary), and updated.
	 */
	async checkAndSetValue(
		stateName: string,
		value: string,
		description = "-",
		role = "text",
		writeable = false,
		dontUpdate = false,
		forceMode = false,
	): Promise<void> {
		if (value?.trim()?.length) {
			const commonObj: ioBroker.StateCommon = {
				name: stateName.split(".").pop() ?? stateName,
				type: "string",
				role: role,
				desc: description,
				read: true,
				write: writeable,
			};
			// forceMode uses extendObject (merge) instead of setObject, so user customizations
			// (e.g. history/logging settings) on the state are preserved across restarts (see #927 / S5054).
			await this.ensureObject(stateName, { type: "state", common: commonObj, native: {} }, forceMode);

			await this.writeOrConfirm(stateName, value, writeable, dontUpdate, "string");
		}
	}

	/**
	 * Checks if a number state exists, creates it if necessary, and updates its value.
	 *
	 * @param stateName - A string representing the name of the state.
	 * @param value - The number value to set for the state.
	 * @param description - Optional description for the state (default is "-").
	 * @param unit - Optional unit string to set for the state (default is undefined).
	 * @param role - Optional role type for the state (default is "value").
	 * @param writeable - Optional boolean indicating if the state should be writeable (default is false).
	 * @param dontUpdate - Optional boolean indicating if the state should not be updated if it already exists (default is false).
	 * @param forceMode - Optional boolean indicating if the state should be reinitiated if it already exists (default is false).
	 * @param min - Optional number setting allowed value minimum
	 * @param max - Optional number setting allowed value maximum
	 * @param step - Optional number setting value step
	 * @returns A Promise that resolves when the state is checked, created (if necessary), and updated.
	 */
	async checkAndSetValueNumber(
		stateName: string,
		value: number,
		description = "-",
		unit?: string,
		role = "value",
		writeable = false,
		dontUpdate = false,
		forceMode = false,
		min?: number,
		max?: number,
		step?: number,
	): Promise<void> {
		if (value !== undefined) {
			const commonObj: ioBroker.StateCommon = {
				name: stateName.split(".").pop() ?? stateName,
				type: "number",
				role: role,
				desc: description,
				read: true,
				write: writeable,
				// Add unit, min, max and step only if provided and not null/undefined — note that 0 is a valid value!
				...(unit != null ? { unit } : {}),
				...(min != null ? { min } : {}),
				...(max != null ? { max } : {}),
				...(step != null ? { step } : {}),
			};

			// forceMode uses extendObject (merge) instead of setObject, so user customizations
			// (e.g. history/logging settings) on the state are preserved across restarts (see #927 / S5054).
			await this.ensureObject(stateName, { type: "state", common: commonObj, native: {} }, forceMode);

			await this.writeOrConfirm(stateName, value, writeable, dontUpdate, "number");
		}
	}

	/**
	 * Checks if a boolean state exists, creates it if necessary, and updates its value.
	 *
	 * @param stateName - A string representing the name of the state.
	 * @param value - The boolean value to set for the state.
	 * @param description - Optional description for the state (default is "-").
	 * @param role - Optional role type for the state (default is "indicator").
	 * @param writeable - Optional boolean indicating if the state should be writeable (default is false).
	 * @param dontUpdate - Optional boolean indicating if the state should not be updated if it already exists (default is false).
	 * @param forceMode - Optional boolean indicating if the state should be overwritten if it already exists (default is false).
	 * @returns A Promise that resolves when the state is checked, created (if necessary), and updated.
	 */
	async checkAndSetValueBoolean(
		stateName: string,
		value: boolean,
		description = "-",
		role = "indicator",
		writeable = false,
		dontUpdate = false,
		forceMode = false,
	): Promise<void> {
		if (value !== undefined && value !== null) {
			const commonObj: ioBroker.StateCommon = {
				name: stateName.split(".").pop() ?? stateName,
				type: "boolean",
				role: role,
				desc: description,
				read: true,
				write: writeable,
			};

			// forceMode uses extendObject (merge) instead of setObject, so user customizations
			// (e.g. history/logging settings) on the state are preserved across restarts (see #927 / S5054).
			await this.ensureObject(stateName, { type: "state", common: commonObj, native: {} }, forceMode);

			await this.writeOrConfirm(stateName, value, writeable, dontUpdate, "boolean");
		}
	}

	/**
	 * Checks if a folder object exists, creates it if necessary.
	 *
	 * @param folderObjectName - Object ID of the folder (e.g. Charger)
	 * @param name - Display name of the folder
	 * @param icon - Optional icon name/path (e.g. `go-eCharger.png`)
	 * @param forceMode - overwrite existing object
	 * @returns Promise<void>
	 */
	async checkAndSetFolder(folderObjectName: string, name?: string, icon = "", forceMode = false): Promise<void> {
		const commonObj: ioBroker.MetaCommon = {
			type: "meta.folder",
			name: name ?? folderObjectName.split(".").pop() ?? folderObjectName,
			desc: "",
		};
		if (icon) {
			commonObj.icon = icon;
		}
		await (forceMode
			? this.adapter.extendObject(folderObjectName, {
					type: "folder",
					common: commonObj,
					native: {},
				})
			: this.adapter.setObjectNotExistsAsync(folderObjectName, {
					type: "folder",
					common: commonObj,
					native: {},
				}));
	}

	/**
	 * Checks if a device object exists, creates it if necessary.
	 *
	 * @param deviceObjectName - Object ID of the device (e.g. Charger.0)
	 * @param name - Display name of the device (default: derived from ID)
	 * @param onlineId - Optional state ID for online status binding (e.g. `info.connection`)
	 * @param icon - Optional icon name/path (e.g. `go-eCharger.png`)
	 * @param forceMode - Optional boolean indicating if the device should be overwritten if it already exists (default is false).
	 * @returns Promise<void>
	 */
	async checkAndSetDevice(deviceObjectName: string, name?: string, onlineId = "", icon = "", forceMode = false): Promise<void> {
		const commonObj: ioBroker.DeviceCommon = {
			name: name ?? deviceObjectName.split(".").pop() ?? deviceObjectName,
			desc: "",
		};
		if (onlineId) {
			commonObj.statusStates = {
				onlineId,
			};
		}
		if (icon) {
			commonObj.icon = icon;
		}
		await (forceMode
			? this.adapter.extendObject(deviceObjectName, {
					type: "device",
					common: commonObj,
					native: {},
				})
			: this.adapter.setObjectNotExistsAsync(deviceObjectName, {
					type: "device",
					common: commonObj,
					native: {},
				}));
	}

	/**
	 * Checks if a channel object exists, creates it if necessary.
	 *
	 * @param channelObjectName - Object ID of the channel (e.g. Charger.0.Info)
	 * @param name - Display name of the channel (default: derived from ID)
	 * @param icon - Optional icon name/path (e.g. `go-eCharger.png`)
	 * @param forceMode - Optional boolean indicating if the device should be overwritten if it already exists (default is false).
	 * @returns Promise<void>
	 */
	async checkAndSetChannel(channelObjectName: string, name?: string, icon = "", forceMode = false): Promise<void> {
		const commonObj: ioBroker.ChannelCommon = {
			name: name ?? channelObjectName.split(".").pop() ?? channelObjectName,
			desc: "",
		};
		if (icon) {
			commonObj.icon = icon;
		}
		await (forceMode
			? this.adapter.extendObject(channelObjectName, {
					type: "channel",
					common: commonObj,
					native: {},
				})
			: this.adapter.setObjectNotExistsAsync(channelObjectName, {
					type: "channel",
					common: commonObj,
					native: {},
				}));
	}

	/**
	 * Generates a formatted error message based on the provided error object and context.
	 *
	 * @param error - The error object containing information about the error, such as status and error messages.
	 * @param context - A string providing context for where the error occurred.
	 * @returns A string representing the formatted error message.
	 */
	public generateErrorMessage(error: unknown, context: string): string {
		let errorMessages = "";
		// narrow the unknown error to the optional shape we read from
		const err = (error ?? {}) as {
			errors?: { message?: string }[];
			message?: string;
			statusMessage?: string;
			statusText?: string;
		};
		// Check if error object has an 'errors' property that is an array
		if (err.errors && Array.isArray(err.errors)) {
			// Iterate over the array of errors and concatenate their messages
			for (const e of err.errors) {
				if (errorMessages) {
					errorMessages += ", ";
				}
				errorMessages += e.message;
			}
		} else if (err.message) {
			errorMessages = err.message; // If 'errors' array is not present, use the 'message' property of the error object
		} else {
			errorMessages = "Unknown error"; // If no 'errors' or 'message' property is found, default to "Unknown error"
		}
		// Construct the final error message string with status, context, and error messages
		return `Error (${err.statusMessage || err.statusText || "Unknown Status"}) occurred during: -${context}- : ${errorMessages}`;
	}
}

/**
 * Whether a text consists only of whitespace, quotes and brackets (the characters the former
 * JSON-based check stripped), without allocating.
 *
 * @param text - Text to check.
 * @returns true if the text has no other characters.
 */
function isEmptyText(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (!(c === '"' || c === "'" || c === "[" || c === "]" || c === "{" || c === "}" || c.trim() === "")) {
			return false;
		}
	}
	return true;
}
