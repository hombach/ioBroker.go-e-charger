// The adapter-core module gives you access to the core ioBroker functions you need to create an adapter
import * as utils from "@iobroker/adapter-core";
import axios, { type AxiosInstance } from "axios";
import {
	acceptGridMeterState,
	activePhasesFromFlags,
	API_DETECT_RETRY_CYCLES,
	API_V2_PROBE_KEYS,
	apiV2AuthorizeWrite,
	apiV2ErrorRejection,
	apiV2OnlyStatusUrl,
	apiV2StatusUrl,
	apiV2WriteFor,
	apiV2WriteRejection,
	autoPhaseSupported,
	buildChargerCommands,
	carryCurrentOverPhaseSwitch,
	chargePowerFromStatusV1,
	chargerPauseMs,
	connectionTransition,
	decideChargeManagerFleet,
	decideChargeNowEnd,
	decideIdleRelease,
	decidePhaseSwitch,
	decisionAfterPhaseSwitch,
	DEFAULT_MAXIMUM_BATTERY_BONUS,
	DEFAULT_PHASE_TOGGLE_WAIT_MS,
	DEFAULT_RESERVE_POWER,
	DEFAULT_SUPPLY_LIMIT_IMPORT_MINUTES,
	DEFAULT_SUPPLY_LIMIT_IMPORT_THRESHOLD,
	DEFAULT_SUPPLY_LIMIT_RELAX_RATE,
	describeApiHttpError,
	describeHold,
	dropUnchangedChargerCommands,
	effectiveCurrentDemand,
	enabledPhasesState,
	enforceOffState,
	evaluateBatteryAvailability,
	evaluateGridMeterReading,
	FORCE_STATE_ON,
	gridFrequencyFromStatus,
	holdRejectedRelease,
	httpStatusOf,
	IDLE_RELEASE_DELAY_MS,
	isConnectionError,
	isStatusV1Answer,
	isVehicleDisconnected,
	isVehiclePluggedIn,
	limitTotalCurrent,
	LIVE_WALLBOX_STATES,
	MAX_AMP_TOTAL,
	MAX_CHARGE_CURRENT,
	mayWritePhaseSwitch,
	MIN_CHARGE_CURRENT,
	negatePowerValue,
	normalizeStatusV2,
	parseRfidCardsV1,
	parseRfidCardsV2,
	parseWallboxIndex,
	PHASE_MODE_AUTO,
	PHASE_SWITCH_DOWN_DELAY_MS,
	PHASE_SWITCH_MODE_CHARGER_AUTO,
	PHASE_SWITCH_UP_DELAY_MS,
	phaseAutoOverrideNotice,
	phaseFlagsFromV2,
	phaseModeOf,
	phaseModeToSend,
	phasesInUse,
	phaseSwitchDwellCycles,
	phaseSwitchStartsWait,
	phaseVoltagesFromNrg,
	planningPhases,
	RELEASE_RETRY_INTERVAL,
	RELEASE_RETRY_LIMIT,
	releaseReadback,
	requestedAllowAfter,
	resolveGridInputMode,
	resolvePhaseModeWrite,
	resolveStartChargeCurrent,
	resolveWallboxCurrentLimits,
	retryApiV2Unfiltered,
	rfidCardsFromV1,
	seedChargeManagerState,
	START_CHARGE_CURRENT,
	shouldFallbackApiV2ToV1,
	statusV1FromV2,
	SUPPLY_LIMIT_RANGES,
	supplyLimitReleasePower,
	surplusInputsFromGridMeter,
	trackChargePower,
	updateReleaseRejects,
	updateSupplyLimit,
	validateMaxAmpTotal,
	waitsForAuthorization,
	wallboxLabel,
	withdrawReleaseWithModesOff,
	type ApiV2Write,
	type BatteryAvailabilityReason,
	type BatteryMode,
	type ChargeManagerDecision,
	type ChargerApiMode,
	type FleetParticipant,
	type GridInputMode,
	type GridMeterOptions,
	type GridMeterReading,
	type GridMeterSample,
	type RfidCardReading,
	type SupplyLimitOptions,
	type SupplyLimitState,
	type TotalCurrentAllocation,
	type TotalCurrentParticipant,
} from "./lib/chargeManagerUtils";
import { DatapointWriter, diagnosticDatapoints, sessionEnergyKWh, type StatusApi } from "./lib/datapoints";
import { attachHttpDebugLog } from "./lib/httpDebugLog";
import { ForeignStateCache } from "./lib/foreignStateCache";
import { ProjectUtils, type IWallboxInfo } from "./lib/projectUtils";

/** What the ChargeManager planned for one charger in the current cycle. */
interface WallboxChargePlan {
	/** Control decision, or null when the home-battery policy blocks charging */
	decision: ChargeManagerDecision | null;
	/** Why the home-battery policy blocked charging */
	batteryReason: BatteryAvailabilityReason;
}
// variables
let minHomeBatVal = 87;
let solarPower = 0;
let houseConsumption = 0;
let totalChargeEnergy = 0;
let totalChargePower = 0;
let chargeManagerReservePower = DEFAULT_RESERVE_POWER;
let chargeManagerMaxBatteryBonus = DEFAULT_MAXIMUM_BATTERY_BONUS;
let chargeManagerMinCurrent = MIN_CHARGE_CURRENT;
let maxChargeCurrent = MAX_CHARGE_CURRENT;
let maxAmpTotal = 0;
let chargeManagerBatteryMode: BatteryMode = "priority";
let chargeManagerBatterySocHysteresis = 0;
let chargeManagerBatterySocMaxAgeSeconds = 0;
let chargeManagerGridMode: GridInputMode = "pvAndConsumption";
let gridPowerStateId = "";
let gridMeterOptions: GridMeterOptions = { negate: false, ackOnly: false };
let gridPowerMaxAgeSeconds = 0;
// supply limit from the grid import (PV/consumption mode only); null while it is off
let supplyLimitOptions: SupplyLimitOptions | null = null;
// learned supply limit of the installation, see updateSupplyLimit; lives in memory only
let supplyLimitState: SupplyLimitState = { limit: null, importCycles: 0 };

class go_e_charger extends utils.Adapter {
	private projectUtils = new ProjectUtils(this);
	private readonly axiosInstance: AxiosInstance = axios.create({
		timeout: 5000, // ms - prevents a hanging request from blocking the state machine
	});
	private detachHttpDebugLog: (() => void) | null = null;
	private readonly foreignStateCache = new ForeignStateCache(this);
	/** Cached RFID card names (`Wallbox_<n>.RFID<cardNo>` -> name) to avoid periodic DB reads in setUnlockedByRFID */
	private readonly rfidCardNames = new Map<string, string>();
	/** writes the diagnostic datapoints (#922) and skips values that did not change */
	private datapointWriter = new DatapointWriter({
		extendObject: (id, object) => this.extendObject(id, object),
		setState: (id, state) => this.setState(id, state),
	});

	wallboxInfoList: IWallboxInfo[] = [];
	private stateMachineTimeout: ioBroker.Timeout | undefined;
	private isUnloading = false;
	/** Last accepted reading of the grid power state (grid meter mode, or the supply limit) */
	private gridMeterSample: GridMeterSample | null = null;
	/** Reason of the last grid meter check in the ChargeManager cycle, so a change is logged only once */
	private gridMeterReason: GridMeterReading["reason"] | null = null;

	/****************************************************************************************
	 * @param {Partial<utils.AdapterOptions>} [options={}]
	 */
	public constructor(options: Partial<utils.AdapterOptions> = {}) {
		super({
			...options,
			name: "go-e-charger",
		});
		this.on("ready", this.onReady.bind(this));
		// this.on("objectChange", this.onObjectChange.bind(this));
		this.on("stateChange", this.onStateChange.bind(this));
		// this.on("message", this.onMessage.bind(this));
		this.on("unload", this.onUnload.bind(this));
		this.wallboxInfoList = [];
	}

	/**
	 * Is called when databases are connected and adapter received configuration.
	 */
	private async onReady(): Promise<void> {
		// every request to a charger: URL, then status, duration and response length (#939)
		this.detachHttpDebugLog?.();
		this.detachHttpDebugLog = attachHttpDebugLog(this.axiosInstance, message => this.log.debug(message));
		if (!this.config.cycleTime) {
			this.log.warn(`Cycletime not configured or zero - will be set to 10 seconds`);
			this.config.cycleTime = 10000;
		} else if (this.config.cycleTime < 3000) {
			this.log.warn(`Cycletime configured too small (${this.config.cycleTime} ms) - will be set to 3 seconds`);
			this.config.cycleTime = 3000;
		} else if (this.config.cycleTime > 3600000) {
			this.log.warn(`Cycletime configured too large (${this.config.cycleTime} ms) - will be set to 1 hour`);
			this.config.cycleTime = 3600000;
		}
		this.log.info(`Cycletime set to: ${this.config.cycleTime / 1000} seconds`);

		minHomeBatVal = await this.projectUtils.getStateValue("Settings.Setpoint_HomeBatSoC"); // Get desired battery SoC
		this.log.debug(`Initial value for Setpoint HomeBatSoC: ${minHomeBatVal}%`);

		// ChargeManager: grid reserve and maximum battery bonus - fall back to defaults on missing/invalid config
		chargeManagerReservePower = this.validateNonNegativeConfig(this.config.chargeManagerReservePower, DEFAULT_RESERVE_POWER, "chargeManagerReservePower");
		chargeManagerMaxBatteryBonus = this.validateNonNegativeConfig(
			this.config.chargeManagerMaxBatteryBonus,
			DEFAULT_MAXIMUM_BATTERY_BONUS,
			"chargeManagerMaxBatteryBonus",
		);
		this.log.debug(`ChargeManager reserve: ${chargeManagerReservePower} W, max battery bonus: ${chargeManagerMaxBatteryBonus} W`);

		// ChargeManager min/max surplus charging current (separate from the ChargeNOW ChargeCurrent range)
		chargeManagerMinCurrent = this.validateBoundedIntConfig(
			this.config.chargeManagerMinCurrent,
			MIN_CHARGE_CURRENT,
			MIN_CHARGE_CURRENT,
			MAX_CHARGE_CURRENT,
			"chargeManagerMinCurrent",
		);
		maxChargeCurrent = this.validateBoundedIntConfig(
			this.config.maxChargeCurrent,
			MAX_CHARGE_CURRENT,
			START_CHARGE_CURRENT,
			MAX_CHARGE_CURRENT,
			"maxChargeCurrent",
		);
		if (chargeManagerMinCurrent > maxChargeCurrent) {
			this.log.warn(
				`chargeManagerMinCurrent (${chargeManagerMinCurrent} A) exceeds maxChargeCurrent (${maxChargeCurrent} A); using ${MIN_CHARGE_CURRENT}/${MAX_CHARGE_CURRENT} A`,
			);
			chargeManagerMinCurrent = MIN_CHARGE_CURRENT;
			maxChargeCurrent = MAX_CHARGE_CURRENT;
		}
		this.log.debug(`ChargeManager current range: ${chargeManagerMinCurrent}-${maxChargeCurrent} A`);

		// installation-wide current budget (fuse protection); 0 disables the cap
		const maxAmpTotalConfig = validateMaxAmpTotal(this.config.maxAmpTotal);
		if (!maxAmpTotalConfig.valid) {
			this.log.warn(
				`Config maxAmpTotal is invalid (${JSON.stringify(this.config.maxAmpTotal)}); allowed is 0 (disabled) or up to ${MAX_AMP_TOTAL} A - total current budget disabled`,
			);
		}
		maxAmpTotal = maxAmpTotalConfig.ampere;
		if (maxAmpTotal > 0) {
			this.log.debug(`Installation total current budget: ${maxAmpTotal} A`);
		}

		// ChargeManager: home-battery handling
		chargeManagerBatteryMode = this.validateBatteryModeConfig(this.config.batteryMode);
		chargeManagerBatterySocHysteresis = this.validateNonNegativeConfig(this.config.batterySocHysteresis, 0, "batterySocHysteresis");
		chargeManagerBatterySocMaxAgeSeconds = this.validateBoundedIntConfig(this.config.batterySocMaxAgeSeconds, 0, 0, 86400, "batterySocMaxAgeSeconds");
		this.log.debug(
			`ChargeManager battery mode: ${chargeManagerBatteryMode}, SoC hysteresis: ${chargeManagerBatterySocHysteresis}%, max SoC age: ${chargeManagerBatterySocMaxAgeSeconds} s`,
		);

		await this.setupGridMeterInput();
		await this.setupForeignStateCache();

		const wallBoxList = Array.isArray(this.config.wallBoxList) ? this.config.wallBoxList : [];
		// normalize the config to the guarded array so all later accesses (firstStart, StateMachine,
		// onUnload, ...) see a valid array even if the config is missing or not an array.
		// Cast needed because the generated config type declares wallBoxList as a non-empty tuple,
		// while at runtime the admin UI may deliver an empty array.
		this.config.wallBoxList = wallBoxList as typeof this.config.wallBoxList;
		if (!wallBoxList.length) {
			this.log.warn("No wallBoxList configured or wallBoxList is not an array. Charger setup will be skipped.");
		} else {
			this.wallboxInfoList = wallBoxList.map((wallboxConfig, index) => ({
				ID: index,
				ipAddress: wallboxConfig.ipAddress,
				readOnlyMode: wallboxConfig.readOnlyMode,
				Online: null,
				Firmware: "0",
				Hardware: "V2",
				HardwareMin3: false,
				RfidFromV2: false,
				ApiMode: "v1",
				ApiDetected: false,
				ApiDetectCountdown: API_DETECT_RETRY_CYCLES,
				ApiV2Unfiltered: false,
				ModelStatus: Number.NaN,
				Transaction: undefined,
				AuthWaitLogged: false,
				AutoPhase: false,
				GridPhases: 0,
				ChargeNOW: false,
				ChargeManager: false,
				ChargeCurrent: 6,
				ChargePower: 0,
				ChargingAllowed: false,
				ChargedEnergy: 0,
				Charge3Phase: false,
				ManagedCharge3Phase: false,
				EnabledPhases: 0,
				PhaseSwitchMode: Number.NaN,
				ActivePhases: 0,
				PhaseAutoNoticeLogged: false,
				MeasuredMaxChargeAmp: 0,
				MeasuredMaxPhaseCurrent: 0,
				BatteryReady: false,
				CarState: 0,
				MinAmp: 6,
				MaxAmp: maxChargeCurrent,
				HardwareMaxAmp: 0,
				HardwareMinAmp: 0,
				DelayOff: 0,
				PhaseSwitchDelay: 0,
				ReclaimDelay: 0,
				ChargeState: "",
				Reported: {},
				RequestedAllow: null,
				ReleaseRejects: 0,
				IdleReleaseDelay: 0,
				IdleReleaseLatched: false,
				ChargeNowSawVehicle: false,
				ChargeNowSawCharging: false,
				ChargeNowIdleDelay: 0,
				ReleasedByAdapter: false,
				ChargeManagerRunning: false,
				ForceState: Number.NaN,
				PhaseToggleWaitMs: DEFAULT_PHASE_TOGGLE_WAIT_MS,
				LastPhaseSwitchMs: null,
				PendingPhases: null,
				ChargePowerTrack: { learned: {}, lastStep: null },
				CurrentHysteresis: 0,
				SetOptAmp: 5,
				SetOptAllow: false,
				SetAmp: 0,
				SetAllow: false,
			}));
			this.log.info(`WallboxInfoList initialised with ${this.wallboxInfoList.length} entries`);
		}

		this.subscribeStates(`Settings.*`); //all states changes inside the adapters settings namespace are subscribed
		this.subscribeStates(`Wallbox_*.Settings.*`); //all states changes inside the adapters settings namespace are subscribed

		// NOTE for later review: the runtime wallboxInfoList is built above via wallBoxList.map() and the
		// config list is re-iterated here. This double-iteration could be merged into a single loop.
		// Iterate the guarded local `wallBoxList` (not this.config.wallBoxList) so a non-array config is
		// handled consistently with the map() above and does not throw on .entries().
		try {
			for (const [iWB, wallBox] of wallBoxList.entries()) {
				this.log.debug(`Setting up Wallbox ${wallboxLabel(iWB, wallBox.chargerName)} with IP ${wallBox.ipAddress} in config`);
				if (!wallBox.ipAddress) {
					throw new Error(`Wallbox ${wallboxLabel(iWB, wallBox.chargerName)} - IP address not set - stopping adapter`);
				}

				// resolve the per-wallbox current limits from the installation limit and the optional
				// per-box user overrides (hardware caps are folded in later once the charger is read)
				const limits = resolveWallboxCurrentLimits({
					installationMaxCurrent: maxChargeCurrent,
					configuredMaxCurrent: wallBox.maxAmp,
					configuredMinCurrent: wallBox.minAmp,
					hardwareMaxCurrent: null,
					hardwareMinCurrent: null,
				});
				this.wallboxInfoList[iWB].MinAmp = limits.minCurrent;
				this.wallboxInfoList[iWB].MaxAmp = limits.maxCurrent;
				if (wallBox.minAmp && wallBox.maxAmp && wallBox.minAmp > wallBox.maxAmp) {
					this.log.warn(
						`Wallbox ${wallboxLabel(iWB, wallBox.chargerName)}: configured minAmp (${wallBox.minAmp} A) exceeds maxAmp (${wallBox.maxAmp} A); using ${limits.minCurrent}/${limits.maxCurrent} A`,
					);
				}
				this.log.debug(`Wallbox ${wallboxLabel(iWB, wallBox.chargerName)} current limits: ${limits.minCurrent}-${limits.maxCurrent} A`);

				// init device
				await this.projectUtils.checkAndSetDevice(
					`Wallbox_${iWB}`,
					wallBox.chargerName || `Wallbox ${iWB}`,
					`info.connection`,
					`go-eCharger.png`,
					true,
				);

				// init channel for settings and info states for each charger
				await this.projectUtils.checkAndSetChannel(`Wallbox_${iWB}.info`, `Informations about go-eCharger`, `go-eCharger.png`, true);
				await this.projectUtils.checkAndSetValueBoolean(`Wallbox_${iWB}.info.connection`, false, `Device connected`, "indicator.connected");
				// read-only: shows which IP address the adapter uses for this charger (from the instance config)
				await this.projectUtils.checkAndSetValue(
					`Wallbox_${iWB}.info.ipAddress`,
					wallBox.ipAddress,
					`Configured IP address of charger`,
					"info.ip",
					false,
					false,
					true,
				);
				await this.projectUtils.checkAndSetChannel(`Wallbox_${iWB}.Power`, `current wallbox power data`, `go-eCharger.png`, true);
				// Power.ChargeCurrent is read-only and was created with the writable role "level.current".
				// checkAndSetValueNumber only creates missing objects, so correct the role of an existing state once at startup.
				const powerChargeCurrentId = `Wallbox_${iWB}.Power.ChargeCurrent`;
				const powerChargeCurrent = await this.getObjectAsync(powerChargeCurrentId);
				if (powerChargeCurrent?.common && powerChargeCurrent.common.role !== "value.current") {
					await this.extendObject(powerChargeCurrentId, { common: { role: "value.current" } });
				}
				await this.projectUtils.checkAndSetChannel(`Wallbox_${iWB}.Settings`, `states to dynamically adjust wallbox settings`, `go-eCharger.png`, true);
				await this.projectUtils.checkAndSetChannel(`Wallbox_${iWB}.statistics`, `wallbox statistics data`, `go-eCharger.png`, true);

				// init settings values for each charger in wallboxInfoList
				await this.projectUtils.checkAndSetValueBoolean(`Wallbox_${iWB}.Settings.ChargeNOW`, false, `ChargeNOW enabled`, "switch", true, true);
				await this.projectUtils.checkAndSetValueBoolean(`Wallbox_${iWB}.Settings.ChargeManager`, false, `Charge Manager enabled`, "switch", true, true);
				// the minimum is only the start value of a new state: the user's ChargeNOW current survives a restart
				await this.projectUtils.checkAndSetValueNumber(
					`Wallbox_${iWB}.Settings.ChargeCurrent`,
					this.wallboxInfoList[iWB].MinAmp,
					`charge current output`,
					"A",
					"level.current",
					true,
					true,
					true,
					this.wallboxInfoList[iWB].MinAmp,
					this.wallboxInfoList[iWB].MaxAmp,
					1,
				);
				await this.projectUtils.checkAndSetValueBoolean(
					`Wallbox_${iWB}.Settings.Charge3Phase`,
					false,
					`Setting 3-phase charging`,
					"switch",
					true,
					true,
				);

				if (wallBox.ipAddress) {
					// chargers without API V1 (go-e CORE / PRO, #939) are detected first and read over API V2 only;
					// gen 3+ chargers with both APIs also poll API V2 only (single HTTP request instead of V1 + V2)
					if ((await this.detectApiMode(iWB)) === "v2") {
						await this.Read_ChargerAPIV2Only(iWB);
					} else if (this.wallboxInfoList[iWB].HardwareMin3) {
						const v2Ok = await this.Read_ChargerAPIV2Primary(iWB);
						if (!v2Ok && !this.wallboxInfoList[iWB].HardwareMin3) {
							await this.Read_ChargerAPIV1(iWB);
						}
					} else {
						await this.Read_ChargerAPIV1(iWB);
						// an unreachable charger cannot answer on API V2 either - skip the misleading "gen 1/2" warning
						if (this.wallboxInfoList[iWB].Online !== false) {
							await this.Read_ChargerAPIV2(iWB);
						}
					}
					// If the charger was unreachable during startup, seed cached read-only metrics once from persisted states
					if (this.wallboxInfoList[iWB].Online === false) {
						this.wallboxInfoList[iWB].ChargingAllowed = (await this.projectUtils.getStateValue(`Wallbox_${iWB}.Power.ChargingAllowed`)) == true;
						this.wallboxInfoList[iWB].ChargedEnergy = Number(await this.projectUtils.getStateValue(`Wallbox_${iWB}.statistics.chargedEnergy`)) || 0;
						this.wallboxInfoList[iWB].ChargePower = Number(await this.projectUtils.getStateValue(`Wallbox_${iWB}.Power.Charge`)) || 0;
					}
					this.log.info(`IP address of charger ${this.wallboxLabel(iWB)} found in config: ${wallBox.ipAddress}`);
					// Wallbox_<n>.info.connection is set by the read above (and confirmed in firstStart)
					// the charger read may have tightened the current limits (hardware/cable) - refresh the ChargeCurrent range
					await this.projectUtils.checkAndSetValueNumber(
						`Wallbox_${iWB}.Settings.ChargeCurrent`,
						this.wallboxInfoList[iWB].MinAmp,
						`charge current output`,
						"A",
						"level.current",
						true,
						true,
						true,
						this.wallboxInfoList[iWB].MinAmp,
						this.wallboxInfoList[iWB].MaxAmp,
						1,
					);
				}

				this.wallboxInfoList[iWB].ChargeNOW = await this.projectUtils.getStateValue(`Wallbox_${iWB}.Settings.ChargeNOW`); // Get charging override trigger
				this.wallboxInfoList[iWB].ChargeManager = await this.projectUtils.getStateValue(`Wallbox_${iWB}.Settings.ChargeManager`); // Get enable for charge manager
				if (this.wallboxInfoList[iWB].ChargeNOW) {
					// both on is left over from before the modes were exclusive; ChargeNOW used to win
					this.switchOffOtherMode(iWB, "ChargeManager", "ChargeNOW");
				}
				this.wallboxInfoList[iWB].ChargeCurrent = await this.projectUtils.getStateValue(`Wallbox_${iWB}.Settings.ChargeCurrent`); // Get current for charging override
				this.wallboxInfoList[iWB].Charge3Phase = await this.projectUtils.getStateValue(`Wallbox_${iWB}.Settings.Charge3Phase`); // Get enable of 3 phases for charging override

				// PhaseMode: 1 / 3 fix the phase count through Charge3Phase, 0 hands it to the automatic switching.
				// A wallbox with automatic switching enabled starts in automatic mode unless the user fixed a phase count
				// or it answered as a charger before gen 3; the automatic switching starts from the active phase count.
				const phaseModeId = `Wallbox_${iWB}.Settings.PhaseMode`;
				await this.extendObject(phaseModeId, {
					type: "state",
					common: {
						name: "PhaseMode",
						type: "number",
						role: "level",
						desc: `Phase mode: 1 = one phase, 3 = three phases, 0 = automatic switching (if enabled in the instance settings)`,
						read: true,
						write: true,
						states: { 0: "automatic", 1: "1-phase", 3: "3-phase" },
					},
					native: {},
				});
				const storedPhaseMode = (await this.getStateAsync(phaseModeId))?.val ?? PHASE_MODE_AUTO;
				const info = this.wallboxInfoList[iWB];
				info.AutoPhase = Boolean(wallBox.autoPhaseSwitch) && storedPhaseMode === PHASE_MODE_AUTO && autoPhaseSupported(info.HardwareMin3, info.Online);
				info.ManagedCharge3Phase = phasesInUse(info.EnabledPhases, info.PhaseSwitchMode, info.ActivePhases) === 3;
				this.syncPhaseMode(iWB);
			} // next wallbox
		} catch (e) {
			this.log.error((e as Error).message);
			void this.setState(`info.connection`, { val: false, ack: true });
			await this.stop?.({ exitCode: 11, reason: `invalid config` });
			return;
		}

		// init global statistics channel and states
		await this.projectUtils.checkAndSetChannel(`statisticsGlobal`, `statistical data sum of all chargers`, `go-eCharger.png`, true);
		await this.projectUtils.checkAndSetValueNumber(
			`statisticsGlobal.chargedEnergy`,
			totalChargeEnergy,
			`Totally charged sum of all go-e in lifetime`,
			"kWh",
			"value.energy.consumed",
			false,
			true,
		);
		await this.projectUtils.checkAndSetValueNumber(
			`statisticsGlobal.chargePower`,
			totalChargePower,
			`Current charging power sum of all chargers`,
			"W",
			"value.power",
			false,
			true,
		);

		// sentry.io ping
		if (this.supportsFeature && this.supportsFeature("PLUGINS")) {
			const sentryInstance = this.getPluginInstance("sentry");
			if (sentryInstance) {
				const Sentry = sentryInstance.getSentryObject();
				Sentry &&
					Sentry?.withScope((scope: any) => {
						scope.setLevel("info");
						scope.setTag("Charger", this.config.wallBoxList.map(wb => wb.ipAddress).join(", "));
						scope.setTag("Firmware", this.wallboxInfoList.map(wb => wb.Firmware).join(", "));
						scope.setTag("Hardware", this.wallboxInfoList.map(wb => wb.Hardware).join(", "));
						Sentry.captureMessage("Adapter go-e-Charger started", "info"); // Level "info"
					});
			}
		}

		if (!(await this.firstStart())) {
			return;
		}
		this.log.debug(`Start init done, launching state machine interval`);
		void this.setState(`info.connection`, { val: true, ack: true });

		this.scheduleStateMachine();
	}

	/**
	 * Is called if a subscribed state changes
	 *
	 * @param id - The id of the state that changed.
	 * @param state - The changed state object, null if it was deleted.
	 */
	private onStateChange(id: string, state: ioBroker.State | null | undefined): void {
		try {
			const handledByForeignCache = this.foreignStateCache.handleStateChange(id, state);
			// the grid power is a foreign state, so it is handled before the own (ack=false) settings;
			// the ID is only set while the grid meter mode or the supply limit uses it
			if (gridPowerStateId && id === gridPowerStateId) {
				this.updateGridMeterSample(state, "update");
				return;
			}
			if (handledByForeignCache) {
				return;
			}
			if (state) {
				// The state was changed - this.subscribeStates(`Settings.*`);  -  "go-e-charger.0.Settings.Setpoint_HomeBatSoC"
				// The state was changed - this.subscribeStates(`Wallbox*.`);  -  "go-e-charger.0.Wallbox_0.Settings.ChargeNOW"
				if (!state.ack) {
					this.log.debug(`state change detected and parsing for id: ${id} - state: ${state.val}`);

					if (id.includes(`.Settings.`)) {
						const statePath = id.split(".");
						let settingType = "";
						let chargerNo = -1;
						// Example:
						// go-e-charger.0.Settings.Setpoint_HomeBatSoC
						// go-e-charger.0.Wallbox_0.Settings.ChargeNOW

						switch (statePath[2]) {
							case "Settings":
								settingType = statePath[3];
								switch (settingType) {
									case "Setpoint_HomeBatSoC":
										if (typeof state.val === "number") {
											minHomeBatVal = state.val;
											this.log.debug(`settings state changed to Setpoint_HomeBatSoC: ${minHomeBatVal}`);
											void this.setState(id, state.val, true);
										} else {
											this.log.warn(`Wrong type for Setpoint_HomeBatSoC: ${state.val}`);
										}
										break;
									default:
										this.log.debug(`unknown value for setting type: ${settingType}`);
								}
								break;
							default:
								// Match Wallbox_0, Wallbox_1, ...
								// go-e-charger.0.Wallbox_2.Settings.ChargeNOW
								if (statePath[2].startsWith("Wallbox_") && statePath[3] === "Settings") {
									const wallboxIndex = parseWallboxIndex(statePath[2], this.wallboxInfoList.length);
									if (wallboxIndex === null) {
										this.log.warn(`state change ignored for unconfigured wallbox: ${id}`);
										return;
									}
									chargerNo = wallboxIndex;
									settingType = statePath[4];

									switch (settingType) {
										case "ChargeNOW":
											if (typeof state.val === "boolean") {
												this.wallboxInfoList[chargerNo].ChargeNOW = state.val;
												this.resetChargeNowSession(chargerNo);
												this.log.debug(`settings state changed to ChargeNOW: ${this.wallboxInfoList[chargerNo].ChargeNOW}`);
												void this.setState(id, state.val, true);
												if (state.val) {
													this.switchOffOtherMode(chargerNo, "ChargeManager", "ChargeNOW");
												}
											} else {
												this.log.warn(`Wrong type for ChargeNOW: ${state.val}`);
											}
											break;
										case "ChargeManager":
											if (typeof state.val === "boolean") {
												this.wallboxInfoList[chargerNo].ChargeManager = state.val;
												this.log.debug(`settings state changed to ChargeManager: ${this.wallboxInfoList[chargerNo].ChargeManager}`);
												void this.setState(id, state.val, true);
												if (state.val) {
													this.switchOffOtherMode(chargerNo, "ChargeNOW", "ChargeManager");
												}
											} else {
												this.log.warn(`Wrong type for ChargeManager: ${state.val}`);
											}
											break;
										case "ChargeCurrent":
											if (typeof state.val === "number") {
												this.wallboxInfoList[chargerNo].ChargeCurrent = state.val;
												this.log.debug(`settings state changed to ChargeCurrent: ${this.wallboxInfoList[chargerNo].ChargeCurrent}`);
												void this.setState(id, state.val, true);
											} else {
												this.log.warn(`Wrong type for ChargeCurrent: ${state.val}`);
											}
											break;
										case "Charge3Phase":
											if (typeof state.val === "boolean") {
												this.wallboxInfoList[chargerNo].Charge3Phase = state.val;
												this.log.debug(`settings state changed to Charge3Phase: ${this.wallboxInfoList[chargerNo].Charge3Phase}`);
												void this.setState(id, state.val, true);
												this.syncPhaseMode(chargerNo);
											} else {
												this.log.warn(`Wrong type for Charge3Phase: ${state.val}`);
											}
											break;
										case "PhaseMode": {
											const info = this.wallboxInfoList[chargerNo];
											const mode = resolvePhaseModeWrite(
												state.val,
												Boolean(this.config.wallBoxList[chargerNo].autoPhaseSwitch) && info.HardwareMin3,
												phasesInUse(info.EnabledPhases, info.PhaseSwitchMode, info.ActivePhases),
											);
											if (mode) {
												info.AutoPhase = mode.auto;
												info.PhaseSwitchDelay = 0;
												if (mode.auto) {
													info.ManagedCharge3Phase = mode.managedCharge3Phase;
												} else {
													info.Charge3Phase = mode.charge3Phase;
													void this.setState(`Wallbox_${chargerNo}.Settings.Charge3Phase`, mode.charge3Phase, true);
												}
												this.log.debug(`settings state changed to PhaseMode: ${state.val}`);
											} else {
												this.log.warn(
													`Wrong value for PhaseMode: ${state.val} (1 = one phase, 3 = three phases, 0 = automatic if enabled in the instance settings on a gen 3+ charger)`,
												);
											}
											// confirm the effective mode, which is the previous one after a rejected write
											this.syncPhaseMode(chargerNo);
											break;
										}
										default:
											this.log.debug(`unknown value for setting type: ${settingType}`);
									}
								} else {
									this.log.debug(`unknown settings value`);
								}
						}
					}
				}
			} else {
				this.log.warn(`state ${id} deleted`);
			}
		} catch (error) {
			this.log.error(`Unhandled exception processing onStateChange: ${error as Error}`);
		}
	}

	/**
	 * Is called when adapter shuts down - callback has to be called under any circumstances!
	 *
	 * @param callback - callback
	 */
	private onUnload(callback: () => void): void {
		try {
			this.isUnloading = true;
			if (this.stateMachineTimeout) {
				this.clearTimeout(this.stateMachineTimeout);
				this.stateMachineTimeout = undefined;
			}
			this.detachHttpDebugLog?.();
			this.detachHttpDebugLog = null;
			this.foreignStateCache.dispose();
			if (gridPowerStateId) {
				this.unsubscribeForeignStates(gridPowerStateId);
				gridPowerStateId = "";
			}
			this.rfidCardNames.clear();
			this.log.info(`Adapter go-eCharger cleaned up everything...`);
			for (const [iWB] of this.config.wallBoxList.entries()) {
				void this.setState(`Wallbox_${iWB}.info.connection`, { val: false, ack: true });
			}
			void this.setState(`info.connection`, false, true);
			callback();
		} catch (error) {
			this.log.warn((error as Error).message);
			callback();
		}
	}

	/**
	 * Handles the initial startup check for all configured go-e Chargers.
	 *
	 * Checks the detected firmware version of each wallbox and performs the following:
	 * - Logs a warning for each unreachable charger and sets its connection state to false.
	 * - Stops the adapter if none of the configured chargers is reachable.
	 * - Logs a warning and reports unknown firmware versions via Sentry (if available).
	 *
	 * @returns false if the adapter was stopped because no charger is reachable, true otherwise.
	 */
	private async firstStart(): Promise<boolean> {
		let reachableChargers = 0;
		for (let iWB = 0; iWB < this.config.wallBoxList.length; iWB++) {
			this.log.debug(`Initial ReadCharger done, detected charger ${this.wallboxLabel(iWB)} firmware ${this.wallboxInfoList[iWB].Firmware}`);
			if (this.wallboxInfoList[iWB].ApiMode === "v2" && this.wallboxInfoList[iWB].Online) {
				this.log.info(`Charger ${this.wallboxLabel(iWB)} (${this.wallboxInfoList[iWB].Hardware}) is read and controlled over HTTP API v2 only`);
			}
			switch (this.wallboxInfoList[iWB].Firmware) {
				case "0":
				case "EHostUnreach":
					this.log.warn(`No charger detected for charger ${this.wallboxLabel(iWB, true)}`);
					await this.setState(`Wallbox_${iWB}.info.connection`, { val: false, ack: true });
					break;
				case "033":
				case "040":
				case "040.0":
				case "041.0":
				case "054.7":
				case "054.11":
				case "055.5":
				case "055.7":
				case "055.8":
				case "56.1":
				case "56.2":
				case "56.8":
				case "56.9":
				case "56.11":
				case "57.0":
				case "57.1":
				case "59.4":
				case "60.0":
				case "60.1":
				case "60.2":
				case "60.4":
				case "60.5":
				case "60.6":
					this.log.debug(`Init done, launching state machine`);
					await this.setState(`Wallbox_${iWB}.info.connection`, { val: true, ack: true });
					reachableChargers++;
					break;
				default:
					this.log.warn(`Not explicitly supported firmware ${this.wallboxInfoList[iWB].Firmware} for charger ${this.wallboxLabel(iWB)} found!!!`);
					await this.setState(`Wallbox_${iWB}.info.connection`, { val: true, ack: true });
					reachableChargers++;
					// sentry.io send firmware version
					if (this.supportsFeature && this.supportsFeature("PLUGINS")) {
						const sentryInstance = this.getPluginInstance("sentry");
						if (sentryInstance) {
							const Sentry = sentryInstance.getSentryObject();
							Sentry &&
								Sentry?.withScope((scope: any) => {
									scope.setLevel("warning");
									scope.setTag("Firmware", this.wallboxInfoList[iWB].Firmware);
									scope.setTag("Hardware", this.wallboxInfoList[iWB].Hardware);
									scope.setTag("Api", this.wallboxInfoList[iWB].ApiMode);
									Sentry.captureMessage("Adapter go-e-Charger found unknown firmware", "warning"); // Level "warning"
								});
						}
					}
			}
		} // next charger

		if (reachableChargers === 0) {
			this.log.error(`No charger reachable on any configured IP address - stopping adapter.`);
			await this.stop?.({ exitCode: 11, reason: `no charger detected` });
			return false;
		}
		return true;
	}

	/*****************************************************************************************/
	private scheduleStateMachine(): void {
		if (this.isUnloading || this.stateMachineTimeout) {
			return;
		}
		this.stateMachineTimeout = this.setTimeout(() => {
			this.stateMachineTimeout = undefined;
			void this.StateMachine();
		}, Number(this.config.cycleTime));
	}

	async StateMachine(): Promise<void> {
		if (this.isUnloading) {
			return;
		}
		try {
			this.log.debug(`StateMachine cycle start`);
			totalChargeEnergy = 0; // reset total charge energy at the beginning of each cycle, will be accumulated from all chargers in the loop below
			totalChargePower = 0; // reset total charge power at the beginning of each cycle, will be accumulated from all chargers in the loop below
			// first pass: refresh live data for every charger, so the surplus allocation below
			// sees the whole fleet instead of only the chargers processed so far.
			// This also keeps pure monitoring / read-only setups up to date every cycle.
			for (let iWB = 0; iWB < this.config.wallBoxList.length; iWB++) {
				if (!this.wallboxInfoList[iWB].ChargeManager || this.wallboxInfoList[iWB].ChargeNOW) {
					this.wallboxInfoList[iWB].BatteryReady = false;
				}
				const wasOnline = this.wallboxInfoList[iWB].Online;
				// API V1 (plus API V2 on gen 3+), or API V2 only for a charger without API V1;
				// a charger that was unreachable (e.g. at adapter start) is probed on API V2 once it is back
				await this.readCharger(iWB, wasOnline);
				if (this.wallboxInfoList[iWB].Online === false) {
					// unreachable: no ChargeNOW end check on missing data - handled in the second pass
					continue;
				}
				// a charger unreachable at adapter start kept its automatic mode until its hardware is known
				if (this.wallboxInfoList[iWB].AutoPhase && !autoPhaseSupported(this.wallboxInfoList[iWB].HardwareMin3, this.wallboxInfoList[iWB].Online)) {
					this.wallboxInfoList[iWB].AutoPhase = false;
					this.syncPhaseMode(iWB);
				}
				if (this.wallboxInfoList[iWB].ChargeNOW) {
					// before the planning, so a ChargeNOW that ends here is handled like one switched off
					await this.endChargeNowWhenDone(iWB);
				}
			}

			// the PV surplus is a single shared resource - split it across all ChargeManager
			// chargers in one go before any of them is told what to do
			const chargePlans = this.planChargeManagerCycle();

			// second pass: apply the resulting decisions and collect the global statistics.
			// A configured installation current budget (maxAmpTotal > 0) caps the summed current of
			// all chargers as a hard fuse-protection limit on top of the ChargeNOW / ChargeManager
			// decisions. When it is disabled the loop behaves exactly as before.
			const budgetActive = maxAmpTotal > 0;
			const budgetAllocations = budgetActive ? this.planTotalCurrentBudget(chargePlans) : [];

			// with the budget active, apply current reductions before increases so the summed commanded
			// current never transiently exceeds the fuse while the go-e commands go out one after another
			// (the measured loop can free a large chunk from one charger and hand it to another in the same cycle)
			const applyOrder = [...this.config.wallBoxList.keys()];
			if (budgetActive) {
				const targetAmp = (iWB: number): number => {
					const info = this.wallboxInfoList[iWB];
					const hasVehicle = isVehiclePluggedIn(info.CarState);
					const alloc = budgetAllocations[iWB];
					return hasVehicle && alloc?.allow ? alloc.ampere : 0;
				};
				applyOrder.sort((a, b) => targetAmp(a) - this.wallboxInfoList[a].SetAmp - (targetAmp(b) - this.wallboxInfoList[b].SetAmp));
			}

			for (const iWB of applyOrder) {
				const info = this.wallboxInfoList[iWB];
				// a charger only draws current once a vehicle is connected (go-e car state 2, 3 or 4). With
				// the budget active, a charger without a vehicle is kept off and reserves nothing, so it
				// neither trips the fuse when a car is plugged in nor starves a charger that already charges.
				const hasVehicle = isVehiclePluggedIn(info.CarState);

				if (!info.ChargeManager || info.ChargeNOW) {
					this.resetIdleRelease(iWB);
					info.ChargeManagerRunning = false;
				}
				if (info.Online === false) {
					// unreachable charger: nothing can be sent, it takes no part in the surplus or the current
					// budget, and the ChargeManager seeds its state from the charger again once it is back
					info.ChargeManagerRunning = false;
					info.SetAmp = 0;
					info.DelayOff = 0;
					this.resetIdleRelease(iWB);
					await this.setChargeState(iWB, `Charger unreachable`);
				} else if (info.ChargeNOW && isVehicleDisconnected(info.CarState)) {
					// nothing is sent while ChargeNOW waits for a vehicle, so the charger is not woken;
					// the release goes out in the cycle the vehicle is plugged in
					await this.setChargeState(iWB, `ChargeNOW waiting for vehicle`);
				} else if (info.ChargeNOW) {
					if (budgetActive) {
						const alloc = budgetAllocations[iWB];
						if (hasVehicle && alloc.allow) {
							info.SetAmp = alloc.ampere; // remember the applied current for next cycle's measured loop
							await this.setChargeState(iWB, `ChargeNOW is charging`);
							await this.Charge_Config("1", alloc.ampere, `activate go-eCharger for forced charging`, iWB);
						} else {
							// no vehicle yet, or no budget left after the higher-priority chargers
							info.SetAmp = 0;
							const reason = hasVehicle ? `ChargeNOW off: installation current budget exhausted` : `ChargeNOW waiting for vehicle`;
							await this.setChargeState(iWB, reason);
							await this.Charge_Config("0", info.MinAmp, reason, iWB);
						}
					} else {
						await this.setChargeState(iWB, `ChargeNOW is charging`);
						// Charge-NOW is enabled - the per-wallbox current limits cap ChargeNOW as well
						const chargeNowCurrent = Math.min(Math.max(info.ChargeCurrent, info.MinAmp), info.MaxAmp);
						info.SetAmp = chargeNowCurrent;
						await this.Charge_Config("1", chargeNowCurrent, `activate go-eCharger for forced charging`, iWB); // keep active charging current!!
					}
					// read back first: the phase switch is only written once the charger reports the release
					if (info.ApiMode === "v2") {
						await this.Read_ChargerAPIV2Only(iWB);
					} else if (info.HardwareMin3) {
						await this.Read_ChargerAPIV2(iWB);
					}
					await this.Switch_3Phases(info.Charge3Phase, iWB);
				} else if (info.ChargeManager) {
					// Charge-Manager is enabled - apply the decision planned for this charger
					const plan = chargePlans[iWB];
					if (enforceOffState(info.ForceState, info.ReleasedByAdapter)) {
						await this.Charge_Config("0", info.MinAmp, `Charger decides by itself (force state neutral) - holding it off`, iWB);
					}
					if (isVehicleDisconnected(this.wallboxInfoList[iWB].CarState) && plan?.decision && plan.decision.optimalCurrent !== null) {
						// no vehicle: the controller keeps running, so a vehicle plugged in later starts exactly
						// as before, but nothing is sent except withdrawing a remaining release once
						this.wallboxInfoList[iWB].SetOptAmp = plan.decision.optimalCurrent;
						this.wallboxInfoList[iWB].SetAmp = plan.decision.nextState.currentAmp;
						this.wallboxInfoList[iWB].DelayOff = plan.decision.nextState.shutdownDelay;
						this.resetIdleRelease(iWB);
						await this.setChargeState(iWB, `ChargeManager waiting for vehicle`);
						// the own release is dropped also when the charger reports none, so the vehicle plugged in next is held off
						if (info.ChargingAllowed || info.ReleasedByAdapter) {
							await this.Charge_Config("0", this.wallboxInfoList[iWB].MinAmp, `No vehicle connected`, iWB);
						}
					} else if (plan?.decision) {
						const decision = plan.decision;
						// with automatic phase switching the ChargeManager picks the phase itself; otherwise
						// the user's manual Settings.Charge3Phase request applies
						const useAutoPhase = info.AutoPhase && info.HardwareMin3;
						const targetPhase = useAutoPhase ? info.ManagedCharge3Phase : info.Charge3Phase;
						const switchFirst = mayWritePhaseSwitch(info.ForceState, decision.action);
						if (switchFirst) {
							await this.Switch_3Phases(targetPhase, iWB);
						}
						let releaseSent = false;
						if (budgetActive && !hasVehicle) {
							// reserve nothing for a charger without a vehicle; keep it off until one connects
							await this.stopChargeManager(`No vehicle connected`, iWB);
						} else if (budgetActive && decision.optimalCurrent !== null && decision.action !== "disable") {
							// the fleet wants this charger running - cap it to the remaining budget
							const alloc = budgetAllocations[iWB];
							if (!alloc.allow) {
								await this.stopChargeManager(`Installation current budget exhausted`, iWB);
							} else {
								if (alloc.ampere < decision.nextState.currentAmp) {
									// hard fuse cap: throttle the ramped target down to the remaining budget
									decision.nextState.currentAmp = alloc.ampere;
									decision.action = "enable";
								}
								releaseSent = await this.Charge_Manager(iWB, decision);
							}
						} else {
							releaseSent = await this.Charge_Manager(iWB, decision);
						}
						if (!switchFirst && releaseSent) {
							// the switch waited for this release; 60.6 confirmed releases it then
							// ignored for hours, so the switch follows only once the charger reports it
							if (info.ApiMode === "v2") {
								await this.Read_ChargerAPIV2Only(iWB);
							} else {
								await this.Read_ChargerAPIV2(iWB);
							}
							if (mayWritePhaseSwitch(info.ForceState, decision.action)) {
								await this.Switch_3Phases(targetPhase, iWB);
							}
						}
					} else if (plan?.batteryReason === "stale") {
						await this.stopChargeManager(`Battery state of charge is stale`, iWB);
					} else if (plan?.batteryReason === "below-minimum") {
						// FUTURE: time of day forces emptying of home battery
						await this.stopChargeManager(`Charging home battery until ${minHomeBatVal}%`, iWB);
					} else {
						await this.stopChargeManager(`Invalid battery state of charge or setpoint`, iWB);
					}
				} else {
					// both modes off: if the adapter previously enabled charging, switch it off again
					await this.setChargeState(iWB, `ChargeNOW and ChargeManager are both switched off`);
					if (withdrawReleaseWithModesOff(info.ChargingAllowed, info.ReleasedByAdapter)) {
						this.wallboxInfoList[iWB].SetAmp = 0;
						await this.Charge_Config("0", this.wallboxInfoList[iWB].MinAmp, `Deactivate go-eCharger`, iWB);
					} else {
						// the adapter requests no release now - a release it wrote earlier is not ignored
						this.wallboxInfoList[iWB].RequestedAllow = null;
						this.wallboxInfoList[iWB].ReleaseRejects = 0;
					}
				}
				totalChargeEnergy += Number(info.ChargedEnergy) || 0; // accumulate total charged energy of all chargers
				totalChargePower += Number(info.ChargePower) || 0; // accumulate current charging power of all chargers
			} // next wallbox

			// global statistics
			await this.projectUtils.checkAndSetValueNumber(
				`statisticsGlobal.chargedEnergy`,
				totalChargeEnergy,
				`Totally charged sum of all go-e in lifetime`,
				"kWh",
				"value.energy.consumed",
			);
			await this.projectUtils.checkAndSetValueNumber(
				`statisticsGlobal.chargePower`,
				totalChargePower,
				`Current charging power sum of all chargers`,
				"W",
				"value.power",
			);
		} catch (error) {
			this.log.error(`Unhandled error in state machine cycle: ${(error as Error).message}`);
		} finally {
			this.scheduleStateMachine();
		}
	} // END StateMachine

	/**
	 * Resolves the ChargeManager surplus input mode and subscribes to the grid power state where it
	 * is used: as the surplus source in the grid meter mode, or for the supply limit in the PV/
	 * consumption mode. Without either nothing changes: the PV generation and household consumption
	 * states are read as before.
	 *
	 * @async
	 */
	private async setupGridMeterInput(): Promise<void> {
		const resolution = resolveGridInputMode(this.config.gridMode, this.config.stateGridPower);
		if (resolution.fallback === "invalid-mode") {
			this.log.warn(`Config gridMode is invalid (${JSON.stringify(this.config.gridMode)}); using PV generation and house consumption`);
		} else if (resolution.fallback === "missing-grid-state") {
			this.log.warn(`Grid meter mode selected, but no grid power object ID configured; using PV generation and house consumption`);
		}
		chargeManagerGridMode = resolution.mode;
		gridPowerStateId = "";
		supplyLimitOptions = null;
		if (chargeManagerGridMode !== "gridMeter") {
			this.log.debug(`ChargeManager surplus input: PV generation and house consumption`);
			if (!this.config.supplyLimitEnabled) {
				return;
			}
			if (typeof this.config.stateGridPower !== "string" || !this.config.stateGridPower.trim()) {
				this.log.warn(`Supply limit enabled, but no grid power object ID configured; the supply limit stays off`);
				return;
			}
			const { importThreshold, importMinutes, relaxRate } = SUPPLY_LIMIT_RANGES;
			supplyLimitOptions = {
				importThreshold: this.validateBoundedIntConfig(
					this.config.supplyLimitImportThreshold,
					DEFAULT_SUPPLY_LIMIT_IMPORT_THRESHOLD,
					importThreshold[0],
					importThreshold[1],
					"supplyLimitImportThreshold",
				),
				importMinutes: this.validateBoundedIntConfig(
					this.config.supplyLimitImportMinutes,
					DEFAULT_SUPPLY_LIMIT_IMPORT_MINUTES,
					importMinutes[0],
					importMinutes[1],
					"supplyLimitImportMinutes",
				),
				relaxRate: this.validateBoundedIntConfig(
					this.config.supplyLimitRelaxRate,
					DEFAULT_SUPPLY_LIMIT_RELAX_RATE,
					relaxRate[0],
					relaxRate[1],
					"supplyLimitRelaxRate",
				),
			};
		}

		gridPowerStateId = this.config.stateGridPower.trim();
		gridMeterOptions = { negate: !!this.config.gridPowerNegate, ackOnly: !!this.config.gridPowerAckOnly };
		gridPowerMaxAgeSeconds = this.validateBoundedIntConfig(this.config.gridPowerMaxAgeSeconds, 0, 0, 86400, "gridPowerMaxAgeSeconds");
		const gridPowerOptions = `import positive, export negative${gridMeterOptions.negate ? ", negated" : ""}${gridMeterOptions.ackOnly ? ", ack-only" : ""}, max age ${gridPowerMaxAgeSeconds ? `${gridPowerMaxAgeSeconds} s` : "unchecked"}`;
		if (supplyLimitOptions) {
			this.log.info(
				`ChargeManager supply limit: grid power ${gridPowerStateId} (${gridPowerOptions}), import above ${supplyLimitOptions.importThreshold} W for ${supplyLimitOptions.importMinutes} min, relaxing by ${supplyLimitOptions.relaxRate} W/min`,
			);
		} else {
			this.log.info(`ChargeManager surplus input: grid meter ${gridPowerStateId} (${gridPowerOptions})`);
			if (this.config.stateHomeSolarPower || this.config.stateHomePowerConsumption) {
				this.log.info(`Grid meter mode: the configured PV generation and house consumption objects are ignored`);
			}
			if (!this.config.subtractSelfConsumption) {
				this.log.debug(`Grid meter mode: the wallbox power is always added back, the option "charger consumption included" is ignored`);
			}
			if (this.config.supplyLimitEnabled) {
				this.log.info(`Grid meter mode: the supply limit is not used, a grid import already lowers the surplus`);
			}
		}

		try {
			if (!(await this.getForeignObjectAsync(gridPowerStateId))) {
				this.log.warn(
					supplyLimitOptions
						? `Grid power object ${gridPowerStateId} does not exist - the supply limit stays inactive until it delivers values`
						: `Grid power object ${gridPowerStateId} does not exist - ChargeManager will not charge until it delivers values`,
				);
			}
			this.subscribeForeignStates(gridPowerStateId);
			this.updateGridMeterSample(await this.getForeignStateAsync(gridPowerStateId), "initial");
		} catch (error) {
			this.log.error(`Error setting up grid power object ${gridPowerStateId}: ${String(error)}`);
		}
	}

	/**
	 * Subscribes to and seeds the configured foreign states read during ChargeManager planning
	 * (PV generation, household consumption, home battery SoC) so the polling loop reads them from
	 * memory instead of querying js-controller every cycle.
	 */
	private async setupForeignStateCache(): Promise<void> {
		const foreignIds: (string | undefined)[] = [];
		if (chargeManagerGridMode !== "gridMeter") {
			foreignIds.push(this.config.stateHomeSolarPower, this.config.stateHomePowerConsumption);
		}
		if (chargeManagerBatteryMode !== "disabled") {
			foreignIds.push(this.config.stateHomeBatSoc);
		}
		const alreadySubscribed = gridPowerStateId ? new Set([gridPowerStateId]) : undefined;
		await this.foreignStateCache.init(foreignIds, alreadySubscribed);
	}

	/**
	 * Applies Negate and Ack-only to an update of the grid meter state and keeps it when it is usable.
	 * An update skipped by Ack-only leaves the last accepted reading in place (it then ages out via the
	 * maximum age); a missing or non-numeric value discards it, so surplus charging stops.
	 *
	 * @param state - State update, `null`/`undefined` when the state is missing or was deleted
	 * @param source - Whether this is the initial read at adapter start or a subscribed update
	 */
	private updateGridMeterSample(state: ioBroker.State | null | undefined, source: "initial" | "update"): void {
		const update = acceptGridMeterState(state, gridMeterOptions);
		if (update.sample) {
			this.gridMeterSample = update.sample;
			return;
		}
		if (update.reason !== "not-acknowledged") {
			// a deleted state or a non-numeric value means the current grid power is unknown; only an
			// unacknowledged update (Ack-only) keeps the last confirmed reading
			this.gridMeterSample = null;
		}
		this.log.debug(`Grid power ${source} from ${gridPowerStateId} not used (${update.reason}): ${JSON.stringify(state?.val)} (ack=${state?.ack})`);
	}

	/**
	 * Returns the grid power for this ChargeManager cycle, or `null` when there is no usable reading
	 * (none yet, rejected values only, or older than the configured maximum age). A change of the
	 * availability is logged once. The grid meter mode stops surplus charging without a reading; the
	 * supply limit counts it as no grid import.
	 *
	 * @returns Grid power in W (import positive, export negative), or `null`
	 */
	private readGridMeter(): number | null {
		const reading = evaluateGridMeterReading(this.gridMeterSample, Date.now(), gridPowerMaxAgeSeconds);
		if (reading.reason !== this.gridMeterReason) {
			if (reading.reason === "available") {
				if (this.gridMeterReason !== null) {
					this.log.info(`Grid power from ${gridPowerStateId} is available again`);
				}
			} else {
				const consequence = supplyLimitOptions ? "the supply limit counts it as no grid import" : "ChargeManager stops surplus charging";
				this.log.warn(
					reading.reason === "stale"
						? `Grid power from ${gridPowerStateId} is older than ${gridPowerMaxAgeSeconds} s - ${consequence} until it is updated`
						: `No usable grid power from ${gridPowerStateId}${gridMeterOptions.ackOnly ? " (ack-only)" : ""} - ${consequence} until it delivers a numeric value`,
				);
			}
			this.gridMeterReason = reading.reason;
		}
		this.log.debug(`Got grid power: ${reading.gridPower ?? "n/a"} W (import positive, export negative)`);
		return reading.gridPower;
	}

	/**
	 * Validates a non-negative numeric config value and falls back to a default when it is
	 * missing or invalid (undefined, non-numeric, non-finite, or negative).
	 *
	 * @param value - Raw config value (may be undefined on upgraded instances)
	 * @param fallback - Default used when the value is missing or invalid
	 * @param name - Config key name for the warning log
	 * @returns The validated value, or the fallback
	 */
	/**
	 * Re-resolves and stores the effective current limits for a wallbox, folding the hardware
	 * caps read from the charger on top of the installation limit and the user configuration.
	 * Safe to call on every cycle so a changed cable limit (cbl) takes effect immediately.
	 *
	 * @param iWB - Index of the charger in the configuration list
	 */
	private applyWallboxCurrentLimits(iWB: number): void {
		const wallBox = this.config.wallBoxList[iWB];
		const limits = resolveWallboxCurrentLimits({
			installationMaxCurrent: maxChargeCurrent,
			configuredMaxCurrent: wallBox?.maxAmp ?? 0,
			configuredMinCurrent: wallBox?.minAmp ?? 0,
			hardwareMaxCurrent: this.wallboxInfoList[iWB].HardwareMaxAmp || null,
			hardwareMinCurrent: this.wallboxInfoList[iWB].HardwareMinAmp || null,
		});
		this.wallboxInfoList[iWB].MinAmp = limits.minCurrent;
		this.wallboxInfoList[iWB].MaxAmp = limits.maxCurrent;
	}

	/**
	 * Combines the charger's absolute maximum current with the cable current limit into the
	 * effective hardware maximum. Non-positive values are ignored; the result is 0 when neither
	 * value is usable.
	 *
	 * @param absoluteMax - Absolute maximum current the charger accepts (go-e key `ama`)
	 * @param cableLimit - Cable current limit (go-e key `cbl`, 0 = no cable coding)
	 * @returns The tightest usable hardware maximum, or 0 when unknown
	 */
	private combineHardwareMax(absoluteMax: number, cableLimit: number): number {
		const caps = [absoluteMax, cableLimit].filter(value => Number.isFinite(value) && value > 0);
		return caps.length ? Math.min(...caps) : 0;
	}

	/**
	 * Stores the hardware current caps read from a charger, exposes them as info states and
	 * re-applies the effective per-wallbox current limits. A cap of 0 or a non-positive value
	 * is treated as "unknown" and leaves the corresponding stored value untouched.
	 *
	 * @param iWB - Index of the charger in the configuration list
	 * @param hardwareMaxAmp - Maximum current the charger/cable accepts, or 0 when unknown
	 * @param hardwareMinAmp - Minimum current the charger accepts, or 0 when unknown
	 * @param basePath - State base path of the charger (e.g. `Wallbox_0`)
	 */
	private setWallboxHardwareLimits(iWB: number, hardwareMaxAmp: number, hardwareMinAmp: number, basePath: string): void {
		if (Number.isFinite(hardwareMaxAmp) && hardwareMaxAmp > 0) {
			this.wallboxInfoList[iWB].HardwareMaxAmp = Math.floor(hardwareMaxAmp);
			void this.projectUtils.checkAndSetValueNumber(
				`${basePath}.info.hardwareMaxChargeCurrent`,
				this.wallboxInfoList[iWB].HardwareMaxAmp,
				`Maximum charging current the charger hardware/cable accepts`,
				"A",
				"value.current",
			);
		}
		if (Number.isFinite(hardwareMinAmp) && hardwareMinAmp > 0) {
			this.wallboxInfoList[iWB].HardwareMinAmp = Math.floor(hardwareMinAmp);
			void this.projectUtils.checkAndSetValueNumber(
				`${basePath}.info.hardwareMinChargeCurrent`,
				this.wallboxInfoList[iWB].HardwareMinAmp,
				`Minimum charging current the charger hardware accepts`,
				"A",
				"value.current",
			);
		}
		this.applyWallboxCurrentLimits(iWB);
	}

	/**
	 * Validates the configured home-battery mode.
	 *
	 * @param value - Raw value from the adapter configuration
	 * @returns The configured mode, or `priority` for a missing or invalid value
	 */
	private validateBatteryModeConfig(value: unknown): BatteryMode {
		if (value === undefined || value === null) {
			return "priority";
		}
		if (value !== "disabled" && value !== "minimumSoc" && value !== "priority") {
			this.log.warn(`Config batteryMode is invalid (${JSON.stringify(value)}); using priority`);
			return "priority";
		}
		return value;
	}

	private validateNonNegativeConfig(value: unknown, fallback: number, name: string): number {
		if (value === undefined || value === null) {
			return fallback;
		}
		if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
			this.log.warn(`Config ${name} is invalid (${JSON.stringify(value)}); using ${fallback}`);
			return fallback;
		}
		return value;
	}

	/**
	 * Validates an integer config value within [minimum, maximum] and falls back to a default
	 * when it is missing or invalid (undefined, non-integer, or out of range).
	 *
	 * @param value - Raw config value (may be undefined on upgraded instances)
	 * @param fallback - Default used when the value is missing or invalid
	 * @param minimum - Lowest accepted value
	 * @param maximum - Highest accepted value
	 * @param name - Config key name for the warning log
	 * @returns The validated value, or the fallback
	 */
	private validateBoundedIntConfig(value: unknown, fallback: number, minimum: number, maximum: number, name: string): number {
		if (value === undefined || value === null) {
			return fallback;
		}
		if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) {
			this.log.warn(`Config ${name} is invalid (${JSON.stringify(value)}); using ${fallback}`);
			return fallback;
		}
		return value;
	}

	/**
	 * Writes the effective phase mode of a charger to `Settings.PhaseMode` (ack).
	 *
	 * @param iWB - Index of the charger in the configuration list.
	 */
	private syncPhaseMode(iWB: number): void {
		const info = this.wallboxInfoList[iWB];
		void this.setState(`Wallbox_${iWB}.Settings.PhaseMode`, phaseModeOf(info.AutoPhase, info.Charge3Phase), true);
	}

	/**
	 * Clears the idle-release delay and latch, so the next charge starts with the full delay again.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 */
	private resetIdleRelease(iWB: number): void {
		this.wallboxInfoList[iWB].IdleReleaseDelay = 0;
		this.wallboxInfoList[iWB].IdleReleaseLatched = false;
	}

	/**
	 * Starts the ChargeNOW session tracking from scratch.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 */
	private resetChargeNowSession(iWB: number): void {
		this.wallboxInfoList[iWB].ChargeNowSawVehicle = false;
		this.wallboxInfoList[iWB].ChargeNowSawCharging = false;
		this.wallboxInfoList[iWB].ChargeNowIdleDelay = 0;
	}

	/**
	 * Switches off the mode the user did not just enable. ChargeNOW and ChargeManager are mutually
	 * exclusive: ChargeNOW always won silently, which left both switches on without a hint which of
	 * them drove the charger, and switching ChargeNOW off handed the charger back to a ChargeManager
	 * the user may have long forgotten about.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 * @param mode - The mode to switch off
	 * @param enabledMode - The mode the user just enabled, for the log message
	 */
	private switchOffOtherMode(iWB: number, mode: "ChargeNOW" | "ChargeManager", enabledMode: string): void {
		if (!this.wallboxInfoList[iWB][mode]) {
			return;
		}
		this.wallboxInfoList[iWB][mode] = false;
		this.resetChargeNowSession(iWB);
		void this.setState(`Wallbox_${iWB}.Settings.${mode}`, false, true);
		this.log.info(`Charger ${this.wallboxLabel(iWB)}: ${mode} switched off because ${enabledMode} was enabled`);
	}

	/**
	 * Switches ChargeNOW off once it has done its job - the vehicle was unplugged or, with
	 * `stopWhenCarIdle`, stopped drawing power (see {@link decideChargeNowEnd}). The release it held
	 * is then withdrawn by the branch for both modes off, in the same cycle.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 */
	private async endChargeNowWhenDone(iWB: number): Promise<void> {
		const info = this.wallboxInfoList[iWB];
		const decision = decideChargeNowEnd({
			carState: info.CarState,
			stopWhenCarIdle: !!this.config.wallBoxList[iWB].stopWhenCarIdle,
			releaseActive: info.Reported.alw === 1,
			chargePower: info.ChargePower,
			delayCycles: Math.ceil(IDLE_RELEASE_DELAY_MS / this.config.cycleTime),
			state: { sawVehicle: info.ChargeNowSawVehicle, sawCharging: info.ChargeNowSawCharging, idleDelay: info.ChargeNowIdleDelay },
		});
		info.ChargeNowSawVehicle = decision.nextState.sawVehicle;
		info.ChargeNowSawCharging = decision.nextState.sawCharging;
		info.ChargeNowIdleDelay = decision.nextState.idleDelay;
		if (decision.end === null) {
			return;
		}
		info.ChargeNOW = false;
		await this.setState(`Wallbox_${iWB}.Settings.ChargeNOW`, false, true);
		this.log.info(
			`Charger ${this.wallboxLabel(iWB)}: ChargeNOW switched off - ${decision.end === "unplugged" ? `vehicle unplugged` : `vehicle stopped drawing power, battery full or charge ended`}`,
		);
	}

	private async stopChargeManager(reason: string, iWB: number): Promise<void> {
		this.wallboxInfoList[iWB].SetAmp = 0;
		this.wallboxInfoList[iWB].DelayOff = 0;
		this.resetIdleRelease(iWB);
		await this.setChargeState(iWB, reason);
		if (this.wallboxInfoList[iWB].ChargingAllowed) {
			await this.Charge_Config("0", this.wallboxInfoList[iWB].MinAmp, reason, iWB);
		}
	}

	/**
	 * Publishes why the charger is charging or not this cycle, and logs every change of that reason
	 * once.
	 *
	 * Most of these reasons used to reach the log only when they happened to coincide with a write
	 * to the charger, so a charger that never started - because the home battery is below its
	 * setpoint, say - left no trace and could only be diagnosed by reading states by hand.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 * @param reason - Human-readable reason for the current charging decision
	 */
	private async setChargeState(iWB: number, reason: string): Promise<void> {
		if (this.wallboxInfoList[iWB].ChargeState === reason) {
			return;
		}
		await this.projectUtils.checkAndSetValue(`Wallbox_${iWB}.info.chargeState`, reason, `Why the charger is charging or not`, "text");
		// only remembered once written, so a failed write is retried next cycle
		this.wallboxInfoList[iWB].ChargeState = reason;
		this.log.info(`Charger ${this.wallboxLabel(iWB)}: ${reason}`);
	}

	/**
	 * Identifies a wallbox in log messages by its configured name, see {@link wallboxLabel}.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 * @param withIp - Append the configured IP address in parentheses
	 * @returns e.g. `"WEST - Tesla"` / `"WEST - Tesla" (192.168.11.181)`, or the index without a name
	 */
	private wallboxLabel(iWB: number, withIp = false): string {
		const wallBox = this.config.wallBoxList[iWB];
		return wallboxLabel(iWB, wallBox?.chargerName, withIp ? wallBox?.ipAddress : undefined);
	}

	/**
	 * Lowest current the ChargeManager may assign to a wallbox: the configured ChargeManager
	 * minimum, raised to the wallbox's own minimum and capped at its maximum.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 * @returns The minimum charging current in A
	 */
	private chargeManagerMinimum(iWB: number): number {
		return Math.min(Math.max(chargeManagerMinCurrent, this.wallboxInfoList[iWB].MinAmp), this.wallboxInfoList[iWB].MaxAmp);
	}

	/**
	 * Reads the status of a go-e Charger using API V1.
	 *
	 * Performs an HTTP GET request to the `/status` endpoint of the wallbox,
	 * parses the JSON response and passes it to `ParseStatusAPIV1`.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 */
	async Read_ChargerAPIV1(iWB: number): Promise<void> {
		await this.axiosInstance
			.get(`http://${this.config.wallBoxList[iWB].ipAddress}/status`, { transformResponse: r => r })
			.then(async response => {
				//.status == 200
				const result = JSON.parse(response.data);
				this.log.debug(`Read charger ${this.wallboxLabel(iWB)} API V1`);
				await this.ParseStatusAPIV1(result, iWB);
				this.wallboxInfoList[iWB].ApiDetected = true;
				await this.setWallboxReachable(iWB);
			})
			.catch(async error => {
				await this.handleStatusReadFailure(iWB, error, "v1");
			});
	}

	/**
	 * Handles a failed status read (API V1, or API V2 for a charger without API V1).
	 *
	 * Without a fresh read every command is sent again and no check runs on an old power reading. A
	 * response the adapter cannot parse leaves the connection state alone; a connection problem or an
	 * HTTP error status marks the charger unreachable.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 * @param error - The error of the failed request or of parsing its response
	 * @param api - The API that was read
	 */
	private async handleStatusReadFailure(iWB: number, error: unknown, api: ChargerApiMode): Promise<void> {
		const info = this.wallboxInfoList[iWB];
		info.Reported = {};
		info.ChargePower = Number.NaN;
		info.RequestedAllow = null;
		info.ReleaseRejects = 0;
		if (api === "v2") {
			// the force state comes from the same read - the adapter must not act on an old one
			info.ForceState = Number.NaN;
			info.ModelStatus = Number.NaN;
			info.Transaction = undefined;
		}
		const apiName = api === "v1" ? "API V1" : "API V2";
		if (!isConnectionError(error)) {
			// the charger answered - its IP address is fine, the response is not what the adapter expects
			this.log.error(`Unexpected ${apiName} response from charger ${this.wallboxLabel(iWB, true)}: ${String(error)} - check firmware/API version`);
			return;
		}
		const message = (error as { message?: unknown }).message;
		if (typeof message === "string" && message.includes("EHOSTUNREACH")) {
			info.Firmware = `EHostUnreach`;
		}
		await this.setWallboxUnreachable(iWB, error, api);
	}

	/**
	 * Marks a wallbox as reachable after a successful API V1 read. `info.connection` is only written
	 * when the reachability changes, and a recovery from an outage is logged once.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 */
	private async setWallboxReachable(iWB: number): Promise<void> {
		const info = this.wallboxInfoList[iWB];
		if (connectionTransition(info.Online, true) === null) {
			return;
		}
		const wasOffline = info.Online === false;
		info.Online = true;
		await this.setState(`Wallbox_${iWB}.info.connection`, { val: true, ack: true });
		if (wasOffline) {
			this.log.info(`Charger ${this.wallboxLabel(iWB, true)} is reachable again`);
		}
	}

	/**
	 * Marks a wallbox as unreachable after an API V1 connection error.
	 *
	 * On the change to unreachable the error is logged once, `info.connection` is set to false (so
	 * the device shows offline in the object tree) and all live readings ({@link LIVE_WALLBOX_STATES})
	 * are reset to `null` instead of showing stale values. While the outage lasts, further errors are
	 * only logged at debug level, so a charger without power does not flood the log every cycle.
	 *
	 * A charger that answered with an HTTP error status (e.g. 404 for a disabled API, 401/403 for a
	 * password-protected one) is reachable, so instead of the IP address the log names the API setting.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 * @param error - The connection error of the failed request
	 * @param api - The API that was read
	 */
	private async setWallboxUnreachable(iWB: number, error: unknown, api: ChargerApiMode = "v1"): Promise<void> {
		const info = this.wallboxInfoList[iWB];
		if (connectionTransition(info.Online, false) === null) {
			this.log.debug(`Charger ${this.wallboxLabel(iWB, true)} still unreachable: ${String(error)}`);
			return;
		}
		info.Online = false;
		const httpHint = describeApiHttpError(httpStatusOf(error), api);
		if (httpHint !== null) {
			this.log.error(
				`Charger ${this.wallboxLabel(iWB, true)} delivers no data: ${httpHint}. Further errors are logged at debug level until it answers again.`,
			);
		} else {
			this.log.error(`Charger ${this.wallboxLabel(iWB)} unreachable when calling go-eCharger API: ${String(error)}`);
			this.log.error(
				api === "v1"
					? `Please verify IP address of charger ${this.wallboxLabel(iWB, true)} !!! Further errors are logged at debug level until it is reachable again.`
					: `Please verify IP address of charger ${this.wallboxLabel(iWB, true)} and that "HTTP API v2" is enabled in the go-e app !!! Further errors are logged at debug level until it is reachable again.`,
			);
		}
		// internal live data: no vehicle known, nothing drawn - so neither the surplus nor the current budget counts it
		info.CarState = 0;
		info.MeasuredMaxChargeAmp = 0;
		info.MeasuredMaxPhaseCurrent = 0;
		info.ForceState = Number.NaN;
		await this.setState(`Wallbox_${iWB}.info.connection`, { val: false, ack: true });
		for (const state of LIVE_WALLBOX_STATES) {
			const id = `Wallbox_${iWB}.${state}`;
			if (await this.getObjectAsync(id)) {
				await this.setState(id, { val: null, ack: true });
				// the next reading is written even if it equals the last one before the outage
				this.datapointWriter.forget(id);
				this.projectUtils.forgetValue(id);
			}
		}
	}

	/**
	 * Parses the status response from a go-e Charger API V1 and updates all relevant states.
	 *
	 * Processes the received JSON data (car state, currents, power, energy, firmware, etc.)
	 * and writes the values into the corresponding objects in the adapter.
	 *
	 * @param status - Status object returned by the go-e Charger API V1
	 * @param status.rbc - reboot counter
	 * @param status.rbt - reboot timer
	 * @param status.car - Car state
	 * @param status.amp - Current amperage persistent
	 * @param status.amx - Current amperage volatile
	 * @param status.alw - Allow charging
	 * @param status.pha - Phases config
	 * @param status.eto - Energy charged total
	 * @param status.dws - Energy of the session in deca-watt-seconds (10 Ws, optional)
	 * @param status.nrg - Energy states array
	 * @param status.fwv - Firmware version
	 * @param status.uby - Unlocked by RFID number
	 * @param status.ast - Access control state
	 * @param status.ama - Absolute maximum charging current the charger accepts
	 * @param status.cbl - Cable current limit (0 = no cable coding)
	 * @param status.tma - Temperature sensors in °C (optional, not every charger reports it)
	 * @param status.tmp - Temperature of the controller in °C (optional)
	 * @param status.err - Error code of API V1 (optional)
	 * @param status.wst - WiFi connection status (optional)
	 * @param status.sse - Serial number (optional)
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 */

	async ParseStatusAPIV1(
		status: {
			rbc: string | number;
			rbt: number;
			car: string;
			amp: string | number;
			amx: string | number;
			alw: string;
			pha: number;
			eto: number;
			dws?: unknown;
			nrg: number[];
			fwv: string;
			uby?: string | number;
			ast?: string | number;
			ama?: string | number;
			cbl?: string | number;
			tma?: unknown;
			tmp?: string | number;
			err?: string | number;
			wst?: string | number;
			sse?: string;

			rca?: string;
			rcr?: string;
			rcd?: string;
			rc4?: string;
			rc5?: string;
			rc6?: string;
			rc7?: string;
			rc8?: string;
			rc9?: string;
			rc1?: string;

			rna?: string;
			rnm?: string;
			rne?: string;
			rn4?: string;
			rn5?: string;
			rn6?: string;
			rn7?: string;
			rn8?: string;
			rn9?: string;
			rn1?: string;

			eca?: number;
			ecr?: number;
			ecd?: number;
			ec4?: number;
			ec5?: number;
			ec6?: number;
			ec7?: number;
			ec8?: number;
			ec9?: number;
			ec1?: number;
		},
		iWB: number,
	): Promise<void> {
		const basePath = `Wallbox_${iWB}`;

		void this.projectUtils.checkAndSetValueNumber(
			`${basePath}.statistics.rebootCounter`,
			Number(status.rbc),
			`Counter for system reboot events`,
			"",
			"value",
		);
		void this.projectUtils.checkAndSetValueNumber(
			`${basePath}.statistics.rebootTimer`,
			Math.floor(status.rbt / 1000 / 3600),
			`Time since last reboot`,
			"h",
			"value",
		);
		void this.projectUtils.checkAndSetValueNumber(`${basePath}.info.carState`, Number(status.car), `State of connected car`, "", "value");
		// the surplus allocation only reserves power for chargers that actually have a vehicle connected
		this.wallboxInfoList[iWB].CarState = Number(status.car) || 0;
		switch (status.car) {
			case "1":
				await this.projectUtils.checkAndSetValue(`${basePath}.info.carStateString`, `Wallbox ready, no car`, `State of connected car`, "text");
				break;
			case "2":
				await this.projectUtils.checkAndSetValue(`${basePath}.info.carStateString`, `Charging...`, `State of connected car`, "text");
				break;
			case "3":
				await this.projectUtils.checkAndSetValue(`${basePath}.info.carStateString`, `Wait for car`, `State of connected car`, "text");
				break;
			case "4":
				await this.projectUtils.checkAndSetValue(
					`${basePath}.info.carStateString`,
					`Charge finished, car still connected`,
					`State of connected car`,
					"text",
				);
				break;
			case "0":
				// API V2: 0 = unknown, null = no connection to the charge controller (both passed on as "0")
				await this.projectUtils.checkAndSetValue(`${basePath}.info.carStateString`, `Unknown`, `State of connected car`, "text");
				break;
			case "6":
				// API V2 (firmware 60.4+): the charge controller is initializing
				await this.projectUtils.checkAndSetValue(`${basePath}.info.carStateString`, `Initializing`, `State of connected car`, "text");
				break;
			default:
				await this.projectUtils.checkAndSetValue(`${basePath}.info.carStateString`, `Error`, `State of connected car`, `text`);
		}

		void this.projectUtils.checkAndSetValueNumber(`${basePath}.Power.ChargeCurrent`, Number(status.amp), `Charge current output`, "A", "value.current");
		void this.projectUtils.checkAndSetValueNumber(
			`${basePath}.Power.ChargeCurrentVolatile`,
			Number(status.amx),
			`Charge current output volatile`,
			"A",
			"value.current",
		);
		this.wallboxInfoList[iWB].Reported = { alw: Number(status.alw), amp: Number(status.amp), amx: Number(status.amx) };
		const rejectsBefore = this.wallboxInfoList[iWB].ReleaseRejects;
		this.wallboxInfoList[iWB].ReleaseRejects = updateReleaseRejects(Number(status.alw), this.wallboxInfoList[iWB].RequestedAllow, rejectsBefore);
		if (rejectsBefore < RELEASE_RETRY_LIMIT && this.wallboxInfoList[iWB].ReleaseRejects >= RELEASE_RETRY_LIMIT) {
			this.log.info(
				`Charger ${this.wallboxLabel(iWB)}: the charge release was ignored ${this.wallboxInfoList[iWB].ReleaseRejects} times in a row - still retrying, but only every ${RELEASE_RETRY_INTERVAL} cycles from now on${
					waitsForAuthorization(this.wallboxInfoList[iWB].ModelStatus)
						? " - the charger waits for RFID/app authorization and ignores the force state until it is authorized"
						: ""
				}`,
			);
		}
		switch (status.alw) {
			case "0":
				this.wallboxInfoList[iWB].ChargingAllowed = false;
				await this.projectUtils.checkAndSetValueBoolean(`${basePath}.Power.ChargingAllowed`, false, `Charging allowed`, "indicator");
				break;
			case "1":
				this.wallboxInfoList[iWB].ChargingAllowed = true;
				await this.projectUtils.checkAndSetValueBoolean(`${basePath}.Power.ChargingAllowed`, true, `Charging allowed`, "indicator");
				break;
		}
		this.wallboxInfoList[iWB].GridPhases = ((32 & status.pha) >> 5) + ((16 & status.pha) >> 4) + ((8 & status.pha) >> 3);
		this.wallboxInfoList[iWB].ActivePhases = activePhasesFromFlags(status.pha);
		void this.projectUtils.checkAndSetValueNumber(
			`${basePath}.Power.GridPhases`,
			this.wallboxInfoList[iWB].GridPhases,
			`No of available grid phases`,
			"phase",
			"value",
		);
		// hardware current caps: absolute max (ama) tightened by the cable coding (cbl, 0 = no cable). API V1 has no min charging current.
		this.setWallboxHardwareLimits(iWB, this.combineHardwareMax(Number(status.ama), Number(status.cbl)), 0, basePath);
		this.wallboxInfoList[iWB].ChargedEnergy = status.eto / 10;
		void this.projectUtils.checkAndSetValueNumber(
			`${basePath}.statistics.chargedEnergy`,
			this.wallboxInfoList[iWB].ChargedEnergy,
			`Totally charged in wallbox lifetime`,
			"kWh",
			"value.energy.consumed",
		);
		// API V2 reads publish the session energy in ParseStatusAPIV2 from the original status
		await this.publishSessionEnergy(iWB, status, "v1");
		this.wallboxInfoList[iWB].ChargePower = chargePowerFromStatusV1(status.nrg);
		void this.projectUtils.checkAndSetValueNumber(
			`${basePath}.Power.Charge`,
			this.wallboxInfoList[iWB].ChargePower,
			`actual charging-power`,
			"W",
			"value.power",
		);
		const measuredMaxPhaseCurrent = Math.max(...status.nrg.slice(4, 7)) / 10;
		void this.projectUtils.checkAndSetValueNumber(
			`${basePath}.Power.MeasuredMaxPhaseCurrent`,
			measuredMaxPhaseCurrent,
			`Measured max. current of grid phases`,
			"A",
			"value.current",
		);
		phaseVoltagesFromNrg(status.nrg, status.pha).forEach((voltage, index) => {
			if (voltage !== null) {
				void this.projectUtils.checkAndSetValueNumber(
					`${basePath}.Power.VoltageL${index + 1}`,
					voltage,
					`Measured voltage of grid phase L${index + 1}`,
					"V",
					"value.voltage",
				);
			}
		});
		// actually drawn current, used by the installation budget to reclaim unused capacity (measured loop)
		this.wallboxInfoList[iWB].MeasuredMaxChargeAmp = Math.round(measuredMaxPhaseCurrent);
		this.wallboxInfoList[iWB].MeasuredMaxPhaseCurrent = measuredMaxPhaseCurrent;
		this.wallboxInfoList[iWB].Firmware = status.fwv;
		void this.projectUtils.checkAndSetValue(`${basePath}.info.firmwareVersion`, status.fwv, `Firmware version of charger`, `info.firmware`);
		// access control (API V1 ast): 0 = open, 1 = RFID/App required, 2 = electricity price/automatic.
		// Chargers without API V1 only get 0/1 from acs - acs 2 (EVCMS) is not mapped (see normalizeStatusV2)
		if (status.ast !== undefined && status.ast !== null) {
			void this.projectUtils.checkAndSetValueNumber(`${basePath}.info.accessControlState`, Number(status.ast), `Access control state`, "", "value");
		}

		// the per-card RFID data comes from API V1 on gen 1/2, and on gen 3+ as long as the last API V2
		// read did not deliver its own card keys (fallback, refreshed every cycle - see #889)
		if (rfidCardsFromV1(this.wallboxInfoList[iWB].HardwareMin3, this.wallboxInfoList[iWB].RfidFromV2)) {
			await this.writeRfidCards(parseRfidCardsV1(status), basePath);
		}
		// on gen 1/2 the authorizing card comes from API V1 ("uby"); gen 3+ uses API V2 ("trx") instead
		if (!this.wallboxInfoList[iWB].HardwareMin3) {
			if (status.uby !== undefined && status.uby !== null) {
				await this.setUnlockedByRFID(Number(status.uby), basePath);
			}
		}
		await this.publishDiagnostics(iWB, status, "v1", Number(status.pha));
		this.log.debug(`got and parsed go-e charger ${this.wallboxLabel(iWB)} data`);
	}

	/**
	 * Writes info.unlockedByRFIDNo and the parallel info.unlockedByRFIDName for the RFID card that
	 * authorized the current charging session. The name is read from statistics.RFID{no}.cardName.
	 * A card number of 0 means "no card" and clears the name.
	 *
	 * @param cardNo - 1-based RFID card number of the current session (0 = none)
	 * @param basePath - base object path of the wallbox (e.g. "Wallbox_0")
	 */
	private async setUnlockedByRFID(cardNo: number, basePath: string): Promise<void> {
		await this.projectUtils.checkAndSetValueNumber(`${basePath}.info.unlockedByRFIDNo`, cardNo, `Number of current session RFID chip`);
		let cardName = "";
		if (cardNo > 0) {
			const cacheKey = `${basePath}.RFID${cardNo}`;
			if (this.rfidCardNames.has(cacheKey)) {
				cardName = this.rfidCardNames.get(cacheKey) || "";
			} else {
				cardName = (await this.projectUtils.getStateValue(`${basePath}.statistics.RFID${cardNo}.cardName`)) || "";
				this.rfidCardNames.set(cacheKey, cardName);
			}
		}
		await this.projectUtils.checkAndSetValue(`${basePath}.info.unlockedByRFIDName`, cardName, `Name of current session RFID chip`, "text");
	}

	/**
	 * Writes the RFID cards read from an API status to `statistics.RFID{n}` (charged energy in kWh,
	 * card name and - API V1 only - card ID). A card ID already known from API V1 is never overwritten,
	 * as API V2 only reports whether a card is learned.
	 *
	 * @param cards - cards from `parseRfidCardsV1` or `parseRfidCardsV2`
	 * @param basePath - Base state path for the wallbox (e.g. "Wallbox_0")
	 */
	private async writeRfidCards(cards: RfidCardReading[], basePath: string): Promise<void> {
		for (const card of cards) {
			// The channel ID is built from the numeric card index and is therefore safe.
			// If channels were ever created from external data instead (e.g. the card name),
			// the segment MUST be sanitized first: this.projectUtils.sanitizeIdSegment(cardName)
			const channelPath = `${basePath}.statistics.RFID${card.cardNumber}`;
			await this.projectUtils.checkAndSetChannel(channelPath, card.name || `Card ${card.cardNumber}`);
			await this.projectUtils.checkAndSetValueNumber(
				`${channelPath}.chargedEnergy`,
				card.energyKWh,
				`Charged energy for RFID chip ${card.cardNumber}`,
				"kWh",
				"value.energy.consumed",
			);
			if (card.cardId !== undefined) {
				await this.projectUtils.checkAndSetValue(`${channelPath}.cardId`, card.cardId, `RFID Card ID ${card.cardNumber}`);
			}
			if (card.name !== undefined) {
				this.rfidCardNames.set(`${basePath}.RFID${card.cardNumber}`, card.name);
				await this.projectUtils.checkAndSetValue(`${channelPath}.cardName`, card.name, `RFID Card Name ${card.cardNumber}`);
			}
		}
	}

	/**
	 * Reads the status of a go-e Charger using API V2.
	 *
	 * Performs an HTTP GET request to the `/status` endpoint of the wallbox,
	 * parses the JSON response and passes it to `ParseStatusAPIV2`.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 */
	async Read_ChargerAPIV2(iWB: number): Promise<void> {
		const info = this.wallboxInfoList[iWB];
		const ipAddress = this.config.wallBoxList[iWB].ipAddress;
		await this.axiosInstance
			.get(apiV2StatusUrl(ipAddress, info.ApiV2Unfiltered), {
				transformResponse: r => r,
			})
			.then(async response => {
				//.status == 200
				const result = normalizeStatusV2(JSON.parse(response.data));
				this.log.debug(`Read charger ${this.wallboxLabel(iWB)} API V2`);
				info.HardwareMin3 = true;
				try {
					await this.ParseStatusAPIV2(result as Parameters<go_e_charger["ParseStatusAPIV2"]>[0], iWB);
				} catch (error) {
					this.log.error(`Error parsing go-e charger ${this.wallboxLabel(iWB)} API V2 response: ${error as Error}`);
				}
			})
			.catch(error => {
				// without a fresh read the adapter must not act on an old force state
				this.wallboxInfoList[iWB].ForceState = Number.NaN;
				if (!isConnectionError(error)) {
					// the charger answered on API V2, but not with valid JSON
					this.log.warn(`Unexpected API V2 response from charger ${this.wallboxLabel(iWB, true)}: ${error} - check firmware/API version`);
					return;
				}
				const status = httpStatusOf(error);
				if (status === 401 || status === 403) {
					this.log.warn(`API V2 of charger ${this.wallboxLabel(iWB, true)}: ${describeApiHttpError(status, "v2")}`);
					return;
				}
				// API V2 is optional - failing is normal on hardware gen 1/2 which only offers API V1
				this.log.warn(
					`API V2 not reachable for charger ${this.wallboxLabel(iWB, true)} - normal for hardware gen 1/2; on gen 3+ enable "HTTP API v2" for phase switching and RFID session info. (${error})`,
				);
			});
	}

	/**
	 * Parses and processes status information from the go-eCharger API V2.
	 *
	 * @param status - The API V2 status object returned by the wallbox.
	 * @param status.psm - Phase switching mode (1 = single-phase, 2 = three-phase).
	 * @param status.frc - Force state (0 = neutral, 1 = off, 2 = on).
	 * @param status.mptwt - Minimum time between two phase switches in milliseconds.
	 * @param status.modelStatus - Reason why the charger charges or not (2 = waits for RFID/app authorization)
	 * @param status.typ - Hardware version or type identifier.
	 * @param status.wh - Energy in Wh since the car was connected (optional)
	 * @param status.fhz - Grid frequency in Hz, 0 if unknown
	 * @param status.trx - Transaction: null = none, 0 = without card, otherwise cardIndex + 1 (API V2 equivalent of V1 uby)
	 * @param status.ast - Access control state
	 * @param status.ama - Absolute maximum charging current the charger accepts
	 * @param status.cbl - Cable current limit (0 = no cable coding)
	 * @param status.mca - Minimum charging current the charger accepts
	 * @param status.pha - Phase flags: array of six booleans (L1-L3 after, L1-L3 before the contactor)
	 * @param status.nrg - Voltages, currents, powers and power factors (V, A, W)
	 * @param status.err - Error code (null = internal error)
	 * @param status.tma - Temperature sensors in °C
	 * @param status.cus - Cable unlock status
	 * @param status.rssi - WiFi signal strength in dBm
	 * @param status.wst - WiFi connection status
	 * @param status.sse - Serial number
	 * @param status.cards - RFID cards array of `{ name, energy (Wh), cardId (bool) }` (firmware below 60)
	 * @param iWB - Index of the charger in the configuration list.
	 */
	private async ParseStatusAPIV2(
		status: {
			psm: number;
			frc?: number;
			mptwt?: number;
			modelStatus?: number;
			typ: string;
			fhz?: unknown;
			wh?: unknown;
			trx?: number | null;
			ast?: string | number;
			ama?: number;
			cbl?: number;
			mca?: number;
			pha?: unknown;
			nrg?: unknown;
			err?: number | null;
			tma?: unknown;
			cus?: number;
			rssi?: number;
			wst?: number;
			sse?: string;
			cards?: unknown;
			// firmware 60.0+: c<i>n (name), c<i>e (energy in Wh), c<i>i (card learned) for i = 0-9
			[rfidKey: `c${number}${"n" | "e" | "i"}`]: unknown;
		},
		iWB: number,
	): Promise<void> {
		const basePath = `Wallbox_${iWB}`;
		switch (status.psm) {
			case 1:
				this.wallboxInfoList[iWB].EnabledPhases = 1;
				break;
			case 2:
				this.wallboxInfoList[iWB].EnabledPhases = 3;
				break;
			default:
				this.wallboxInfoList[iWB].EnabledPhases = 0;
		}
		this.wallboxInfoList[iWB].PhaseSwitchMode = typeof status.psm === "number" ? status.psm : Number.NaN;
		if (status.psm !== PHASE_SWITCH_MODE_CHARGER_AUTO) {
			// a later automatic mode (e.g. re-enabled in the go-e app) gets the hint again
			this.wallboxInfoList[iWB].PhaseAutoNoticeLogged = false;
		}
		// with psm 0 (the charger switches itself) the state shows the phases in use, 0 while idle
		void this.projectUtils.checkAndSetValueNumber(
			`${basePath}.Power.EnabledPhases`,
			enabledPhasesState(status.psm, this.wallboxInfoList[iWB].ActivePhases),
			`No of enabled phases in go-e wallbox`,
			"phase",
			"value",
		);
		this.log.debug(`got enabled phases for charger ${this.wallboxLabel(iWB)}: ${this.wallboxInfoList[iWB].EnabledPhases}`);
		this.wallboxInfoList[iWB].ForceState = typeof status.frc === "number" ? status.frc : Number.NaN;
		this.wallboxInfoList[iWB].Reported.alw = releaseReadback(this.wallboxInfoList[iWB].Reported.alw, this.wallboxInfoList[iWB].ForceState);
		this.wallboxInfoList[iWB].PhaseToggleWaitMs = chargerPauseMs(status.mptwt, DEFAULT_PHASE_TOGGLE_WAIT_MS);
		this.wallboxInfoList[iWB].Hardware = status.typ;
		void this.projectUtils.checkAndSetValue(`${basePath}.info.hardwareVersion`, status.typ, `Hardware version of charger`, `info.hardware`);
		await this.publishSessionEnergy(iWB, status, "v2");
		const gridFrequency = gridFrequencyFromStatus(status.fhz);
		if (gridFrequency !== null) {
			void this.projectUtils.checkAndSetValueNumber(`${basePath}.Power.GridFrequency`, gridFrequency, `Grid frequency`, "Hz", "value.frequency");
		}
		// hardware current caps: absolute max (ama) tightened by the cable coding (cbl, 0 = no cable), plus the min charging current (mca)
		this.setWallboxHardwareLimits(iWB, this.combineHardwareMax(Number(status.ama), Number(status.cbl)), Number(status.mca), basePath);
		// access control (API V1 ast): 0 = open, 1 = RFID/App required, 2 = electricity price/automatic.
		// Chargers without API V1 only get 0/1 from acs - acs 2 (EVCMS) is not mapped (see normalizeStatusV2)
		if (status.ast !== undefined && status.ast !== null) {
			void this.projectUtils.checkAndSetValueNumber(`${basePath}.info.accessControlState`, Number(status.ast), `Access control state`, "", "value");
		}
		// RFID cards: API V2 has its own card keys ("cards" below firmware 60, "c<i>n/e/i" from 60.0) - the
		// V1 keys rca/eca/... do not exist there. Without them the V1 read keeps refreshing the cards (#889).
		const rfidCards = parseRfidCardsV2(status);
		this.wallboxInfoList[iWB].RfidFromV2 = rfidCards !== null;
		if (rfidCards !== null) {
			await this.writeRfidCards(rfidCards, basePath);
		}
		// API V2 exposes the authorizing card as "trx" (not "uby"): null = no transaction, 0 = without card,
		// otherwise cardIndex + 1 - matching the 1-based RFID{n} channel numbering
		if (status.trx !== undefined) {
			await this.setUnlockedByRFID(status.trx === null ? 0 : Number(status.trx), basePath);
		}
		this.wallboxInfoList[iWB].Transaction = status.trx === undefined || status.trx === null ? status.trx : Number(status.trx);
		this.wallboxInfoList[iWB].ModelStatus = typeof status.modelStatus === "number" ? status.modelStatus : Number.NaN;
		this.logAuthorizationWait(iWB);
		await this.publishDiagnostics(iWB, status, "v2", phaseFlagsFromV2(status.pha));
		this.log.debug(`got and parsed go-e charger ${this.wallboxLabel(iWB)} data with API V2`);
	}

	/**
	 * Publishes the energy since the car was connected (#921). A missing, null or invalid value keeps the
	 * previous value (e.g. when no car is connected).
	 *
	 * @param iWB - Index of the wallbox in the configuration list (wallBoxList)
	 * @param status - The raw status object of the read
	 * @param api - API the status object comes from
	 */
	private async publishSessionEnergy(iWB: number, status: object, api: StatusApi): Promise<void> {
		const energy = sessionEnergyKWh(status, api);
		if (energy !== null) {
			try {
				await this.projectUtils.checkAndSetValueNumber(
					`Wallbox_${iWB}.statistics.sessionEnergy`,
					energy,
					`Energy charged since the car was connected`,
					"kWh",
					"value.energy.consumed",
				);
			} catch (error) {
				this.log.debug(`Charger ${this.wallboxLabel(iWB)}: session energy not written: ${String(error)}`);
			}
		}
	}

	/**
	 * Publishes the diagnostic datapoints (#922) of a status read: temperatures, error code, modelStatus,
	 * per-phase values, cable coding and lock, WiFi and serial number. Only keys the charger delivers
	 * produce states; a missing key is no error. Which read publishes what:
	 * - the per-phase values of `nrg` come from the read that delivers it unconverted - API V1 for chargers
	 *   with API V1, API V2 for chargers without (their API V1 status is built from API V2 and rounded);
	 * - the API V2 error code wins over the API V1 one once the charger answers on API V2, because the
	 *   codes of the two APIs mean different things.
	 *
	 * Never throws: a problem here must not turn a good status read into a failed one.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 * @param status - The raw status object of the read
	 * @param api - API the status object comes from
	 * @param phaseFlags - API V1 phase bit field of the status, NaN when unknown
	 */
	private async publishDiagnostics(iWB: number, status: object, api: StatusApi, phaseFlags: number): Promise<void> {
		const info = this.wallboxInfoList[iWB];
		try {
			const datapoints = diagnosticDatapoints(status as Record<string, unknown>, {
				api,
				phaseFlags,
				phaseDetails: api === (info.HardwareMin3 ? "v2" : "v1"),
				includeError: api === "v2" || !info.HardwareMin3,
			});
			await this.datapointWriter.write(`Wallbox_${iWB}`, datapoints);
		} catch (error) {
			this.log.debug(`Charger ${this.wallboxLabel(iWB)}: diagnostic datapoints not written: ${String(error)}`);
		}
	}

	/**
	 * Logs once per wait that a charger the adapter released waits for RFID/app authorization (API V2
	 * `modelStatus` 2). Such a charger ignores the force state until it is authorized (go-e), so the
	 * adapter's release alone cannot start it.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 */
	private logAuthorizationWait(iWB: number): void {
		const info = this.wallboxInfoList[iWB];
		const waiting = info.ReleasedByAdapter && waitsForAuthorization(info.ModelStatus);
		if (waiting && !info.AuthWaitLogged) {
			const option =
				info.ApiMode === "v2"
					? this.config.wallBoxList[iWB].startTransactionWithoutRfid
						? " - starting a transaction without RFID (trx=0) with the next release"
						: ` - authorize with an RFID card or the go-e app, or enable "Start transaction without RFID" for this charger`
					: " - authorize with an RFID card or the go-e app";
			this.log.info(
				`Charger ${this.wallboxLabel(iWB, true)} waits for RFID/app authorization: the charge release (force state) is ignored until it is authorized${option}`,
			);
		}
		info.AuthWaitLogged = waiting;
	}

	/**
	 * Detects a charger without HTTP API v1 (go-e CORE / PRO, #939).
	 *
	 * Like evcc, API V2 is asked first. Only when it answers is API V1 asked as well: a charger that
	 * answers on API V2 but not on API V1 - twice in a row, so a single lost request does not change the
	 * API of a charger that has both - is used over API V2 only. A charger that does not answer on API V2
	 * keeps the API V1 handling of all earlier versions unchanged, including its log messages.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 * @returns The API the charger is used with from now on
	 */
	private async detectApiMode(iWB: number): Promise<ChargerApiMode> {
		const info = this.wallboxInfoList[iWB];
		const ipAddress = this.config.wallBoxList[iWB].ipAddress;
		info.ApiDetectCountdown = API_DETECT_RETRY_CYCLES;
		try {
			const response = await this.axiosInstance.get(`http://${ipAddress}/api/status?filter=${API_V2_PROBE_KEYS.join(",")}`, {
				transformResponse: r => r,
			});
			JSON.parse(response.data);
		} catch (error) {
			const status = httpStatusOf(error);
			if (status === 401 || status === 403) {
				this.log.warn(`API V2 of charger ${this.wallboxLabel(iWB, true)}: ${describeApiHttpError(status, "v2")}`);
			} else {
				this.log.debug(`Charger ${this.wallboxLabel(iWB)} does not answer on API V2 (${String(error)}) - using API V1`);
			}
			return info.ApiMode;
		}
		let v1Error: unknown;
		for (let attempt = 0; attempt < 2; attempt++) {
			try {
				const response = await this.axiosInstance.get(`http://${ipAddress}/status`, { transformResponse: r => r });
				// only a real API V1 status counts - the go-e CORE answers /status with a WebSocket error text (#939)
				if (!isStatusV1Answer(response.data)) {
					throw new Error(`no API V1 status: ${JSON.stringify(String(response.data).slice(0, 80))}`);
				}
				info.ApiDetected = true;
				info.HardwareMin3 = true;
				this.log.debug(`Charger ${this.wallboxLabel(iWB)} answers on API V1 and API V2 - using HTTP API v2 for status polling and API V1 for control`);
				return info.ApiMode;
			} catch (error) {
				v1Error = error;
			}
		}
		info.ApiMode = "v2";
		info.ApiDetected = true;
		info.HardwareMin3 = true;
		const httpStatus = httpStatusOf(v1Error);
		this.log.info(
			`Charger ${this.wallboxLabel(iWB, true)} answers on HTTP API v2 but not on HTTP API v1 (${httpStatus !== null ? `HTTP ${httpStatus}` : String(v1Error)}) - using HTTP API v2 only (e.g. go-e CORE / PRO)`,
		);
		return info.ApiMode;
	}

	/**
	 * Reads a charger without API V1 (#939) over API V2 and writes the same states as the API V1 read.
	 *
	 * The API V2 status is converted into the API V1 format (units of energy, currents and power, the
	 * phase flags) and parsed by {@link ParseStatusAPIV1}, then by {@link ParseStatusAPIV2} for the API V2
	 * extras (force state, phase mode, RFID, hardware limits).
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 */
	async Read_ChargerAPIV2Only(iWB: number): Promise<void> {
		const info = this.wallboxInfoList[iWB];
		const ipAddress = this.config.wallBoxList[iWB].ipAddress;
		try {
			let response;
			try {
				response = await this.axiosInstance.get(apiV2OnlyStatusUrl(ipAddress, info.ApiV2Unfiltered), { transformResponse: r => r });
			} catch (error) {
				if (!retryApiV2Unfiltered(error, info.ApiV2Unfiltered)) {
					throw error;
				}
				// safety net: a go-e CORE 60.4 answered an earlier filter with HTTP 400 (cause unknown; unknown keys
				// are ignored, #939) - try the full status
				response = await this.axiosInstance.get(apiV2OnlyStatusUrl(ipAddress, true), { transformResponse: r => r });
				JSON.parse(response.data);
				info.ApiV2Unfiltered = true;
				this.log.info(
					`Charger ${this.wallboxLabel(iWB, true)} refuses the filtered HTTP API v2 status (HTTP 400) but answers the full status - reading it without filter from now on`,
				);
			}
			// URL, status, duration and length of every request are logged by attachHttpDebugLog - not the body
			this.log.debug(`Read charger ${this.wallboxLabel(iWB)} API V2 (no API V1)${info.ApiV2Unfiltered ? " without filter" : ""}`);
			const status = normalizeStatusV2(JSON.parse(response.data));
			this.wallboxInfoList[iWB].HardwareMin3 = true;
			await this.ParseStatusAPIV1(statusV1FromV2(status), iWB);
			await this.ParseStatusAPIV2(status as Parameters<go_e_charger["ParseStatusAPIV2"]>[0], iWB);
			await this.setWallboxReachable(iWB);
		} catch (error) {
			await this.handleStatusReadFailure(iWB, error, "v2");
		}
	}

	/**
	 * Reads a gen 3+ charger (which also supports API V1) over API V2 in a single HTTP request,
	 * avoiding redundant V1 `/status` + V2 `/api/status` polling every cycle.
	 *
	 * The API V2 status is normalized, converted to the API V1 shape via {@link statusV1FromV2} for
	 * {@link ParseStatusAPIV1}, and then parsed by {@link ParseStatusAPIV2} for the API V2 extras
	 * (force state, phase mode, RFID, diagnostics, hardware limits).
	 *
	 * If API V2 returns HTTP 404/401/403 (disabled or password-protected in the go-e app),
	 * `HardwareMin3` is cleared so the caller can fall back to API V1 immediately without marking the
	 * charger unreachable. Network/timeout errors mark the charger unreachable directly without doubling
	 * the timeout on a second V1 request.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 * @returns `true` if the API V2 read succeeded, `false` on error or fallback
	 */
	async Read_ChargerAPIV2Primary(iWB: number): Promise<boolean> {
		const info = this.wallboxInfoList[iWB];
		const ipAddress = this.config.wallBoxList[iWB].ipAddress;
		try {
			let response;
			try {
				response = await this.axiosInstance.get(apiV2StatusUrl(ipAddress, info.ApiV2Unfiltered), { transformResponse: r => r });
			} catch (error) {
				if (!retryApiV2Unfiltered(error, info.ApiV2Unfiltered)) {
					throw error;
				}
				response = await this.axiosInstance.get(apiV2StatusUrl(ipAddress, true), { transformResponse: r => r });
				JSON.parse(response.data);
				info.ApiV2Unfiltered = true;
				this.log.info(
					`Charger ${this.wallboxLabel(iWB, true)} refuses the filtered HTTP API v2 status (HTTP 400) but answers the full status - reading it without filter from now on`,
				);
			}
			this.log.debug(`Read charger ${this.wallboxLabel(iWB)} API V2 (primary)${info.ApiV2Unfiltered ? " without filter" : ""}`);
			const status = normalizeStatusV2(JSON.parse(response.data));
			info.HardwareMin3 = true;
			info.ApiDetected = true;
			await this.ParseStatusAPIV1(statusV1FromV2(status), iWB);
			await this.ParseStatusAPIV2(status as Parameters<go_e_charger["ParseStatusAPIV2"]>[0], iWB);
			await this.setWallboxReachable(iWB);
			return true;
		} catch (error) {
			if (shouldFallbackApiV2ToV1(error)) {
				info.ForceState = Number.NaN;
				info.ModelStatus = Number.NaN;
				info.Transaction = undefined;
				info.HardwareMin3 = false;
				const status = httpStatusOf(error);
				const hint = describeApiHttpError(status, "v2") ?? String(error);
				this.log.warn(`API V2 of charger ${this.wallboxLabel(iWB, true)}: ${hint} - falling back to API V1`);
				return false;
			}
			await this.handleStatusReadFailure(iWB, error, "v2");
			return false;
		}
	}

	/**
	 * Reads the status of a charger with the API it was detected with (see {@link detectApiMode}).
	 *
	 * - Chargers without API V1 (`ApiMode === "v2"`, e.g. go-e CORE / PRO): single API V2 poll.
	 * - Gen 3+ chargers with API V2 available (`HardwareMin3 === true`): single API V2 poll via
	 *   {@link Read_ChargerAPIV2Primary}, falling back to API V1 if API V2 is disabled/protected.
	 * - Gen 1/2 chargers or chargers with API V2 disabled: API V1 poll only (probing API V2 once
	 *   after recovering from an outage).
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 * @param wasOnline - Reachability before this cycle; a charger that was unreachable is probed on API V2 once it is back
	 */
	private async readCharger(iWB: number, wasOnline: boolean | null): Promise<void> {
		const info = this.wallboxInfoList[iWB];
		if (info.ApiMode === "v2") {
			await this.Read_ChargerAPIV2Only(iWB);
			return;
		}
		if (info.HardwareMin3) {
			const v2Ok = await this.Read_ChargerAPIV2Primary(iWB);
			if (!v2Ok && !info.HardwareMin3) {
				await this.Read_ChargerAPIV1(iWB);
			}
			return;
		}
		await this.Read_ChargerAPIV1(iWB);
		if (info.Online === false) {
			// a charger that never answered since adapter start may be one without API V1 - probe API V2 every few cycles
			if (!info.ApiDetected && --info.ApiDetectCountdown <= 0) {
				if ((await this.detectApiMode(iWB)) === "v2") {
					await this.Read_ChargerAPIV2Only(iWB);
				}
			}
			return;
		}
		if (wasOnline === false) {
			await this.Read_ChargerAPIV2(iWB);
		}
	}

	/**
	 * Switches between 1-phase and 3-phase charging mode via HTTP API.
	 *
	 * @async
	 * @param Charge3Phase - Defines whether to enable (true) or disable (false) 3-phase charging.
	 * @param iWB - Index of the charger in the configuration list for which to switch the phase mode.
	 * @returns Resolves when the request has completed.
	 */
	async Switch_3Phases(Charge3Phase: boolean, iWB: number): Promise<void> {
		if (!this.wallboxInfoList[iWB].HardwareMin3) {
			return;
		}
		// in read-only mode no control commands are sent to the charger (here: phase switching)
		if (this.config.wallBoxList[iWB].readOnlyMode) {
			this.log.debug(`Charger ${this.wallboxLabel(iWB)} is in read-only mode - skipping phase switching`);
			return;
		}
		// psm is a stored charger setting - only write it when the charger reports a different mode
		const psm = phaseModeToSend(Charge3Phase, this.wallboxInfoList[iWB].EnabledPhases);
		if (psm === null) {
			return;
		}
		// the phase count only matters once the charger charges, see mayWritePhaseSwitch
		if (!mayWritePhaseSwitch(this.wallboxInfoList[iWB].ForceState, "enable")) {
			this.log.debug(`Charger ${this.wallboxLabel(iWB)}: phase switch to PSM=${psm} waits for the charge release`);
			return;
		}
		await this.axiosInstance
			.get(`http://${this.config.wallBoxList[iWB].ipAddress}/api/set?psm=${psm}`, { transformResponse: r => r })
			.then(response => {
				//.status == 200
				if (phaseSwitchStartsWait(this.wallboxInfoList[iWB].CarState)) {
					this.wallboxInfoList[iWB].LastPhaseSwitchMs = Date.now();
				}
				this.log.info(`Charger ${this.wallboxLabel(iWB)}: switched to ${Charge3Phase ? 3 : 1}-phase charging`);
				this.log.debug(`Sent: PSM=${psm} to charger ${this.wallboxLabel(iWB)} → Response: ${response.statusText}`);
				this.logPhaseAutoOverride(iWB, psm);
			})
			.catch(error => {
				this.log.warn(`Error: ${error} while setting 3 phases to charger ${this.wallboxLabel(iWB, true)} = ${Charge3Phase}`);
				this.log.error(`Please verify IP address of charger ${this.wallboxLabel(iWB, true)} !!!`);
			});
	}

	/**
	 * Logs once per automatic period that a phase write overrides the charger's own automatic phase
	 * switching (`psm` 0). The adapter does that on purpose: the charger's own switching causes trouble
	 * with several chargers on rotated phases.
	 *
	 * @param iWB - Index of the charger in the configuration list
	 * @param psm - The `psm` value that was written (1 = one phase, 2 = three phases)
	 */
	private logPhaseAutoOverride(iWB: number, psm: 1 | 2): void {
		const info = this.wallboxInfoList[iWB];
		if (!phaseAutoOverrideNotice(info.PhaseSwitchMode, info.PhaseAutoNoticeLogged)) {
			return;
		}
		info.PhaseAutoNoticeLogged = true;
		this.log.info(
			`Charger ${this.wallboxLabel(iWB)}: the charger is set to automatic phase switching (psm 0) - the adapter switches it to ${psm === 2 ? "3-phase" : "1-phase"} (psm=${psm}) as set by Settings.Charge3Phase / Settings.PhaseMode`,
		);
	}

	/**
	 * Sends a charge release and charging current to a charger, skipping what it already reports.
	 *
	 * @param Allow - "1" releases charging, "0" withdraws the release
	 * @param Ampere - Charging current to set
	 * @param LogMessage - Reason for the debug log
	 * @param iWB - Index of the charger in the configuration list
	 * @returns `true` if a charge release (`alw=1`) was sent and answered in this call
	 */
	async Charge_Config(Allow: string, Ampere: number, LogMessage: string, iWB: number): Promise<boolean> {
		const basePath = `Wallbox_${iWB}`;
		// in read-only mode no control commands are sent to the charger (neither charge release nor charging current)
		if (this.config.wallBoxList[iWB].readOnlyMode) {
			this.log.debug(`Charger ${this.wallboxLabel(iWB)} is in read-only mode - skipping charge config write (${LogMessage}  -  ${Ampere} Ampere)`);
			return false;
		}

		if (Allow !== "0" && Allow !== "1") {
			this.log.warn(`Invalid charge release value for charger ${this.wallboxLabel(iWB)}: ${Allow}`);
			return false;
		}
		const commands = buildChargerCommands(Allow === "1", Ampere, this.wallboxInfoList[iWB].Firmware);
		if (!commands) {
			this.log.warn(`Invalid charging current for charger ${this.wallboxLabel(iWB)}: ${Ampere} A`);
			return false;
		}
		// set on the request, not on the write: a release the charger already reports is not re-sent,
		// but the adapter still wants it and has to withdraw it when both modes are switched off
		this.wallboxInfoList[iWB].ReleasedByAdapter = Allow === "1";

		let pending = dropUnchangedChargerCommands(commands, this.wallboxInfoList[iWB].Reported);
		// before the thinning out below: a release held back there is not met
		this.wallboxInfoList[iWB].RequestedAllow = requestedAllowAfter(commands, this.wallboxInfoList[iWB].Reported, this.wallboxInfoList[iWB].RequestedAllow);
		if (holdRejectedRelease(this.wallboxInfoList[iWB].ReleaseRejects, this.wallboxInfoList[iWB].CarState)) {
			// the vehicle has finished and keeps ignoring the release - the retries continue at a
			// lower rate, so this cycle sends nothing but a withdrawal, which is never held back
			pending = pending.filter(command => command.parameter === "alw" && command.value === 0);
		}
		if (pending.length === 0) {
			// the charger already is in the requested state - saying so every cycle only floods the log
			return false;
		}
		this.log.debug(`${LogMessage}  -  ${Ampere} Ampere`);

		const apiMode = this.wallboxInfoList[iWB].ApiMode;
		let releaseSent = false;
		for (const command of pending) {
			// a charger without API V1 takes the release as force state and the current as amp (#939)
			const v2Write = apiMode === "v2" ? apiV2WriteFor(command) : null;
			const written = v2Write ? `${v2Write.key}=${v2Write.value}` : `${command.parameter}=${command.value}`;
			const authorize = apiV2AuthorizeWrite(command, {
				enabled: Boolean(this.config.wallBoxList[iWB].startTransactionWithoutRfid),
				apiMode,
				transaction: this.wallboxInfoList[iWB].Transaction,
				carState: this.wallboxInfoList[iWB].CarState,
			});
			if (authorize !== null) {
				await this.writeApiV2(iWB, authorize);
			}
			try {
				const response = await this.axiosInstance.get(
					v2Write
						? `http://${this.config.wallBoxList[iWB].ipAddress}/api/set?${written}`
						: `http://${this.config.wallBoxList[iWB].ipAddress}/mqtt?payload=${written}`,
					{ transformResponse: r => r },
				);
				this.log.debug(`Sent to charger ${this.wallboxLabel(iWB)}: ${written}`);
				if (v2Write) {
					const rejection = apiV2WriteRejection(response.data, v2Write.key);
					if (rejection !== null) {
						this.log.warn(`Charger ${this.wallboxLabel(iWB, true)} rejected ${written}: ${rejection}`);
						return false;
					}
				}

				if (command.parameter === "alw") {
					this.wallboxInfoList[iWB].RequestedAllow = command.value;
					// until the next read, so a second request in the same cycle is not sent twice
					this.wallboxInfoList[iWB].Reported.alw = command.value;
					releaseSent = command.value === 1;
					this.wallboxInfoList[iWB].ChargingAllowed = command.value === 1;
					await this.projectUtils.checkAndSetValueBoolean(`${basePath}.Power.ChargingAllowed`, command.value === 1, `Charging allowed`, `indicator`);
				} else {
					// API V1 answers with the full status, API V2 only confirms the written key
					const current = v2Write ? command.value : Number(JSON.parse(response.data).amp);
					await this.projectUtils.checkAndSetValueNumber(`${basePath}.Power.ChargeCurrent`, current, `Charge current output`, "A", "value.current");
				}
			} catch (error) {
				const rejection = v2Write ? apiV2ErrorRejection(error, v2Write.key) : null;
				if (rejection !== null) {
					this.log.warn(`Charger ${this.wallboxLabel(iWB, true)} rejected ${written}: ${rejection}`);
					return false;
				}
				if (!isConnectionError(error)) {
					// the write reached the charger - only its answer could not be read
					this.log.warn(
						`Unexpected response from charger ${this.wallboxLabel(iWB, true)} to ${written}: ${String(error)} - check firmware/API version`,
					);
					return releaseSent;
				}
				this.log.warn(`Error: ${String(error)} by writing to charger ${this.wallboxLabel(iWB, true)}: ${written}`);
				const httpHint = describeApiHttpError(httpStatusOf(error), apiMode);
				this.log.error(
					httpHint !== null
						? `Charger ${this.wallboxLabel(iWB, true)}: ${httpHint}`
						: `Please verify IP address of charger ${this.wallboxLabel(iWB, true)} !!!`,
				);
				return false;
			}
		}
		return releaseSent;
	} // END Charge_Config

	/**
	 * Sends one extra API V2 write that is not a charger command, e.g. `trx=0` before a release (#939).
	 * A failure is logged; the release is sent anyway.
	 *
	 * @param iWB - Index of the wallbox in the configuration list (`wallBoxList`)
	 * @param write - API V2 key and value
	 * @returns whether the charger confirmed the write
	 */
	private async writeApiV2(iWB: number, write: ApiV2Write): Promise<boolean> {
		const written = `${write.key}=${write.value}`;
		try {
			const response = await this.axiosInstance.get(`http://${this.config.wallBoxList[iWB].ipAddress}/api/set?${written}`, { transformResponse: r => r });
			const rejection = apiV2WriteRejection(response.data, write.key);
			if (rejection !== null) {
				this.log.warn(`Charger ${this.wallboxLabel(iWB, true)} rejected ${written}: ${rejection}`);
				return false;
			}
			this.log.info(`Charger ${this.wallboxLabel(iWB)}: started a transaction without RFID (${written}) for the charge release`);
			// the next read reports the transaction - until then it is not started a second time
			this.wallboxInfoList[iWB].Transaction = write.value;
			return true;
		} catch (error) {
			const rejection = apiV2ErrorRejection(error, write.key);
			const hint = rejection ?? describeApiHttpError(httpStatusOf(error), "v2") ?? String(error);
			this.log.warn(`Charger ${this.wallboxLabel(iWB, true)}: could not send ${written}: ${hint}`);
			return false;
		}
	}

	/**
	 * Plans one ChargeManager cycle for the whole fleet.
	 *
	 * Reads the shared energy situation once, checks the home-battery policy per charger and
	 * splits the resulting PV surplus across all chargers whose battery policy allows charging.
	 * Chargers appear in configuration order, which is also their priority: the first entry is
	 * served first and later ones only receive the remaining surplus.
	 *
	 * @async
	 * @returns One plan per charger, indexed by its position in `wallBoxList`; `undefined` for
	 *          chargers that are not run by the ChargeManager this cycle.
	 */
	private planChargeManagerCycle(): (WallboxChargePlan | undefined)[] {
		const plans: (WallboxChargePlan | undefined)[] = new Array(this.config.wallBoxList.length).fill(undefined);
		// an unreachable charger is left out, so its last power reading is neither added back to the
		// surplus nor does it reserve surplus for a vehicle it can no longer charge
		const candidates = [...this.config.wallBoxList.keys()].filter(
			iWB => this.wallboxInfoList[iWB].ChargeManager && !this.wallboxInfoList[iWB].ChargeNOW && this.wallboxInfoList[iWB].Online !== false,
		);
		if (!candidates.length) {
			// a limit learned for an earlier charge would only throttle the next start
			if (supplyLimitState.limit !== null) {
				this.log.info(`ChargeManager: supply limit released`);
			}
			supplyLimitState = { limit: null, importCycles: 0 };
			return plans;
		}

		// grid meter mode: the signed grid power replaces PV generation and household consumption
		let subtractChargerPower = this.config.subtractSelfConsumption;
		if (chargeManagerGridMode === "gridMeter") {
			const gridPower = this.readGridMeter();
			({ solarPower, houseConsumption, subtractChargerPower } = surplusInputsFromGridMeter(gridPower));
		} else {
			// Negate (default off) inverts sources that report the value with the opposite sign
			const rawSolarPower = this.foreignStateCache.getValue(this.config.stateHomeSolarPower);
			solarPower = negatePowerValue(typeof rawSolarPower === "number" ? rawSolarPower : Number.NaN, !!this.config.solarPowerNegate);
			this.log.debug(`Got external state of solar power: ${solarPower} W${this.config.solarPowerNegate ? " (negated)" : ""}`);
			const rawHouseConsumption = this.foreignStateCache.getValue(this.config.stateHomePowerConsumption);
			houseConsumption = negatePowerValue(
				typeof rawHouseConsumption === "number" ? rawHouseConsumption : Number.NaN,
				!!this.config.homePowerConsumptionNegate,
			);
			this.log.debug(`Got external state of house power consumption: ${houseConsumption} W${this.config.homePowerConsumptionNegate ? " (negated)" : ""}`);
		}

		// the battery state is identical for every charger, so read it once per cycle from the subscribed cache
		const batteryState = chargeManagerBatteryMode === "disabled" ? null : this.foreignStateCache.getState(this.config.stateHomeBatSoc);
		const batterySocAgeMs = batteryState ? Date.now() - batteryState.ts : null;

		let batterySoc: number | null = null;
		const participants: FleetParticipant[] = [];
		const served: number[] = [];
		let fleetChargePower = 0;

		for (const iWB of candidates) {
			if (!this.wallboxInfoList[iWB].ChargeManagerRunning) {
				// taking over: nothing carried over from an earlier run, and a running charge keeps its current
				const seed = seedChargeManagerState(
					this.wallboxInfoList[iWB].Reported.alw,
					this.wallboxInfoList[iWB].Reported.amp,
					this.chargeManagerMinimum(iWB),
					this.wallboxInfoList[iWB].MaxAmp,
				);
				this.wallboxInfoList[iWB].SetAmp = seed.currentAmp;
				this.wallboxInfoList[iWB].DelayOff = seed.shutdownDelay;
				this.wallboxInfoList[iWB].PhaseSwitchDelay = 0;
				this.wallboxInfoList[iWB].ChargeManagerRunning = true;
				// the vehicle may have changed while the ChargeManager was off
				this.wallboxInfoList[iWB].ChargePowerTrack = { learned: {}, lastStep: null };
			}

			// a phase switch that waits for the release already sizes the current for the new phase count:
			// the automatic decision, or the fixed phase count the user requested
			const info = this.wallboxInfoList[iWB];
			const autoPhase = info.AutoPhase && info.HardwareMin3;
			const inUse = phasesInUse(info.EnabledPhases, info.PhaseSwitchMode, info.ActivePhases);
			// psm 0 (the charger switches itself) plans with the phases in use, or the grid phases while unknown
			const plannedPhases = info.HardwareMin3 ? planningPhases(autoPhase ? info.PendingPhases : info.Charge3Phase ? 3 : 1, inUse) : 0;
			const phases = plannedPhases || info.GridPhases;

			// learns from every read, also while the home battery holds the charge back
			if (this.config.learnChargePower) {
				info.ChargePowerTrack = trackChargePower(info.ChargePowerTrack, {
					carState: info.CarState,
					released: info.Reported.alw === 1,
					phases,
					phasesInUse: inUse || info.GridPhases,
					amps: Number(info.Reported.amp),
					powerW: Number(info.ChargePower),
					measuredAmp: info.MeasuredMaxPhaseCurrent,
				});
			}

			const batteryDecision = evaluateBatteryAvailability({
				mode: chargeManagerBatteryMode,
				batterySoc: batteryState?.val,
				minimumBatterySoc: minHomeBatVal,
				batterySocAgeMs,
				maximumAgeSeconds: chargeManagerBatterySocMaxAgeSeconds,
				hysteresis: chargeManagerBatterySocHysteresis,
				wasReady: this.wallboxInfoList[iWB].BatteryReady,
			});
			this.wallboxInfoList[iWB].BatteryReady = batteryDecision.ready;
			if (!batteryDecision.ready) {
				plans[iWB] = { decision: null, batteryReason: batteryDecision.reason };
				this.wallboxInfoList[iWB].PendingPhases = null;
				continue;
			}
			batterySoc = batteryDecision.batterySoc;

			// only a charger with a connected vehicle (go-e car state 2 or 3) can turn the
			// reserved surplus into charging power - the others must not block their neighbours
			const carState = this.wallboxInfoList[iWB].CarState;
			participants.push({
				phases,
				maximumChargeCurrent: this.wallboxInfoList[iWB].MaxAmp,
				minimumChargeCurrent: this.chargeManagerMinimum(iWB),
				state: { currentAmp: this.wallboxInfoList[iWB].SetAmp, shutdownDelay: this.wallboxInfoList[iWB].DelayOff },
				claimsPower: carState === 2 || carState === 3,
				released: this.wallboxInfoList[iWB].Reported.alw === 1,
				learnedPower: this.config.learnChargePower ? info.ChargePowerTrack.learned : null,
			});
			served.push(iWB);
			// the whole fleet hides inside the household consumption, so the whole fleet is added back
			fleetChargePower += this.wallboxInfoList[iWB].ChargePower;
		}

		if (batterySoc !== null) {
			this.log.debug(`Got external state of battery SoC: ${batterySoc}%`);
		}

		// the installation may deliver less than the calculated surplus (inverter ceiling, battery
		// discharge limit, empty battery); the grid import shows it, see updateSupplyLimit. Only in the
		// PV/consumption mode: in the grid meter mode an import already lowers the surplus.
		if (supplyLimitOptions) {
			const gridImport = this.readGridMeter();
			const update = updateSupplyLimit(supplyLimitState, {
				...supplyLimitOptions,
				gridImport,
				houseConsumption,
				chargerPower: fleetChargePower,
				subtractChargerPower: this.config.subtractSelfConsumption,
				reservePower: chargeManagerReservePower,
				maximumFleetPower: supplyLimitReleasePower(
					served.map(iWB => this.wallboxInfoList[iWB].MaxAmp),
					maxAmpTotal,
				),
				cycleTimeMs: this.config.cycleTime,
			});
			supplyLimitState = update.state;
			if (update.event === "created") {
				this.log.info(
					`ChargeManager: grid import of ${Math.round(gridImport ?? 0)} W while charging - limiting the supply to ${Math.round(update.state.limit ?? 0)} W`,
				);
			} else if (update.event === "released") {
				this.log.info(`ChargeManager: supply limit released`);
			}
		}

		const now = Date.now();
		const decisions = decideChargeManagerFleet(
			{
				solarPower,
				houseConsumption,
				chargerPower: fleetChargePower,
				subtractChargerPower,
				batterySoc,
				minBatterySoc: minHomeBatVal,
				batteryMode: chargeManagerBatteryMode,
				reservePower: chargeManagerReservePower,
				maximumBatteryBonus: chargeManagerMaxBatteryBonus,
				supplyLimit: supplyLimitState.limit,
			},
			participants,
		);

		served.forEach((iWB, index) => {
			plans[iWB] = { decision: decisions[index], batteryReason: "available" };

			// surplus-sharing control loop: one concise line per served charger, in priority order
			const decision = decisions[index];
			const carState = this.wallboxInfoList[iWB].CarState;
			const limitNote =
				supplyLimitState.limit === null ? "" : `, limit ${Math.round(supplyLimitState.limit)} W${decision.supplyLimited ? ", active" : ""}`;
			const learned = participants[index].learnedPower?.[participants[index].phases];
			const learnedNote = learned ? `, learned power ${JSON.stringify(learned)} (A: W)` : "";
			this.log.debug(
				`ChargeManager charger ${this.wallboxLabel(iWB)}: surplus ${Math.round(decision.availablePower)} W → optimal ${decision.optimalCurrent ?? 0} A, ramp ${decision.nextState.currentAmp} A, action=${decision.action} (${decision.reason}), car=${carState}${limitNote}${learnedNote}`,
			);

			// automatic one-/three-phase switching (opt-in, gen3+ only). The decision uses the phase
			// count the allocation just ran with; the current is sized for a switch at once, and the
			// next cycle allocates with the new phase count.
			// without a vehicle there is nothing to switch for - every phase switch wakes the charger
			const info = this.wallboxInfoList[iWB];
			if (info.AutoPhase && info.HardwareMin3 && !isVehicleDisconnected(info.CarState)) {
				const participant = participants[index];
				const inUse = phasesInUse(info.EnabledPhases, info.PhaseSwitchMode, info.ActivePhases);
				// 0 while unknown (psm 0, not charging): the decision then picks the start phase from the surplus
				const plannedPhases = planningPhases(info.PendingPhases, inUse);
				const lastSwitch = info.LastPhaseSwitchMs;
				const phaseDecision = decidePhaseSwitch({
					currentPhases: plannedPhases,
					availablePower: decision.availablePower,
					minimumChargeCurrent: participant.minimumChargeCurrent,
					maximumChargeCurrent: participant.maximumChargeCurrent,
					switchDelay: info.PhaseSwitchDelay,
					upDelayCycles: phaseSwitchDwellCycles(PHASE_SWITCH_UP_DELAY_MS, this.config.cycleTime, info.ForceState),
					// a stop for too little surplus switches down at once, see decisionAfterPhaseSwitch
					downDelayCycles:
						decision.reason === "insufficient-surplus"
							? 0
							: phaseSwitchDwellCycles(PHASE_SWITCH_DOWN_DELAY_MS, this.config.cycleTime, info.ForceState),
					// every switch costs the charger a pause, so none follows before the charger's own
					// minimum time between two switches (mptwt) has passed
					blocked: lastSwitch !== null && now - lastSwitch < info.PhaseToggleWaitMs,
					waitingForStart: info.ForceState !== FORCE_STATE_ON,
				});
				info.PhaseSwitchDelay = phaseDecision.switchDelay;
				// phase-switch control loop: show the current/target phase and the pending dwell counter
				this.log.debug(
					`ChargeManager charger ${this.wallboxLabel(iWB)} phase: ${inUse}p now, target ${phaseDecision.targetPhases}p, dwell ${phaseDecision.switchDelay}`,
				);
				// the automatic decision is tracked internally and drives the charger via Switch_3Phases;
				// it must never overwrite the user's manual Settings.Charge3Phase request
				if (phaseDecision.targetPhases === 1 || phaseDecision.targetPhases === 3) {
					info.ManagedCharge3Phase = phaseDecision.targetPhases === 3;
				}
				// kept until the charger reports it as its fixed mode (psm 0 is converted as well) - the
				// switch itself is only written with an active release
				info.PendingPhases = phaseDecision.targetPhases !== info.EnabledPhases ? phaseDecision.targetPhases : null;
				if (phaseDecision.targetPhases !== plannedPhases) {
					const surplus = Math.round(decision.availablePower);
					// while held off the plan follows the surplus without a dwell and can change every cycle,
					// so only the switch actually written is logged as info (Switch_3Phases)
					this.log.debug(
						info.ForceState === FORCE_STATE_ON
							? `ChargeManager: switching charger ${this.wallboxLabel(iWB)} to ${phaseDecision.targetPhases}-phase charging (surplus ${surplus} W)`
							: `ChargeManager: charger ${this.wallboxLabel(iWB)} will start with ${phaseDecision.targetPhases}-phase charging (surplus ${surplus} W) - the switch waits for the charge release`,
					);
					// the current sent with the switch belongs to the new phase count
					// (an unknown phase count was allocated with the grid phases)
					const carriedAmp = carryCurrentOverPhaseSwitch(
						decision.nextState.currentAmp,
						plannedPhases || info.GridPhases,
						phaseDecision.targetPhases,
						participant.minimumChargeCurrent,
						participant.maximumChargeCurrent,
						decision.availablePower,
					);
					plans[iWB] = { decision: decisionAfterPhaseSwitch(decision, carriedAmp, participant.minimumChargeCurrent), batteryReason: "available" };
				}
			} else {
				info.PendingPhases = null;
			}
		});
		return plans;
	}

	/**
	 * Builds the installation-wide current allocation for the whole fleet.
	 *
	 * Each charger requests the current it would actually draw this cycle - its ChargeNOW current
	 * or the ramped ChargeManager target - but only while a vehicle is connected, so an idle charger
	 * reserves nothing and never starves an actively charging one. {@link limitTotalCurrent} then
	 * caps the summed current to `maxAmpTotal`, serving ChargeNOW before ChargeManager and later
	 * list entries only from what the higher-priority chargers leave over.
	 *
	 * @param chargePlans - Per-charger ChargeManager decisions from {@link planChargeManagerCycle}
	 * @returns One allocation per charger, indexed by its position in `wallBoxList`
	 */
	private planTotalCurrentBudget(chargePlans: (WallboxChargePlan | undefined)[]): TotalCurrentAllocation[] {
		const participants: TotalCurrentParticipant[] = this.config.wallBoxList.map((_, iWB) => {
			const info = this.wallboxInfoList[iWB];
			const hasVehicle = isVehiclePluggedIn(info.CarState);
			if (!hasVehicle) {
				// no vehicle - the charger cannot draw current, so it neither claims budget nor is served
				info.ReclaimDelay = 0;
				return { requestedAmp: 0, minAmp: info.MinAmp, chargeNow: !!info.ChargeNOW };
			}

			// the wish is the current the charger would take unconstrained (ChargeNOW current or ramped CM target)
			let wish = 0;
			let chargeNow = false;
			if (info.ChargeNOW) {
				wish = Math.min(Math.max(info.ChargeCurrent, info.MinAmp), info.MaxAmp);
				chargeNow = true;
			} else if (info.ChargeManager) {
				const decision = chargePlans[iWB]?.decision;
				wish = decision && decision.optimalCurrent !== null && decision.action !== "disable" ? decision.nextState.currentAmp : 0;
			}
			if (wish <= 0) {
				info.ReclaimDelay = 0;
				return { requestedAmp: 0, minAmp: info.MinAmp, chargeNow };
			}

			// measured loop: follow the actual draw. A charger that under-draws (own limit, tapering, derating)
			// has its unused budget reclaimed after a dwell, freeing it for other chargers; SetAmp is last
			// cycle's applied current, MeasuredMaxChargeAmp the current actually drawn under it.
			const { demand, reclaimDelay } = effectiveCurrentDemand({
				commandedAmp: info.SetAmp,
				measuredAmp: info.MeasuredMaxChargeAmp,
				wishAmp: wish,
				minAmp: info.MinAmp,
				maxAmp: info.MaxAmp,
				reclaimDelay: info.ReclaimDelay,
			});
			info.ReclaimDelay = reclaimDelay;
			return { requestedAmp: demand, minAmp: info.MinAmp, chargeNow };
		});
		const allocations = limitTotalCurrent(participants, maxAmpTotal);

		// total-current control loop: one concise line for the whole fleet (requested -> granted per box)
		let used = 0;
		const summary = allocations.map((alloc, iWB) => {
			used += alloc.ampere;
			const req = participants[iWB].requestedAmp;
			if (req <= 0) {
				return `${this.wallboxLabel(iWB)} idle`;
			}
			const tag = participants[iWB].chargeNow ? "NOW" : "CM";
			const state = !alloc.allow ? "off" : alloc.ampere < req ? `${alloc.ampere} A throttled` : `${alloc.ampere} A`;
			return `${this.wallboxLabel(iWB)} ${tag} req ${req}->${state}`;
		});
		this.log.debug(`Total current budget ${maxAmpTotal} A: ${summary.join(" | ")} (used ${used}/${maxAmpTotal} A)`);

		return allocations;
	}

	/**
	 * Applies one planned ChargeManager decision to a single charger.
	 *
	 * The energy situation itself is evaluated fleet-wide in {@link planChargeManagerCycle};
	 * this function only stores the resulting internal state and sends the charger command.
	 *
	 * @async
	 * @param iWB - Index of the charger in the configuration list for which to manage charging.
	 * @param decision - Control decision planned for this charger in the current cycle.
	 * @returns `true` if a charge release was sent to the charger in this call
	 */
	async Charge_Manager(iWB: number, decision: ChargeManagerDecision): Promise<boolean> {
		if (decision.optimalCurrent === null) {
			this.log.warn(`ChargeManager inputs are invalid for charger ${this.wallboxLabel(iWB)}; charging will be disabled`);
			await this.stopChargeManager(`Invalid ChargeManager input`, iWB);
			return false;
		}
		this.wallboxInfoList[iWB].SetOptAmp = decision.optimalCurrent;
		this.log.debug(`Optimal charging current would be: ${this.wallboxInfoList[iWB].SetOptAmp} A`);

		this.wallboxInfoList[iWB].SetAmp = decision.nextState.currentAmp;
		this.wallboxInfoList[iWB].DelayOff = decision.nextState.shutdownDelay;

		this.log.debug(
			`ZielAmpere: ${this.wallboxInfoList[iWB].SetAmp} A; Solar: ${solarPower} W; House: ${houseConsumption} W; Charger: ${this.wallboxInfoList[iWB].ChargePower} W`,
		);

		if (this.config.wallBoxList[iWB].stopWhenCarIdle) {
			const idle = decideIdleRelease({
				releaseActive: this.wallboxInfoList[iWB].ChargingAllowed,
				carState: this.wallboxInfoList[iWB].CarState,
				chargePower: Number(this.wallboxInfoList[iWB].ChargePower),
				controllerAction: decision.action,
				delayCycles: Math.ceil(IDLE_RELEASE_DELAY_MS / this.config.cycleTime),
				state: { idleDelay: this.wallboxInfoList[iWB].IdleReleaseDelay, latched: this.wallboxInfoList[iWB].IdleReleaseLatched },
			});
			this.wallboxInfoList[iWB].IdleReleaseDelay = idle.nextState.idleDelay;
			this.wallboxInfoList[iWB].IdleReleaseLatched = idle.nextState.latched;
			if (idle.withdraw) {
				await this.setChargeState(
					iWB,
					`Vehicle does not draw power despite the charge release - release withdrawn until it is unplugged or the surplus ends`,
				);
				await this.Charge_Config("0", this.wallboxInfoList[iWB].MinAmp, `Vehicle not charging`, iWB);
				return false;
			}
			if (idle.nextState.latched) {
				return false;
			}
		}

		if (decision.action === "enable") {
			await this.setChargeState(iWB, `Charging from PV surplus`);
			return await this.Charge_Config("1", this.wallboxInfoList[iWB].SetAmp, `Charging current: ${this.wallboxInfoList[iWB].SetAmp} A`, iWB);
		} else if (decision.action === "disable") {
			await this.setChargeState(iWB, `Not enough PV surplus`);
			await this.Charge_Config("0", this.wallboxInfoList[iWB].MinAmp, `Insufficient surplus`, iWB);
		} else {
			// ramping towards the start current, or waiting out the shutdown delay - nothing is sent
			const hold = describeHold(decision.optimalCurrent, this.chargeManagerMinimum(iWB), this.wallboxInfoList[iWB].Reported.alw === 1);
			await this.setChargeState(
				iWB,
				hold === "not-enough"
					? `Not enough PV surplus`
					: hold === "charging"
						? `Charging from PV surplus`
						: `Ramping up from PV surplus to the ${resolveStartChargeCurrent(this.chargeManagerMinimum(iWB), this.wallboxInfoList[iWB].MaxAmp)} A needed to start`,
			);
		}
		return false;
	} // END Charge_Manager

	/**
	 * Checks whether a given input value is considered "empty-like".
	 *
	 * @param inputVar - The variable to check for emptiness.
	 * @returns `true` if the input is undefined, null, or contains only
	 *                    whitespace, quotes, or empty structural characters (`[]`, `{}`), otherwise `false`.
	 * @description
	 * This function evaluates whether an input is effectively empty by:
	 * - Ignoring whitespace, quotes (`"` and `'`), and empty object/array brackets.
	 * - Returning `true` if the cleaned string representation is empty.
	 * @example
	 * isLikeEmpty(null);               // → true
	 * isLikeEmpty("   ");              // → true
	 * isLikeEmpty("{}");               // → true
	 * isLikeEmpty("[  ]");             // → true
	 * isLikeEmpty("non-empty text");   // → false
	 */
	isLikeEmpty(inputVar: unknown): boolean {
		if (inputVar === undefined || inputVar === null) {
			return true;
		}
		const sTemp = JSON.stringify(inputVar)
			.replace(/\s+/g, "") // remove all white spaces
			.replace(/"+/g, "") // remove all double quotes
			.replace(/'+/g, "") // remove all single quotes
			.replace(/\[+/g, "") // remove all [
			.replace(/\]+/g, "") // remove all ]
			.replace(/\{+/g, "") // remove all {
			.replace(/\}+/g, ""); // remove all }
		return sTemp === "";
	}
} // END Class

/*****************************************************************************************/
if (require.main !== module) {
	// Export the constructor in compact mode
	module.exports = (options: Partial<utils.AdapterOptions> | undefined) => new go_e_charger(options);
} else {
	// otherwise start the instance directly
	(() => new go_e_charger())();
}
