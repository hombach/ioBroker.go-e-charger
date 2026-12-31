import { DIAGNOSTIC_V2_KEYS, DIAGNOSTIC_V2_ONLY_KEYS, LIVE_DIAGNOSTIC_STATES } from "./datapoints";

export const MIN_CHARGE_CURRENT = 6;
export const MAX_CHARGE_CURRENT = 32;
export const START_CHARGE_CURRENT = 10;
export const SHUTDOWN_DELAY_CYCLES = 12;
export const DEFAULT_RESERVE_POWER = 100;
export const DEFAULT_MAXIMUM_BATTERY_BONUS = 2000;
/** Nominal voltage per phase used to convert between charging current and power */
export const PHASE_VOLTAGE = 230;
/** Number of consecutive cycles a phase-switch condition must hold before the phase is actually switched */
export const PHASE_SWITCH_DELAY_CYCLES = 12;
/** How long more surplus must hold before switching up to three phases */
export const PHASE_SWITCH_UP_DELAY_MS = 60 * 1000;
/** How long a lower surplus must hold before switching down to one phase */
export const PHASE_SWITCH_DOWN_DELAY_MS = 3 * 60 * 1000;
/**
 * How far above the three-phase minimum the surplus must reach before switching up, as a factor
 * of that minimum. This is the width of the phase hysteresis band and the tuning knob for it:
 * raise it if the installation still switches back and forth on partly cloudy days.
 */
export const PHASE_SWITCH_HYSTERESIS = 1.25;

/** Per-wallbox configuration and optional hardware caps used to resolve its current limits. */
export interface WallboxLimitInput {
	/** Installation-wide maximum current (maxChargeCurrent); caps every wallbox */
	installationMaxCurrent: number;
	/** User-configured maximum current for this wallbox; 0 (or invalid) means no per-box limit */
	configuredMaxCurrent: number;
	/** User-configured minimum current for this wallbox; 0 (or invalid) means the technical floor */
	configuredMinCurrent: number;
	/** Maximum current the charger hardware accepts, or null when unknown */
	hardwareMaxCurrent: number | null;
	/** Minimum current the charger hardware accepts, or null when unknown */
	hardwareMinCurrent: number | null;
}

/** Effective per-wallbox current limits, both integers within [MIN_CHARGE_CURRENT, MAX_CHARGE_CURRENT]. */
export interface WallboxCurrentLimits {
	/** Lowest current that may be assigned to this wallbox */
	minCurrent: number;
	/** Highest current that may be assigned to this wallbox */
	maxCurrent: number;
}

/**
 * Resolves the effective minimum and maximum charging current for a single wallbox.
 *
 * The maximum is the tightest of the installation limit, the user-configured per-box
 * maximum and the hardware capability; the minimum is the highest of the technical floor,
 * the user-configured per-box minimum and the hardware minimum. A value of 0 (or any
 * non-positive / non-finite value) for a configured or hardware bound means "not set" and
 * is ignored. The minimum can never exceed the resolved maximum, and both results are
 * clamped to the globally supported [MIN_CHARGE_CURRENT, MAX_CHARGE_CURRENT] range.
 *
 * @param input Installation limit, user configuration and optional hardware caps
 * @returns The effective per-wallbox current limits
 */
export function resolveWallboxCurrentLimits(input: WallboxLimitInput): WallboxCurrentLimits {
	const isUsable = (value: number | null): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

	const installationMax =
		Number.isFinite(input.installationMaxCurrent) && input.installationMaxCurrent > 0 ? Math.floor(input.installationMaxCurrent) : MAX_CHARGE_CURRENT;

	const maxCandidates = [installationMax];
	if (isUsable(input.configuredMaxCurrent)) {
		maxCandidates.push(Math.floor(input.configuredMaxCurrent));
	}
	if (isUsable(input.hardwareMaxCurrent)) {
		maxCandidates.push(Math.floor(input.hardwareMaxCurrent));
	}
	const maxCurrent = Math.min(MAX_CHARGE_CURRENT, Math.max(MIN_CHARGE_CURRENT, Math.min(...maxCandidates)));

	const minCandidates = [MIN_CHARGE_CURRENT];
	if (isUsable(input.configuredMinCurrent)) {
		minCandidates.push(Math.floor(input.configuredMinCurrent));
	}
	if (isUsable(input.hardwareMinCurrent)) {
		minCandidates.push(Math.floor(input.hardwareMinCurrent));
	}
	// the minimum can never exceed the resolved maximum
	const minCurrent = Math.min(maxCurrent, Math.max(...minCandidates));

	return { minCurrent, maxCurrent };
}

/** Supported ways of incorporating a home battery into surplus charging. */
export type BatteryMode = "disabled" | "minimumSoc" | "priority";

/** Input used to decide whether the configured battery permits EV charging. */
export interface BatteryAvailabilityInput {
	/** Configured home-battery mode */
	mode: BatteryMode;
	/** Untrusted SOC state value */
	batterySoc: unknown;
	/** Untrusted minimum SOC state value */
	minimumBatterySoc: unknown;
	/** Age of the SOC state in milliseconds */
	batterySocAgeMs: number | null;
	/** Maximum accepted SOC age in seconds; zero disables the age check */
	maximumAgeSeconds: number;
	/** Configured SOC stop hysteresis */
	hysteresis: number;
	/** Whether the battery permitted charging in the previous cycle */
	wasReady: boolean;
}

/** Stable explanation for a battery availability decision. */
export type BatteryAvailabilityReason = "available" | "below-minimum" | "disabled" | "invalid" | "stale";

/** Validated battery state used by the ChargeManager. */
export interface BatteryAvailabilityDecision {
	/** Whether surplus charging may continue */
	ready: boolean;
	/** Explanation for the battery decision */
	reason: BatteryAvailabilityReason;
	/** Validated SOC, or null when unavailable or disabled */
	batterySoc: number | null;
}

/** Inputs used by the current surplus calculation. */
export interface ChargeCalculationInput {
	/** Current PV generation in watts */
	solarPower: number;
	/** Current household consumption in watts */
	houseConsumption: number;
	/** Current charger consumption in watts */
	chargerPower: number;
	/** Whether charger consumption is already part of household consumption */
	subtractChargerPower: boolean;
	/** Current home battery state of charge, or null when battery handling is disabled */
	batterySoc: number | null;
	/** Minimum home battery state of charge */
	minBatterySoc: number;
	/** Home-battery handling strategy */
	batteryMode: BatteryMode;
	/** Power kept as a grid reserve in watts */
	reservePower: number;
	/** Maximum power released by the priority battery curve in watts */
	maximumBatteryBonus: number;
	/**
	 * Learned supply limit in watts (see {@link updateSupplyLimit}); caps the surplus at the limit
	 * minus the rest of the house load and the reserve. `null`, absent or not finite: no limit
	 */
	supplyLimit?: number | null;
	/** Highest current the ChargeManager may assign */
	maximumChargeCurrent: number;
	/** Number of active charging phases */
	phases: number;
	/**
	 * Charging power the connected vehicle drew per phase count and current (see
	 * {@link learnChargePower}); replaces 230 V x A where known. `null` or absent: 230 V x A
	 */
	learnedPower?: LearnedChargePower | null;
}

/** Internal state carried between ChargeManager control cycles. */
export interface ChargeManagerState {
	/** Current ramped charging-current target */
	currentAmp: number;
	/** Number of consecutive cycles below the minimum charging current */
	shutdownDelay: number;
}

/** Inputs required for one deterministic ChargeManager control decision. */
export interface ChargeManagerControllerInput extends ChargeCalculationInput {
	/** Current below which the shutdown delay advances */
	minimumChargeCurrent: number;
	/** Internal state from the previous control cycle */
	state: ChargeManagerState;
	/** The charger reports the charge release (`alw` 1), so the charge is running or about to */
	released?: boolean;
}

/** Transport action requested by the ChargeManager controller. */
export type ChargeManagerAction = "enable" | "disable" | "hold";

/** Stable explanation for a ChargeManager control decision. */
export type ChargeManagerReason = "charging-current" | "hysteresis" | "insufficient-surplus" | "invalid-input" | "shutdown-delay";

/** Result of one deterministic ChargeManager control cycle. */
export interface ChargeManagerDecision {
	/** Charger transport action; `hold` sends no command */
	action: ChargeManagerAction;
	/** Explanation for the selected action */
	reason: ChargeManagerReason;
	/** Newly calculated current before applying the one-ampere ramp */
	optimalCurrent: number | null;
	/** Internal state to retain for the next control cycle */
	nextState: ChargeManagerState;
	/** Only present (`true`) when the learned supply limit, not the surplus, set the target */
	supplyLimited?: boolean;
}

/** One validated go-e API command. */
export interface ChargerCommand {
	/** go-e API parameter */
	parameter: "alw" | "amp" | "amx";
	/** Numeric go-e API parameter value */
	value: number;
}

/**
 * Validates battery data and applies the configured minimum-SOC hysteresis.
 *
 * The hysteresis only widens the range in which an already running controller
 * keeps charging, so a battery hovering around its minimum SOC does not toggle
 * the charge release every cycle.
 *
 * @param input Battery configuration, measurement, and previous readiness
 * @returns Whether EV surplus charging may proceed
 */
export function evaluateBatteryAvailability(input: BatteryAvailabilityInput): BatteryAvailabilityDecision {
	if (input.mode === "disabled") {
		return { ready: true, reason: "disabled", batterySoc: null };
	}
	if (
		typeof input.batterySoc !== "number" ||
		!Number.isFinite(input.batterySoc) ||
		input.batterySoc < 0 ||
		input.batterySoc > 100 ||
		typeof input.minimumBatterySoc !== "number" ||
		!Number.isFinite(input.minimumBatterySoc) ||
		input.minimumBatterySoc < 0 ||
		input.minimumBatterySoc > 100
	) {
		return { ready: false, reason: "invalid", batterySoc: null };
	}
	if (
		input.maximumAgeSeconds > 0 &&
		(input.batterySocAgeMs === null ||
			!Number.isFinite(input.batterySocAgeMs) ||
			input.batterySocAgeMs < 0 ||
			input.batterySocAgeMs > input.maximumAgeSeconds * 1000)
	) {
		return { ready: false, reason: "stale", batterySoc: input.batterySoc };
	}

	const stopThreshold = Math.max(0, input.minimumBatterySoc - input.hysteresis);
	const ready = input.wasReady ? input.batterySoc >= stopThreshold : input.batterySoc >= input.minimumBatterySoc;
	return {
		ready,
		reason: ready ? "available" : "below-minimum",
		batterySoc: input.batterySoc,
	};
}

/**
 * Calculates the PV surplus power in watts that may be used for charging, independent of the
 * phase count. This is the numerator behind {@link calculateOptimalChargeCurrent} and is also
 * used to decide one-/three-phase switching, where the power - not the current - is the signal.
 *
 * @param input Current energy-management inputs without the per-wallbox current and phase count
 * @returns The available surplus power in watts, or `null` if an input is invalid
 */
export function calculateAvailableSurplusPower(input: FleetSurplusInput): number | null {
	const numericInputs = [input.solarPower, input.houseConsumption, input.chargerPower, input.reservePower, input.maximumBatteryBonus];
	if (!numericInputs.every(value => Number.isFinite(value)) || input.reservePower < 0 || input.maximumBatteryBonus < 0) {
		return null;
	}
	// a disabled home battery contributes nothing, so its SOC is allowed to be absent
	if (
		input.batteryMode !== "disabled" &&
		(input.batterySoc === null ||
			!Number.isFinite(input.batterySoc) ||
			input.batterySoc < 0 ||
			input.batterySoc > 100 ||
			!Number.isFinite(input.minBatterySoc) ||
			input.minBatterySoc < 0 ||
			input.minBatterySoc > 100)
	) {
		return null;
	}

	// only the priority mode releases battery power to the EV; the bonus never turns negative
	// below the minimum SOC, that range is handled by evaluateBatteryAvailability instead
	const batteryOffset =
		input.batteryMode === "priority" && input.batterySoc !== null && input.minBatterySoc < 100
			? Math.max(0, (input.maximumBatteryBonus / (100 - input.minBatterySoc)) * (input.batterySoc - input.minBatterySoc))
			: 0;
	const surplus = input.solarPower - input.houseConsumption + (input.subtractChargerPower ? input.chargerPower : 0) - input.reservePower + batteryOffset;
	if (typeof input.supplyLimit !== "number" || !Number.isFinite(input.supplyLimit)) {
		return surplus;
	}
	// the learned supply limit covers the whole house; the rest of the house load is served first
	const otherLoad = input.subtractChargerPower ? input.houseConsumption - input.chargerPower : input.houseConsumption;
	return Math.min(surplus, input.supplyLimit - otherLoad - input.reservePower);
}

/**
 * Whether the learned supply limit, not the surplus formula, sets the available power.
 *
 * @param input Current energy-management inputs including the supply limit
 * @returns `true` only when both values are valid and the limit is the lower one
 */
export function isSupplyLimited(input: FleetSurplusInput): boolean {
	const limited = calculateAvailableSurplusPower(input);
	const unlimited = calculateAvailableSurplusPower({ ...input, supplyLimit: null });
	return limited !== null && unlimited !== null && limited < unlimited;
}

/**
 * Calculates the optimal charging current and keeps the internal controller
 * target within its valid range. A target of 0 A means that charging should be
 * disabled; it must never be sent to the charger as a current setting.
 *
 * @param input Current energy-management inputs
 * @returns A target between 0 and the configured maximum, or `null` if an input is invalid
 */
export function calculateOptimalChargeCurrent(input: ChargeCalculationInput): number | null {
	if (
		!Number.isFinite(input.phases) ||
		!Number.isFinite(input.maximumChargeCurrent) ||
		(input.phases !== 1 && input.phases !== 3) ||
		!Number.isInteger(input.maximumChargeCurrent) ||
		// a per-wallbox limit may legitimately sit below the 10 A start current, e.g. an 8 A
		// coded cable, so only the technical floor makes a maximum invalid
		input.maximumChargeCurrent < MIN_CHARGE_CURRENT ||
		input.maximumChargeCurrent > MAX_CHARGE_CURRENT
	) {
		return null;
	}
	const availablePower = calculateAvailableSurplusPower(input);
	if (availablePower === null) {
		return null;
	}
	const calculatedCurrent = Math.floor(availablePower / PHASE_VOLTAGE / input.phases);
	if (!input.learnedPower?.[input.phases]) {
		return Math.max(0, Math.min(calculatedCurrent, input.maximumChargeCurrent));
	}
	// with a learned power the highest current whose power fits; a vehicle with a low power factor
	// at low current draws far less than 230 V x A (Zoe, three phases 8 A: 4.1 kW instead of 5.5 kW)
	for (let amps = input.maximumChargeCurrent; amps >= MIN_CHARGE_CURRENT; amps--) {
		if (chargePowerAt(amps, input.phases, input.learnedPower) <= availablePower) {
			return amps;
		}
	}
	return Math.max(0, Math.min(calculatedCurrent, MIN_CHARGE_CURRENT - 1));
}

/**
 * The current the ramp has to reach before the charge release is given.
 *
 * Charging starts at {@link START_CHARGE_CURRENT} to keep the release from flapping around the
 * technical minimum, but a wallbox capped below that can never reach it - such a wallbox starts at
 * its own maximum instead.
 *
 * @param minimum Lowest current the ChargeManager may assign to this wallbox
 * @param maximum Highest current the ChargeManager may assign to this wallbox
 * @returns The current at which charging is released
 */
export function resolveStartChargeCurrent(minimum: number, maximum: number): number {
	return Math.min(Math.max(START_CHARGE_CURRENT, minimum), maximum);
}

/**
 * What the ChargeManager is doing while it holds the charger as it is (`hold`), for the charge state.
 *
 * "Ramping up" only applies when the surplus would carry at least the minimum current; otherwise
 * the ramp never reaches the start and the state would flip between "ramping up at 0 A" and
 * "not enough PV surplus" every two minutes all night.
 *
 * @param optimalCurrent Current the surplus would carry
 * @param minimumCurrent Lowest current the ChargeManager may assign to this wallbox
 * @param released Whether the charger reports an active charge release
 * @returns `charging` for a running charge, `ramping` towards the start current, or `not-enough`
 */
export function describeHold(optimalCurrent: number, minimumCurrent: number, released: boolean): "charging" | "ramping" | "not-enough" {
	if (!Number.isFinite(optimalCurrent) || !Number.isFinite(minimumCurrent) || optimalCurrent < minimumCurrent) {
		return "not-enough";
	}
	return released ? "charging" : "ramping";
}

/**
 * Ampere gap the newly calculated target must have from the current one before the charging
 * current follows it. A one-ampere gap is what a passing cloud produces, and following it makes
 * the charger hunt around the target instead of tracking it.
 */
export const CURRENT_DEADBAND = 2;

/**
 * Moves the internal target current by at most one ampere per control cycle, and only once the
 * newly calculated target is at least {@link CURRENT_DEADBAND} amperes away.
 *
 * The ends of the usable range are followed exactly regardless of the deadband, or the deadband
 * would make them unreachable: stopping (0 A), ramping up to a raised minimum or to the start
 * current, and the configured maximum. Inside the range a one-ampere target change is ignored, so
 * the charger settles instead of stepping back and forth every cycle.
 *
 * Known limit: while the target oscillates between the maximum and one ampere below it, the
 * current ratchets up to the maximum and stays there. Capping that would cost the top ampere of
 * every charge, which is the worse trade.
 *
 * @param current Previous internal target
 * @param target Newly calculated target
 * @param maximum Maximum current allowed by the ChargeManager
 * @param minimum Minimum current allowed by the ChargeManager
 * @param followDown Follow a downward gap of one ampere as well - set while the learned supply
 *        limit sets the target, because the ampere the deadband keeps is drawn from the grid there
 * @param followUp Follow an upward gap of one ampere as well - set when the power of the next step
 *        was measured, so the target is no estimate and the step fits the surplus as a whole
 * @returns A finite target between 0 and the configured maximum
 */
export function stepChargeCurrent(
	current: number,
	target: number,
	maximum = MAX_CHARGE_CURRENT,
	minimum = MIN_CHARGE_CURRENT,
	followDown = false,
	followUp = false,
): number {
	const safeMaximum = Number.isInteger(maximum) && maximum >= MIN_CHARGE_CURRENT && maximum <= MAX_CHARGE_CURRENT ? maximum : MAX_CHARGE_CURRENT;
	const safeMinimum = Number.isInteger(minimum) && minimum >= MIN_CHARGE_CURRENT && minimum <= safeMaximum ? minimum : MIN_CHARGE_CURRENT;
	const safeCurrent = Number.isFinite(current) ? Math.max(0, Math.min(Math.trunc(current), safeMaximum)) : 0;
	const safeTarget = Number.isFinite(target) ? Math.max(0, Math.min(Math.trunc(target), safeMaximum)) : 0;

	const gap = safeTarget - safeCurrent;
	if (gap === 0) {
		return safeCurrent;
	}
	// the step onto the start current releases the charge; a target of exactly that current
	// would otherwise leave the ramp one ampere short of it for good
	const start = resolveStartChargeCurrent(safeMinimum, safeMaximum);
	const reachesStart = safeCurrent < start && safeTarget >= start;
	const atRangeEnd = safeTarget <= safeMinimum || safeTarget === safeMaximum || reachesStart;
	if (atRangeEnd || Math.abs(gap) >= CURRENT_DEADBAND || (followDown && gap < 0) || (followUp && gap > 0)) {
		return safeCurrent + Math.sign(gap);
	}
	return safeCurrent;
}

/**
 * Advances the consecutive insufficient-surplus counter and resets it as soon
 * as the minimum charging current is available again.
 *
 * @param current Current internal charging target
 * @param minimum Minimum charger current
 * @param previousDelay Previous insufficient-surplus cycle count
 * @returns Updated consecutive insufficient-surplus cycle count
 */
export function updateShutdownDelay(current: number, minimum: number, previousDelay: number): number {
	if (!Number.isFinite(current) || !Number.isFinite(minimum) || current >= minimum) {
		return 0;
	}
	const safePreviousDelay = Number.isFinite(previousDelay) ? Math.max(0, Math.trunc(previousDelay)) : 0;
	return safePreviousDelay + 1;
}

/**
 * Produces the complete ChargeManager decision for one control cycle without
 * reading ioBroker states or sending charger commands.
 *
 * The function intentionally preserves the existing controller behavior:
 * current changes by at most 1 A per cycle, charging starts at 10 A, and an
 * insufficient-surplus shutdown happens after 12 completed delay cycles. Once the charger
 * reports the release, every current from the minimum up is written.
 *
 * @param input Current measurements and previous controller state
 * @returns Requested transport action and state for the next cycle
 */
export function decideChargeManager(input: ChargeManagerControllerInput): ChargeManagerDecision {
	const optimalCurrent = calculateOptimalChargeCurrent(input);
	if (
		optimalCurrent === null ||
		!Number.isInteger(input.minimumChargeCurrent) ||
		input.minimumChargeCurrent < MIN_CHARGE_CURRENT ||
		input.minimumChargeCurrent > input.maximumChargeCurrent
	) {
		return {
			action: "disable",
			reason: "invalid-input",
			optimalCurrent: null,
			nextState: { currentAmp: 0, shutdownDelay: 0 },
		};
	}

	const supplyLimited = isSupplyLimited(input);
	const tagged = (decision: ChargeManagerDecision): ChargeManagerDecision => (supplyLimited ? { ...decision, supplyLimited: true } : decision);
	// a measured next step needs no deadband: the way back down stays two amperes wide, so it cannot hunt
	const nextStepMeasured = Number.isFinite(input.learnedPower?.[input.phases]?.[input.state.currentAmp + 1]);
	const currentAmp = stepChargeCurrent(
		input.state.currentAmp,
		optimalCurrent,
		input.maximumChargeCurrent,
		input.minimumChargeCurrent,
		supplyLimited,
		nextStepMeasured,
	);
	const startChargeCurrent = resolveStartChargeCurrent(input.minimumChargeCurrent, input.maximumChargeCurrent);
	// while ramping up to a raised minimum current the target is briefly below the minimum;
	// do not count that as an insufficient-surplus cycle
	const isRampingToRaisedMinimum =
		input.minimumChargeCurrent > START_CHARGE_CURRENT && optimalCurrent >= input.minimumChargeCurrent && currentAmp < input.minimumChargeCurrent;
	let shutdownDelay = isRampingToRaisedMinimum ? 0 : updateShutdownDelay(currentAmp, input.minimumChargeCurrent, input.state.shutdownDelay);

	// the start current only guards the release; with the start as the floor a running charge kept
	// the current written last while the ramp went down to the minimum (2026-09-26 17:50)
	if (currentAmp >= (input.released === true ? input.minimumChargeCurrent : startChargeCurrent)) {
		return tagged({
			action: "enable",
			reason: "charging-current",
			optimalCurrent,
			nextState: { currentAmp, shutdownDelay },
		});
	}

	if (currentAmp < input.minimumChargeCurrent) {
		if (shutdownDelay > SHUTDOWN_DELAY_CYCLES) {
			shutdownDelay = 0;
			return tagged({
				action: "disable",
				reason: "insufficient-surplus",
				optimalCurrent,
				nextState: { currentAmp, shutdownDelay },
			});
		}

		return tagged({
			action: "hold",
			reason: "shutdown-delay",
			optimalCurrent,
			nextState: { currentAmp, shutdownDelay },
		});
	}

	return tagged({
		action: "hold",
		reason: "hysteresis",
		optimalCurrent,
		nextState: { currentAmp, shutdownDelay },
	});
}

/** Default grid import in watts above which the house counts as drawing from the grid while charging (admin `supplyLimitImportThreshold`) */
export const DEFAULT_SUPPLY_LIMIT_IMPORT_THRESHOLD = 150;
/** Default minutes the grid import has to persist before a first supply limit is learned (admin `supplyLimitImportMinutes`) */
export const DEFAULT_SUPPLY_LIMIT_IMPORT_MINUTES = 2;
/** Default watts per minute the learned supply limit rises while no grid import is seen (admin `supplyLimitRelaxRate`) */
export const DEFAULT_SUPPLY_LIMIT_RELAX_RATE = 250;
/**
 * Accepted ranges [minimum, maximum] of the supply limit settings, the same as in the admin UI. A
 * threshold below 50 W would follow the control deviation of the inverter, a relax rate of 0 would
 * never drop a limit.
 */
export const SUPPLY_LIMIT_RANGES = {
	importThreshold: [50, 2000],
	importMinutes: [0, 30],
	relaxRate: [10, 5000],
} as const satisfies Record<keyof SupplyLimitOptions, readonly [number, number]>;

/**
 * Consecutive cycles above the import threshold before an existing supply limit is lowered, and
 * the minimum before a first one is learned. Known limit: fixed; one cycle would follow a single
 * outlier of the grid meter.
 */
export const SUPPLY_LIMIT_IMPORT_CYCLES = 2;

/** User settings of the supply limit, validated at adapter start. */
export interface SupplyLimitOptions {
	/** Grid import in watts above which the house counts as drawing from the grid; an import of exactly this value does not count */
	importThreshold: number;
	/** Minutes the grid import has to persist before a first limit is learned */
	importMinutes: number;
	/** Watts per minute the limit rises while no grid import is seen */
	relaxRate: number;
}

/** Supply limit carried between ChargeManager cycles. */
export interface SupplyLimitState {
	/** Highest total house draw in watts the installation delivered without the grid; `null` without a limit */
	limit: number | null;
	/** Consecutive cycles with grid import above the threshold while the ChargeManager wallboxes drew power */
	importCycles: number;
}

/** Measurements and settings for one {@link updateSupplyLimit} step. */
export interface SupplyLimitInput extends SupplyLimitOptions {
	/** Grid power in watts, import positive; `null` or anything but a finite number counts as no import */
	gridImport: unknown;
	/** Current household consumption in watts */
	houseConsumption: number;
	/** Summed consumption of the wallboxes run by the ChargeManager in watts */
	chargerPower: number;
	/** Whether the wallbox consumption is already part of the household consumption */
	subtractChargerPower: boolean;
	/** Grid reserve power in watts */
	reservePower: number;
	/** Most power the ChargeManager wallboxes can draw together in watts, see {@link supplyLimitReleasePower} */
	maximumFleetPower: number;
	/** Control cycle time in milliseconds */
	cycleTimeMs: number;
}

/** Result of one {@link updateSupplyLimit} step. */
export interface SupplyLimitUpdate {
	/** State for the next cycle */
	state: SupplyLimitState;
	/** `created` when a limit appears, `released` when it is dropped, otherwise `null` */
	event: "created" | "released" | null;
}

/**
 * Learns how much power the installation delivers without the grid and relaxes that limit again.
 *
 * The ChargeManager surplus (PV − house + battery bonus) can exceed what the installation delivers:
 * a hybrid inverter caps PV and battery together (a GoodWe GW10KN-ET at about 9 kW AC), the battery
 * has a discharge limit, or it is empty. The difference then comes from the grid. When the import
 * stays above `importThreshold` while the ChargeManager wallboxes draw power, for `importMinutes`
 * before a first limit and {@link SUPPLY_LIMIT_IMPORT_CYCLES} cycles for a lower one, the total house
 * draw minus the import is taken as the limit. The minutes keep a hybrid inverter that needs a while
 * to follow a car start from teaching a limit the installation could carry. Without import the limit
 * rises by `relaxRate` per minute, and it is dropped once it no longer caps `maximumFleetPower`.
 *
 * @param previous State from the previous cycle
 * @param input Measurements and settings of this cycle
 * @returns The state for the next cycle and whether a limit appeared or was dropped
 */
export function updateSupplyLimit(previous: SupplyLimitState, input: SupplyLimitInput): SupplyLimitUpdate {
	const gridImport = typeof input.gridImport === "number" && Number.isFinite(input.gridImport) ? input.gridImport : null;
	const measured = Number.isFinite(input.houseConsumption) && Number.isFinite(input.chargerPower);
	const totalDraw = input.subtractChargerPower ? input.houseConsumption : input.houseConsumption + input.chargerPower;
	const importing = measured && gridImport !== null && gridImport > input.importThreshold && input.chargerPower > 0;
	const previousCycles = Number.isFinite(previous.importCycles) ? Math.max(0, Math.trunc(previous.importCycles)) : 0;
	const importCycles = importing ? previousCycles + 1 : 0;
	const cycleTimeMs = Number.isFinite(input.cycleTimeMs) && input.cycleTimeMs > 0 ? input.cycleTimeMs : 0;
	const neededCycles =
		previous.limit === null && cycleTimeMs > 0
			? Math.max(SUPPLY_LIMIT_IMPORT_CYCLES, Math.ceil((input.importMinutes * 60000) / cycleTimeMs))
			: SUPPLY_LIMIT_IMPORT_CYCLES;

	if (importing && importCycles >= neededCycles) {
		// a consumption value below the import (sensor mismatch) must not teach a negative limit
		return { state: { limit: Math.max(0, totalDraw - gridImport), importCycles: 0 }, event: previous.limit === null ? "created" : null };
	}
	if (previous.limit === null || importCycles > 0) {
		// no limit yet, or the import has not lasted long enough: neither learn nor relax
		return { state: { limit: previous.limit, importCycles }, event: null };
	}

	const limit = previous.limit + (input.relaxRate * cycleTimeMs) / 60000;
	const otherLoad = totalDraw - input.chargerPower;
	if (measured && Number.isFinite(input.maximumFleetPower) && limit - otherLoad - input.reservePower >= input.maximumFleetPower) {
		return { state: { limit: null, importCycles: 0 }, event: "released" };
	}
	return { state: { limit, importCycles: 0 }, event: null };
}

/**
 * Most power the ChargeManager wallboxes can draw together, for releasing the supply limit: their
 * maximum currents on three phases, capped by the installation current budget. A limit above this
 * no longer caps anything.
 *
 * @param maximumCurrents Highest current of each ChargeManager wallbox in amps
 * @param maxAmpTotal Installation current budget in amps; 0 or invalid means no budget
 * @returns Power in watts
 */
export function supplyLimitReleasePower(maximumCurrents: number[], maxAmpTotal: number): number {
	const fleetAmp = maximumCurrents.reduce((sum, ampere) => sum + (Number.isFinite(ampere) && ampere > 0 ? ampere : 0), 0);
	const budgetAmp = Number.isFinite(maxAmpTotal) && maxAmpTotal > 0 ? maxAmpTotal : Number.POSITIVE_INFINITY;
	return Math.min(fleetAmp, budgetAmp) * PHASE_VOLTAGE * 3;
}

/** One wallbox taking part in the shared surplus allocation. */
export interface FleetParticipant {
	/** Number of active charging phases */
	phases: number;
	/** Lowest current the ChargeManager may assign to this wallbox */
	minimumChargeCurrent: number;
	/** Highest current the ChargeManager may assign to this wallbox */
	maximumChargeCurrent: number;
	/** Internal controller state from the previous cycle */
	state: ChargeManagerState;
	/**
	 * Whether this wallbox can actually consume power right now (a vehicle is connected).
	 * A wallbox without a vehicle still gets its regular decision but reserves nothing,
	 * so it never starves a wallbox that has a car waiting.
	 */
	claimsPower: boolean;
	/** The charger reports the charge release (`alw` 1) */
	released?: boolean;
	/** Learned charging power of the vehicle at this wallbox, see {@link ChargeCalculationInput.learnedPower} */
	learnedPower?: LearnedChargePower | null;
}

/** Shared measurements for one fleet-wide ChargeManager cycle; the per-wallbox parts live in {@link FleetParticipant}. */
export type FleetSurplusInput = Omit<ChargeCalculationInput, "maximumChargeCurrent" | "phases" | "learnedPower">;

/** A per-wallbox {@link ChargeManagerDecision} plus the raw surplus power it was offered, for the phase-switch decision. */
export interface FleetChargeDecision extends ChargeManagerDecision {
	/** PV surplus power in watts available to this wallbox at its current phase count (0 when the inputs are invalid) */
	availablePower: number;
}

/**
 * Splits the available PV surplus across several wallboxes and returns one control
 * decision per wallbox.
 *
 * The surplus is a single shared resource: without coordination every wallbox would
 * calculate its target from the full surplus and they would collectively draw far more
 * than is available. Wallboxes are served in list order, so the first entry has the
 * highest priority and later ones only see what is left over. The power a wallbox is
 * entitled to is reserved even while it is still ramping up, otherwise the next wallbox
 * would claim the same watts for one cycle and both would overshoot.
 *
 * `chargerPower` in `shared` must be the summed consumption of all coordinated wallboxes,
 * so that `subtractChargerPower` adds the whole fleet back to the household consumption.
 *
 * A single participant receives exactly the result of {@link decideChargeManager}.
 *
 * @param shared Measurements and configuration common to every wallbox
 * @param participants Wallboxes to serve, highest priority first
 * @returns One decision per participant, in the same order
 */
export function decideChargeManagerFleet(shared: FleetSurplusInput, participants: FleetParticipant[]): FleetChargeDecision[] {
	let claimedPower = 0;

	return participants.map(participant => {
		// later wallboxes only see the surplus the earlier ones did not claim
		const surplus: FleetSurplusInput = {
			...shared,
			solarPower: shared.solarPower - claimedPower,
			// the supply limit is shared the same way: later wallboxes only get what the earlier ones left
			...(typeof shared.supplyLimit === "number" ? { supplyLimit: shared.supplyLimit - claimedPower } : {}),
		};
		const decision = decideChargeManager({
			...surplus,
			maximumChargeCurrent: participant.maximumChargeCurrent,
			minimumChargeCurrent: participant.minimumChargeCurrent,
			phases: participant.phases,
			state: participant.state,
			released: participant.released,
			learnedPower: participant.learnedPower,
		});
		// the raw surplus power offered to this wallbox drives its one-/three-phase decision
		const availablePower = calculateAvailableSurplusPower(surplus) ?? 0;

		if (participant.claimsPower) {
			// reserve the larger of what this wallbox wants and what it still draws while ramping down
			const reservedCurrent = Math.max(decision.optimalCurrent ?? 0, decision.nextState.currentAmp);
			claimedPower += chargePowerAt(reservedCurrent, participant.phases, participant.learnedPower);
		}

		return { ...decision, availablePower };
	});
}

/** Input for the automatic one-/three-phase switching decision of a single wallbox. */
export interface PhaseSwitchInput {
	/** Number of phases the wallbox is charging with right now (1 or 3, 0 if unknown - see {@link phasesInUse}) */
	currentPhases: number;
	/** PV surplus power available to this wallbox in watts, independent of the phase count */
	availablePower: number;
	/** Lowest current the ChargeManager may assign to this wallbox */
	minimumChargeCurrent: number;
	/** Highest current the ChargeManager may assign to this wallbox */
	maximumChargeCurrent: number;
	/** Consecutive cycles the pending switch condition has already held */
	switchDelay: number;
	/** Cycles the condition must hold before switching up (default {@link PHASE_SWITCH_DELAY_CYCLES}) */
	upDelayCycles?: number;
	/** Cycles the condition must hold before switching down (default {@link PHASE_SWITCH_DELAY_CYCLES}) */
	downDelayCycles?: number;
	/** No switch at all, e.g. while the charger's own wait after the last switch is still running */
	blocked?: boolean;
	/** The charger is not charging yet, so the ramp must reach the start current before it does */
	waitingForStart?: boolean;
}

/** Result of the automatic phase-switching decision. */
export interface PhaseSwitchDecision {
	/** Phase count the wallbox should charge with (1 or 3); equals the current count until the dwell time elapsed */
	targetPhases: number;
	/** Updated consecutive-cycle counter for the pending switch (0 when no switch is pending) */
	switchDelay: number;
}

/**
 * Decides whether a wallbox should switch between one-phase and three-phase charging.
 *
 * Three-phase charging raises both the floor (it needs at least `minimumChargeCurrent`
 * on every phase) and the ceiling, so the decision is driven by the surplus power:
 * switch up to three phases once one-phase charging is saturated, and back down once the
 * surplus can no longer sustain the three-phase minimum. The gap between those two
 * thresholds plus a dwell time of {@link PHASE_SWITCH_DELAY_CYCLES} cycles keeps a wallbox
 * from flapping between phase modes, which would interrupt charging each time.
 *
 * The up threshold is floored at the three-phase minimum times {@link PHASE_SWITCH_HYSTERESIS},
 * never at the bare minimum: flooring it there gives a band of width zero, and the surplus then
 * crosses a single threshold in both directions. That is the case for every wallbox whose
 * maximum is at most three times its minimum - with 8-16 A both thresholds land on 5520 W.
 * The factor also means three-phase charging starts with headroom above its own floor instead
 * of right on it, where the next cloud drops it below again.
 *
 * Switching down also needs enough surplus for one-phase charging at the minimum. Below that,
 * one phase would not charge either: the switch would only cost a pause - and on the go-e it can
 * leave the charger stuck in "min pause duration" until it is restarted (2026-09-22: a switch at
 * 571 W with nothing charging). The controller stops charging instead, and the switch happens
 * once one-phase charging can actually start.
 *
 * Before the charge has started, the floor is the start current instead of the minimum: the ramp
 * releases the charge only there. With the minimum as the floor, a surplus between the three-phase
 * minimum and the three-phase start kept the charger on three phases, where it never started,
 * although one phase could have charged at full current (2026-09-25: 6831 W, 8-16 A). The switch
 * is only planned then, not written (see {@link mayWritePhaseSwitch}), so both directions use the
 * same threshold without a band.
 *
 * With an unknown phase count (0: the charger switches the phases itself, `psm` 0, and is not
 * charging) the start phase follows the surplus at once, with the threshold of a one-phase charge.
 * Treating 0 as one phase forced every such charger to one phase first, and the charger's minimum
 * time between two switches then held a sunny start there for ten minutes.
 *
 * @param input Current phase count, available surplus power and the pending-switch counter
 * @returns The phase count to use next cycle and the updated dwell counter
 */
export function decidePhaseSwitch(input: PhaseSwitchInput): PhaseSwitchDecision {
	if (
		(input.currentPhases !== 0 && input.currentPhases !== 1 && input.currentPhases !== 3) ||
		!Number.isFinite(input.availablePower) ||
		!Number.isFinite(input.minimumChargeCurrent) ||
		!Number.isFinite(input.maximumChargeCurrent)
	) {
		return { targetPhases: input.currentPhases, switchDelay: 0 };
	}

	const floorCurrent = input.waitingForStart ? resolveStartChargeCurrent(input.minimumChargeCurrent, input.maximumChargeCurrent) : input.minimumChargeCurrent;
	const threePhaseMinPower = floorCurrent * 3 * PHASE_VOLTAGE;
	// during a charge the up threshold keeps a real distance from the three-phase minimum, so the
	// band never inverts and never collapses to a single value the surplus crosses in both directions
	const upThreshold = Math.max(
		input.maximumChargeCurrent * PHASE_VOLTAGE,
		input.waitingForStart ? threePhaseMinPower : threePhaseMinPower * PHASE_SWITCH_HYSTERESIS,
	);

	if (input.currentPhases === 0) {
		// no own switch to wait for and nothing to dwell on: so far the charger switched by itself
		return { targetPhases: input.availablePower >= upThreshold ? 3 : 1, switchDelay: 0 };
	}
	if (input.blocked === true) {
		return { targetPhases: input.currentPhases, switchDelay: 0 };
	}

	let targetPhases = input.currentPhases;
	if (input.currentPhases === 1 && input.availablePower >= upThreshold) {
		targetPhases = 3;
	} else if (input.currentPhases === 3 && input.availablePower < threePhaseMinPower && input.availablePower >= floorCurrent * PHASE_VOLTAGE) {
		targetPhases = 1;
	}

	if (targetPhases === input.currentPhases) {
		return { targetPhases: input.currentPhases, switchDelay: 0 };
	}

	const delayCycles = validDelayCycles(targetPhases === 3 ? input.upDelayCycles : input.downDelayCycles);
	const switchDelay = input.switchDelay + 1;
	if (switchDelay > delayCycles) {
		return { targetPhases, switchDelay: 0 };
	}
	// condition holds but the dwell time has not elapsed yet - keep the current phase count
	return { targetPhases: input.currentPhases, switchDelay };
}

function validDelayCycles(cycles: number | undefined): number {
	return cycles !== undefined && Number.isFinite(cycles) && cycles >= 0 ? Math.trunc(cycles) : PHASE_SWITCH_DELAY_CYCLES;
}

/** go-e default for `mptwt`, the minimum time between two phase switches */
export const DEFAULT_PHASE_TOGGLE_WAIT_MS = 10 * 60 * 1000;

/**
 * A pause setting the charger reports (`mptwt`), or the go-e default when the value is missing or
 * unusable.
 *
 * @param value Reported value in milliseconds
 * @param fallback Default in milliseconds
 * @returns The pause in milliseconds
 */
export function chargerPauseMs(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * Whether a phase switch the adapter writes now holds back the next one for the charger's `mptwt`.
 *
 * The wait protects a running charge from being interrupted again and again. A switch written
 * before the car draws current - with the charge release, while the car still waits (car 3), has
 * finished (4) or is not there (1) - interrupts nothing, so the next switch may follow at once
 * (2026-11-14: 3 -> 1 phase at the release, the lift to three phases a minute later waited 10
 * minutes with 800 W going to the grid). Any other car state, including an unknown one, keeps the wait.
 *
 * On firmware 60.6 a `psm` write 64 s after such a start switch was accepted, so the start
 * switch does not count towards `mptwt`. Older firmware was not part of that measurement.
 *
 * @param carState `car` the charger reported in the last poll
 * @returns `true` when the switch starts the wait
 */
export function phaseSwitchStartsWait(carState: unknown): boolean {
	return !(carState === 1 || carState === 3 || carState === 4);
}

/** How long a connected vehicle may ignore an active charge release before it is withdrawn */
export const IDLE_RELEASE_DELAY_MS = 5 * 60 * 1000;
/** Charging power below which a connected vehicle counts as not charging */
export const IDLE_CHARGE_POWER = 100;

/** Idle-release tracking carried between control cycles. */
export interface IdleReleaseState {
	/** Consecutive cycles the vehicle ignored the active release */
	idleDelay: number;
	/** Release was withdrawn because the vehicle stopped charging; blocks re-enabling */
	latched: boolean;
}

/** Inputs for one idle-release decision. */
export interface IdleReleaseInput {
	/** Whether the charger currently reports an active charge release */
	releaseActive: boolean;
	/** go-e car state (1 = no car, 2 = charging, 3 = waiting for car, 4 = charge finished) */
	carState: number;
	/** Measured charging power in watts */
	chargePower: number;
	/** Action the ChargeManager controller planned for this cycle */
	controllerAction: ChargeManagerAction;
	/** Cycles the vehicle may ignore the release before it is withdrawn */
	delayCycles: number;
	/** State from the previous cycle */
	state: IdleReleaseState;
}

/**
 * Detects a vehicle that stopped drawing power while the charge release is still active.
 * Some vehicles (e.g. Renault Zoe) stay in charging mode as long as the release is held;
 * withdrawing it lets them leave that mode. Once withdrawn, the release stays off until the
 * vehicle is unplugged or the controller itself stops charging for lack of surplus, so the
 * adapter does not toggle the release every few minutes.
 *
 * @param input Measurements, planned action and previous state
 * @returns Whether to withdraw the release now, and the state for the next cycle
 */
export function decideIdleRelease(input: IdleReleaseInput): { withdraw: boolean; nextState: IdleReleaseState } {
	if (input.carState === 1 || input.controllerAction === "disable") {
		return { withdraw: false, nextState: { idleDelay: 0, latched: false } };
	}
	if (input.state.latched) {
		return { withdraw: false, nextState: { idleDelay: 0, latched: true } };
	}
	const idle =
		input.releaseActive &&
		(input.carState === 2 || input.carState === 3 || input.carState === 4) &&
		Number.isFinite(input.chargePower) &&
		input.chargePower < IDLE_CHARGE_POWER;
	if (!idle) {
		return { withdraw: false, nextState: { idleDelay: 0, latched: false } };
	}
	const idleDelay = (Number.isFinite(input.state.idleDelay) ? Math.max(0, Math.trunc(input.state.idleDelay)) : 0) + 1;
	if (idleDelay >= Math.max(1, input.delayCycles)) {
		return { withdraw: true, nextState: { idleDelay: 0, latched: true } };
	}
	return { withdraw: false, nextState: { idleDelay, latched: false } };
}

/** ChargeNOW session tracking carried between control cycles. */
export interface ChargeNowSessionState {
	/** Whether a vehicle was connected at any point of the running session */
	sawVehicle: boolean;
	/** Whether the connected vehicle drew power at any point of the running session */
	sawCharging: boolean;
	/** Consecutive cycles the connected vehicle drew no power */
	idleDelay: number;
}

/** Inputs for one ChargeNOW end decision. */
export interface ChargeNowEndInput {
	/** go-e car state (1 = no car, 2 = charging, 3 = waiting for car, 4 = charge finished) */
	carState: number;
	/** Whether the wallbox is configured to stop when the vehicle stops charging */
	stopWhenCarIdle: boolean;
	/** Whether the charger currently reports an active charge release */
	releaseActive: boolean;
	/** Measured charging power in watts */
	chargePower: number;
	/** Cycles the vehicle may draw no power before the session ends */
	delayCycles: number;
	/** State from the previous cycle */
	state: ChargeNowSessionState;
}

/**
 * Decides whether a running ChargeNOW session has done its job. Without this, ChargeNOW held the
 * charge release until someone switched it off - on 2026-09-19 46 minutes past the end of the
 * charge - and the next vehicle plugged in started charging at the full ChargeNOW current.
 *
 * Two things end a session: the vehicle was unplugged, and, with `stopWhenCarIdle`, a vehicle
 * that drew no power for the whole idle delay, which is what a full battery looks like from the
 * charger. The delay rides out the car state 4 a one-/three-phase switch reports for a moment.
 * "No vehicle" only counts as unplugged once a vehicle was seen in the session, since switching
 * ChargeNOW on and plugging in a moment later is the normal order of operations. Likewise "no
 * power" only counts as idle once the vehicle drew power in the session: on 2026-12-07 a vehicle
 * drew nothing for five minutes after plug-in, the session ended, and the vehicle only charged
 * after ChargeNOW was switched on again. A vehicle that is already full on plug-in keeps its
 * session until it is unplugged; it draws nothing, so the held release costs nothing.
 *
 * @param input Measurements, configuration and previous state
 * @returns Why the session ends now (`null` = it goes on), and the state for the next cycle
 */
export function decideChargeNowEnd(input: ChargeNowEndInput): { end: "unplugged" | "idle" | null; nextState: ChargeNowSessionState } {
	const fresh = { sawVehicle: false, sawCharging: false, idleDelay: 0 };
	if (isVehicleDisconnected(input.carState)) {
		return { end: input.state.sawVehicle ? "unplugged" : null, nextState: fresh };
	}
	if (input.carState !== 2 && input.carState !== 3 && input.carState !== 4) {
		// unknown car state, e.g. after a failed read - neither a vehicle nor an unplug
		return { end: null, nextState: { ...input.state, idleDelay: 0 } };
	}
	// an infinite reading is a broken one, not charging
	const sawCharging = input.state.sawCharging || (Number.isFinite(input.chargePower) && input.chargePower >= IDLE_CHARGE_POWER);
	if (!input.stopWhenCarIdle || !sawCharging) {
		return { end: null, nextState: { sawVehicle: true, sawCharging, idleDelay: 0 } };
	}
	const idle = decideIdleRelease({
		releaseActive: input.releaseActive,
		carState: input.carState,
		chargePower: input.chargePower,
		controllerAction: "enable",
		delayCycles: input.delayCycles,
		state: { idleDelay: input.state.idleDelay, latched: false },
	});
	if (idle.withdraw) {
		return { end: "idle", nextState: fresh };
	}
	return { end: null, nextState: { sawVehicle: true, sawCharging, idleDelay: idle.nextState.idleDelay } };
}

/**
 * Charging power in watts from the API V1 `nrg` array, whose total power (index 11) is given in
 * units of 10 W.
 *
 * Read once per cycle for every charger, so the ChargeNOW idle check sees this cycle's power. It
 * used to see a value only the ChargeManager refreshed: 0 W after an adapter restart, which would
 * end a session drawing 7 kW after five minutes as "vehicle stopped drawing power".
 *
 * @param nrg The `nrg` array of the API V1 status
 * @returns The power in watts, or `NaN` for a missing or malformed reading
 */
export function chargePowerFromStatusV1(nrg: unknown): number {
	if (!Array.isArray(nrg) || nrg.length < 12) {
		return Number.NaN;
	}
	const raw: unknown = nrg[11];
	if (typeof raw !== "number" && (typeof raw !== "string" || raw.trim() === "")) {
		return Number.NaN;
	}
	const power = Number(raw) * 10;
	return Number.isFinite(power) ? power : Number.NaN;
}

/** Weight of a new steady sample in the learned power of a step */
export const LEARN_CHARGE_POWER_WEIGHT = 0.2;
/**
 * Share of the set current below which the vehicle limits the charge itself (end of charge); such a
 * sample says nothing about the step (2026-10-04 16:08: 12 A set, 8.1 A drawn)
 */
export const LEARN_CHARGE_POWER_TAPER_SHARE = 0.85;
/** Amperes from a learned step within which an unknown step is scaled from it instead of 230 V x A */
export const LEARN_CHARGE_POWER_NEAR_A = 2;

/** Learned charging power [W] by phase count, then by set current [A] */
export type LearnedChargePower = Record<number, Record<number, number>>;

/** One reading of a running charge for {@link learnChargePower}. */
export interface ChargePowerSample {
	/** Phase count the charge runs with */
	phases: number;
	/** Current set at the charger */
	amps: number;
	/** Measured charging power in watts */
	powerW: number;
	/** Highest measured phase current in amperes */
	measuredAmp: number;
	/** Same phases and current in the read before, so the vehicle had a cycle to settle */
	steady: boolean;
}

/**
 * Adds a steady reading to the learned power of its step. Only a vehicle drawing at least
 * {@link LEARN_CHARGE_POWER_TAPER_SHARE} of the set current counts: below that it limits the charge
 * itself and the power belongs to its charge curve, not to the step.
 *
 * @param learned Table so far; not changed
 * @param sample Reading of this cycle
 * @returns A new table with the step moved towards the reading, or `learned` itself when the reading does not count
 */
export function learnChargePower(learned: LearnedChargePower | null, sample: ChargePowerSample): LearnedChargePower {
	const base = learned !== null && typeof learned === "object" ? learned : {};
	const { phases, amps, powerW, measuredAmp } = sample;
	if (
		sample.steady !== true ||
		(phases !== 1 && phases !== 3) ||
		!Number.isInteger(amps) ||
		amps < MIN_CHARGE_CURRENT ||
		amps > MAX_CHARGE_CURRENT ||
		!Number.isFinite(powerW) ||
		powerW < IDLE_CHARGE_POWER ||
		!Number.isFinite(measuredAmp) ||
		measuredAmp < amps * LEARN_CHARGE_POWER_TAPER_SHARE
	) {
		return learned ?? base;
	}
	const old = base[phases]?.[amps];
	const power = Number.isFinite(old) ? old + LEARN_CHARGE_POWER_WEIGHT * (powerW - old) : powerW;
	return { ...base, [phases]: { ...base[phases], [amps]: Math.round(power) } };
}

/**
 * Charging power a current is expected to draw: the learned power of the step; else scaled down
 * from the nearest learned step at most {@link LEARN_CHARGE_POWER_NEAR_A} above; else scaled up from
 * the nearest one as far below, but never less than 230 V x A; else 230 V x A. The power factor of a
 * vehicle can rise with the current, so scaling up alone would expect too little (Zoe, three phases:
 * 5.1 kW at 10 A from 8 A, it draws 6.2 kW).
 *
 * @param amps Current in amperes
 * @param phases Phase count
 * @param learned Learned table, or `null`
 * @returns Expected charging power in watts
 */
export function chargePowerAt(amps: number, phases: number, learned: LearnedChargePower | null | undefined): number {
	const nominal = amps * PHASE_VOLTAGE * phases;
	const known = learned?.[phases];
	if (!known) {
		return nominal;
	}
	for (let step = amps; step <= amps + LEARN_CHARGE_POWER_NEAR_A; step++) {
		if (step > 0 && Number.isFinite(known[step])) {
			return (known[step] * amps) / step;
		}
	}
	for (let step = amps - 1; step >= amps - LEARN_CHARGE_POWER_NEAR_A; step--) {
		if (step > 0 && Number.isFinite(known[step])) {
			return Math.max(nominal, (known[step] * amps) / step);
		}
	}
	return nominal;
}

/** What {@link trackChargePower} keeps between control cycles. */
export interface ChargePowerTrack {
	/** Learned power of the vehicle connected now */
	learned: LearnedChargePower;
	/** Phases and current of the last read with a running charge (`"3/8"`), or `null` */
	lastStep: string | null;
}

/** One read of a wallbox for {@link trackChargePower}. */
export interface ChargePowerReading {
	/** go-e car state (1 = no car, 2 = charging) */
	carState: number;
	/** The charger reports the charge release */
	released: boolean;
	/** Phase count the ChargeManager plans with */
	phases: number;
	/** Phase count the charger runs with right now */
	phasesInUse: number;
	/** Current the charger reports as set */
	amps: number;
	/** Measured charging power in watts */
	powerW: number;
	/** Highest measured phase current in amperes */
	measuredAmp: number;
}

/**
 * Follows a wallbox from read to read and learns the power of each step its vehicle charges with.
 * The table belongs to the vehicle, so an unplug forgets it. A step counts once the charger reported
 * it in two reads in a row; while a phase switch is still planned the current belongs to the old
 * phase count and nothing is learned.
 *
 * @param track State from the previous read
 * @param reading This read
 * @returns State for the next read
 */
export function trackChargePower(track: ChargePowerTrack, reading: ChargePowerReading): ChargePowerTrack {
	if (isVehicleDisconnected(reading.carState)) {
		return { learned: {}, lastStep: null };
	}
	const charging = reading.released && reading.carState === 2 && reading.phases === reading.phasesInUse && (reading.phases === 1 || reading.phases === 3);
	if (!charging) {
		return { learned: track.learned, lastStep: null };
	}
	const step = `${reading.phases}/${reading.amps}`;
	const learned = learnChargePower(track.learned, {
		phases: reading.phases,
		amps: reading.amps,
		powerW: reading.powerW,
		measuredAmp: reading.measuredAmp,
		steady: step === track.lastStep,
	});
	return { learned, lastStep: step };
}

/**
 * Whether to withdraw the charge release while ChargeNOW and ChargeManager are both switched off.
 *
 * Only a release the adapter gave itself is withdrawn. A release from anywhere else - the go-e
 * app, the button on the charger, the charger's own default after a restart - belongs to the user,
 * and withdrawing it every cycle aborted each charge within seconds until the vehicle gave up.
 *
 * @param chargingAllowed Charge release the charger reports (`Power.ChargingAllowed`)
 * @param releasedByAdapter Whether the release was last given by the adapter
 * @returns `true` only for an active release the adapter gave
 */
export function withdrawReleaseWithModesOff(chargingAllowed: unknown, releasedByAdapter: boolean): boolean {
	return releasedByAdapter === true && chargingAllowed === true;
}

/**
 * Controller state for a ChargeManager that takes over a charger - at adapter start, or when it
 * is switched on after ChargeNOW or a charge started elsewhere.
 *
 * A vehicle that is already charging is taken over at the current it charges with. State carried
 * over from an earlier run is wrong for the new charge: a shutdown delay that had already run out
 * withdrew a working release in the first cycle, so the shutdown delay always starts from zero.
 *
 * @param reportedAllow Charge release the charger reports (`alw`, 1 = released)
 * @param reportedAmp Charging current the charger reports (`amp`)
 * @param minimum Lowest current the ChargeManager may assign to this wallbox
 * @param maximum Highest current the ChargeManager may assign to this wallbox
 * @returns The state to start the controller with
 */
export function seedChargeManagerState(
	reportedAllow: number | undefined,
	reportedAmp: number | undefined,
	minimum: number,
	maximum: number,
): ChargeManagerState {
	if (reportedAllow !== 1 || !Number.isFinite(reportedAmp) || (reportedAmp as number) <= 0) {
		return { currentAmp: 0, shutdownDelay: 0 };
	}
	return { currentAmp: Math.min(Math.max(Math.trunc(reportedAmp as number), minimum), maximum), shutdownDelay: 0 };
}

/** go-e `frc` (forceState) value for "neutral": the charger follows its own default and charges any vehicle */
export const FORCE_STATE_NEUTRAL = 0;
/** go-e `frc` (forceState) value "off": the charger does not charge */
export const FORCE_STATE_OFF = 1;
/** go-e `frc` (forceState) value that forces charging on - what the adapter's release sets */
export const FORCE_STATE_ON = 2;

/**
 * The charge release to compare a write against, from what the charger reports.
 *
 * With `frc` 0 the reported `alw` is the charger's own decision, not a release anybody gave: a
 * charger that says "not released" there still charges the next vehicle plugged in. So there is
 * no readback, and the adapter's own release or withdrawal is always sent.
 *
 * @param reportedAllow Charge release the charger reports (`alw`, 1 = released)
 * @param forceState `frc` the charger reports
 * @returns The release to compare against, `undefined` while the charger decides itself
 */
export function releaseReadback(reportedAllow: number | undefined, forceState: unknown): number | undefined {
	return forceState === FORCE_STATE_NEUTRAL ? undefined : reportedAllow;
}

/**
 * Whether the ChargeManager has to hold off a charger it gives no release.
 *
 * In force state neutral the charger decides by itself and charges any vehicle. Firmware 60.6
 * comes back from every restart with `frc` 0, the go-e app sets it when a setting is saved, and
 * firmware 59.4 and 60.6 set it themselves when a vehicle is unplugged. The next vehicle then
 * charged at full power from the grid until the shutdown delay withdrew the release - 6.1 kW for
 * 70 seconds on 2026-09-22. A release the adapter gave itself stays, so a restart during a PV
 * charge does not interrupt it.
 *
 * @param forceState `frc` the charger reports
 * @param releasedByAdapter Whether the adapter itself gave the current charge release
 * @returns `true` for `frc` 0 without a release from the adapter
 */
export function enforceOffState(forceState: unknown, releasedByAdapter: boolean): boolean {
	return releasedByAdapter !== true && forceState === FORCE_STATE_NEUTRAL;
}

/**
 * Phase count the ChargeManager plans with: the one decided or requested but not written yet -
 * a phase switch waits for the charge release - otherwise the one the charger reports.
 *
 * @param pendingPhases Decided or requested phase count, `null` if none
 * @param enabledPhases Phase count the charger reports
 * @returns The phase count to size the charging current for
 */
export function planningPhases(pendingPhases: number | null, enabledPhases: number): number {
	return pendingPhases === 1 || pendingPhases === 3 ? pendingPhases : enabledPhases;
}

/**
 * Whether a phase switch may be written to the charger now.
 *
 * The phase count only matters once the charger charges. A switch while it is held off is never
 * needed, and it starts the charger's minimum time between two switches (`mptwt`, 10 minutes by
 * default), which can then block the switch the start really needs if the surplus has moved on
 * in the meantime. Each write also wakes the charger. On top of that, a switch while held off
 * left the go-e hanging in "min pause duration" for hours on 2026-09-22 (12:33 and 18:46), while a
 * switch during a charge went through within 20 seconds. So the switch waits until the release is
 * active, and a switch that would be followed by a withdrawal right away is not written at all.
 *
 * On a go-e V4 (firmware 60.6) a release given via API v1 (`alw=1` over `/mqtt`) sets `frc` to 2
 * within one poll, before the charger reports `alw` itself; withdrawing sets `frc` 1. So no `alw`
 * fallback is needed on gen 3+. Chargers that only speak API v1 (Gemini, HOME+) are untested
 * (https://github.com/hombach/ioBroker.go-e-charger/pull/929#issuecomment-7210582588).
 *
 * @param forceState `frc` the charger reports
 * @param action What the ChargeManager does with the charger this cycle
 * @returns `true` only while charging is forced on and not about to be switched off
 */
export function mayWritePhaseSwitch(forceState: unknown, action: ChargeManagerAction): boolean {
	return forceState === FORCE_STATE_ON && action !== "disable";
}

/**
 * Cycles a phase-switch condition must hold before the switch is planned.
 *
 * The dwell protects a running charge from being interrupted again and again. While the charger
 * is held off a switch is only planned, not written, so it costs nothing and follows the surplus
 * at once - on 2026-09-23 the dwell alone held back a PV start by three minutes.
 *
 * @param delayMs Dwell for a switch during a charge
 * @param cycleTimeMs Poll cycle time
 * @param forceState `frc` the charger reports
 * @returns The dwell in cycles, 0 while charging is not forced on
 */
export function phaseSwitchDwellCycles(delayMs: number, cycleTimeMs: number, forceState: unknown): number {
	return forceState === FORCE_STATE_ON ? Math.ceil(delayMs / cycleTimeMs) : 0;
}

/**
 * The ramped current to go on with when a wallbox switches its phase count.
 *
 * The ramp moves one ampere per cycle, so after a switch up it would start three phases at the
 * one-phase amperes and need many cycles to come down: 16 A on one phase became about 11 kW on
 * three, on 7.1 kW surplus. A switch up therefore carries the power charged so far over, at least
 * the minimum current; the surplus that triggered it always carries the three-phase minimum. A
 * switch down carries the power over as well, capped at what the surplus and the maximum carry on
 * one phase: keeping the three-phase amperes left a vehicle plugged in on three phases kept from
 * the last charge at 4 A one-phase, a minute short of the start (2026-10-07 17:35:29).
 *
 * @param currentAmp Ramped current before the switch
 * @param fromPhases Phase count before the switch (1 or 3)
 * @param toPhases Phase count after the switch (1 or 3)
 * @param minimumChargeCurrent Lowest current the ChargeManager may assign to this wallbox
 * @param maximumChargeCurrent Highest current the ChargeManager may assign to this wallbox
 * @param availablePower PV surplus power offered to this wallbox in watts
 * @returns The current to continue the ramp with; `currentAmp` unchanged for invalid input
 */
export function carryCurrentOverPhaseSwitch(
	currentAmp: number,
	fromPhases: number,
	toPhases: number,
	minimumChargeCurrent: number,
	maximumChargeCurrent: number,
	availablePower: number,
): number {
	if ((fromPhases !== 1 && fromPhases !== 3) || (toPhases !== 1 && toPhases !== 3) || !Number.isFinite(minimumChargeCurrent)) {
		return currentAmp;
	}
	const samePower = Math.floor((currentAmp * fromPhases) / toPhases);
	if (toPhases >= fromPhases) {
		return Math.min(currentAmp, Math.max(minimumChargeCurrent, samePower));
	}
	if (!Number.isFinite(maximumChargeCurrent) || !Number.isFinite(availablePower)) {
		return currentAmp;
	}
	return Math.max(0, Math.min(samePower, Math.floor(availablePower / PHASE_VOLTAGE / toPhases), maximumChargeCurrent));
}

/**
 * The decision for a cycle that switches the phase count, with the ramp carried over.
 *
 * The shutdown delay runs out before the down dwell does, so a three-phase charge that one phase
 * could carry was stopped and restarted on one phase 40 seconds later (2026-09-26 12:22:43: 5109 W,
 * 8-16 A, dwell at 8 of 18 cycles). The switch costs the charge a short pause, the stop all of it,
 * so a stop for too little surplus goes on charging once the carried current reaches the minimum.
 *
 * @param decision Decision the controller made for the old phase count
 * @param carriedAmp Current carried over to the new phase count ({@link carryCurrentOverPhaseSwitch})
 * @param minimumChargeCurrent Lowest current the ChargeManager may assign to this wallbox
 * @returns The decision to apply with the switch
 */
export function decisionAfterPhaseSwitch<T extends ChargeManagerDecision>(decision: T, carriedAmp: number, minimumChargeCurrent: number): T {
	if (decision.action === "disable" && decision.reason === "insufficient-surplus" && carriedAmp >= minimumChargeCurrent) {
		return { ...decision, action: "enable", reason: "charging-current", nextState: { currentAmp: carriedAmp, shutdownDelay: 0 } };
	}
	return { ...decision, nextState: { ...decision.nextState, currentAmp: carriedAmp } };
}

/**
 * Returns the go-e phase mode (`psm`: 1 = one phase, 2 = three phases) to send, or `null` when the
 * charger already reports the requested mode. `psm` is a stored setting, so it is not rewritten
 * every cycle.
 *
 * @param charge3Phase Whether three-phase charging is requested
 * @param enabledPhases Phase count the charger last reported (1 or 3; 0 = automatic or unknown)
 * @returns The `psm` value to send, or `null` if nothing needs to be sent
 */
export function phaseModeToSend(charge3Phase: boolean, enabledPhases: number): 1 | 2 | null {
	if (enabledPhases === (charge3Phase ? 3 : 1)) {
		return null;
	}
	return charge3Phase ? 2 : 1;
}

/** `Settings.PhaseMode` value for automatic switching; 1 and 3 fix the phase count */
export const PHASE_MODE_AUTO = 0;

/**
 * Resolves a user write to `Settings.PhaseMode`.
 *
 * @param value The written value: 1 or 3 fixes the phase count, {@link PHASE_MODE_AUTO} selects automatic switching
 * @param autoAllowed Whether automatic switching is enabled for this wallbox in the instance settings and the hardware is gen 3+
 * @param enabledPhases The phase count the charger currently reports
 * @returns Whether automatic switching is on and either the manual phase request (fixed mode) or the phase the
 * automatic switching starts from, so switching to automatic mid-charge keeps the active phase count; `null` rejects the write
 */
export function resolvePhaseModeWrite(
	value: unknown,
	autoAllowed: boolean,
	enabledPhases: number,
): { auto: false; charge3Phase: boolean } | { auto: true; managedCharge3Phase: boolean } | null {
	if (value === 1 || value === 3) {
		return { auto: false, charge3Phase: value === 3 };
	}
	if (value === PHASE_MODE_AUTO && autoAllowed) {
		return { auto: true, managedCharge3Phase: enabledPhases === 3 };
	}
	return null;
}

/**
 * Whether automatic switching may stay on for a charger: it is gen 3+, or its hardware is not known yet
 * because it has not answered so far (e.g. without power at adapter start).
 *
 * @param hardwareMin3 Whether the charger answered on API V2
 * @param online Whether the charger answered on API V1 (`null` before the first read)
 * @returns `false` only for a charger that answered and is not gen 3+
 */
export function autoPhaseSupported(hardwareMin3: boolean, online: boolean | null): boolean {
	return hardwareMin3 || online !== true;
}

/**
 * Returns the `Settings.PhaseMode` value that matches the current settings.
 *
 * @param auto Whether automatic switching is on
 * @param charge3Phase The manual phase request (`Settings.Charge3Phase`)
 * @returns The mode: 1, 3 or {@link PHASE_MODE_AUTO}
 */
export function phaseModeOf(auto: boolean, charge3Phase: boolean): number {
	return auto ? PHASE_MODE_AUTO : charge3Phase ? 3 : 1;
}

/**
 * Whether the charger reports a plugged-in vehicle (go-e car state 2 = charging, 3 = waiting for the
 * car, 4 = charge finished / paused).
 *
 * Car state 4 counts: go-e reports it as soon as a charge is stopped - also when the release is
 * withdrawn while the vehicle could still charge (go-eCharger-API-v2 issue #156) - and keeps it until
 * the next release or an unplug. A check that only takes 2 and 3 as "vehicle" withdraws the release in
 * state 4 and never gives it again, so the vehicle stays at 4 for good.
 *
 * @param carState go-e car state as reported by the charger
 * @returns `true` for car state 2, 3 and 4
 */
export function isVehiclePluggedIn(carState: number): boolean {
	return carState === 2 || carState === 3 || carState === 4;
}

/**
 * Whether the charger reports that no vehicle is plugged in (go-e car state 1).
 *
 * Unknown or invalid states (0, NaN, out of range) do not count as "no vehicle", so a failed
 * read never silently withdraws a running charge.
 *
 * @param carState go-e car state as reported by the charger
 * @returns `true` only for car state 1
 */
export function isVehicleDisconnected(carState: number): boolean {
	return carState === 1;
}

/**
 * Grid frequency as reported by the charger (API V2 key `fhz`).
 *
 * The charger reports 0 while it does not know the frequency; that, a missing key and any
 * malformed value read as unknown, so no made-up 0 Hz is ever published.
 *
 * @param fhz raw `fhz` value from the API V2 status
 * @returns frequency in Hz, or `null` when unknown
 */
export function gridFrequencyFromStatus(fhz: unknown): number | null {
	return typeof fhz === "number" && Number.isFinite(fhz) && fhz > 0 ? Math.round(fhz * 100) / 100 : null;
}

/**
 * Voltages of the three grid phases L1, L2, L3 from the charger's energy array (API V1 key `nrg`:
 * slots 0-2 = L1-L3, slot 3 = N, all in V).
 *
 * Follows the go-e app logic from the official API V1 documentation: when only phase 1 is present
 * in front of the contactor (`Math.floor(pha / 8) === 1`) and N reads higher than L1, the supply is
 * single-phase with L and N swapped, and the N voltage is shown as L1.
 *
 * 0 V is a real reading (e.g. a phase that is not connected on a single-phase supply) and is kept.
 * A missing array, a missing slot and any negative or malformed value read as unknown for that
 * phase, so no made-up voltage is ever published.
 *
 * @param nrg raw `nrg` value from the API V1 status
 * @param pha raw `pha` value from the API V1 status (phase flags before and after the contactor)
 * @returns voltages of L1, L2, L3 in V, each `null` when unknown
 */
export function phaseVoltagesFromNrg(nrg: unknown, pha: unknown): [number | null, number | null, number | null] {
	const voltage = (index: number): number | null => {
		const raw: unknown = Array.isArray(nrg) ? nrg[index] : undefined;
		// API V1 values may arrive as numeric strings; the go-e app parses them the same way
		const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
		return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : null;
	};
	let l1 = voltage(0);
	const neutral = voltage(3);
	const phaseFlags = Number(pha);
	if (Number.isInteger(phaseFlags) && Math.floor(phaseFlags / 8) === 1 && l1 !== null && neutral !== null && neutral > l1) {
		l1 = neutral;
	}
	return [l1, voltage(1), voltage(2)];
}

/** go-e car state for a vehicle that is plugged in and has finished charging */
export const CAR_STATE_FINISHED = 4;
/** Consecutive ignored charge releases that are still retried on every single cycle */
export const RELEASE_RETRY_LIMIT = 30;
/** After that many ignored releases, the release is only retried every this many cycles */
export const RELEASE_RETRY_INTERVAL = 6;

/**
 * Counts how often in a row the charger kept reporting a charge release other than the one it was
 * last told to apply.
 *
 * The charger answers every write with HTTP 200 and then quietly keeps its own value, so an
 * ignored release looks exactly like a successful one until the next read. On 2026-09-19 that
 * produced 291 consecutive ignored writes over 90 minutes.
 *
 * @param reportedAllow Charge release the charger reports now (`alw`)
 * @param requestedAllow Charge release last written to the charger, or `null` if none was
 * @param previous Consecutive ignored releases so far
 * @returns The updated count; 0 as soon as the charger agrees or nothing was requested
 */
export function updateReleaseRejects(reportedAllow: number, requestedAllow: number | null, previous: number): number {
	if (requestedAllow === null || !Number.isFinite(reportedAllow) || reportedAllow === requestedAllow) {
		return 0;
	}
	return (Number.isFinite(previous) ? Math.max(0, Math.trunc(previous)) : 0) + 1;
}

/**
 * Whether to skip re-sending the charge release this cycle because the charger keeps ignoring it.
 *
 * A vehicle that reports it has finished charging does not necessarily refuse the release for
 * good: in the logged sessions it took it after two to seven consecutive writes, so the repeated
 * writes are what wakes it, not wasted effort. They are only wasted once the vehicle has ignored
 * them for a long while - 2026-09-19 has a stretch of 17 minutes with no reaction at all.
 *
 * So the release is never given up on. It is retried on every cycle for the first
 * {@link RELEASE_RETRY_LIMIT} attempts, which covers every wake-up seen so far with a wide margin,
 * and only then thinned out to every {@link RELEASE_RETRY_INTERVAL} cycles. The vehicle can still
 * wake up at any time; the worst case is that it does so up to one interval later.
 *
 * @param rejects Consecutive ignored releases from {@link updateReleaseRejects}
 * @param carState go-e car state as reported by the charger
 * @returns `true` while the release should not be sent this cycle
 */
export function holdRejectedRelease(rejects: number, carState: number): boolean {
	if (carState !== CAR_STATE_FINISHED || !Number.isFinite(rejects) || rejects < RELEASE_RETRY_LIMIT) {
		return false;
	}
	return (Math.trunc(rejects) - RELEASE_RETRY_LIMIT) % RELEASE_RETRY_INTERVAL !== 0;
}

/**
 * The status field a written command reads back from. `amx` is write-only on the charger and
 * always reports 0, while the current it set shows up in `amp` - comparing `amx` against itself
 * would never match and re-send the current every cycle.
 */
const COMMAND_READBACK: Record<ChargerCommand["parameter"], "alw" | "amp"> = { alw: "alw", amp: "amp", amx: "amp" };

/**
 * Drops the commands whose value the charger already reports, so an unchanged release or
 * current is not re-sent every cycle (each write wakes the charger's LEDs).
 *
 * The order of the remaining commands is preserved. A parameter whose readback field carries
 * no finite value is always sent.
 *
 * @param commands Ordered charger commands from {@link buildChargerCommands}
 * @param reported Values the charger reported in the last successful read
 * @returns The commands that change something on the charger
 */
export function dropUnchangedChargerCommands(commands: ChargerCommand[], reported: Partial<Record<ChargerCommand["parameter"], number>>): ChargerCommand[] {
	return commands.filter(command => reported[COMMAND_READBACK[command.parameter]] !== command.value);
}

/**
 * The charge release the adapter waits for after a request, for {@link updateReleaseRejects}.
 *
 * A release request the charger already reports is met and is not written again (see
 * {@link dropUnchangedChargerCommands}), so it would never replace the previous request. After an
 * unplug the charger reports `alw=0` by itself: the withdrawal is dropped, the old release stayed
 * the request, and every later read counted as an ignored release.
 *
 * @param commands Ordered charger commands of this request, before unchanged ones are dropped
 * @param reported Values the charger reported in the last successful read
 * @param previous The release requested so far (`null` = none)
 * @returns The release value of a met request, otherwise `previous`
 */
export function requestedAllowAfter(
	commands: ChargerCommand[],
	reported: Partial<Record<ChargerCommand["parameter"], number>>,
	previous: number | null,
): number | null {
	const release = commands.find(command => command.parameter === "alw");
	return release !== undefined && reported.alw === release.value ? release.value : previous;
}

/**
 * Builds a safe sequence of commands for the go-e Charger.
 *
 * When charging is enabled, the current is configured before the charge
 * release. Disabling only revokes the release and never sends an invalid
 * sub-minimum current.
 *
 * @param allow Whether charging should be enabled
 * @param ampere Requested charging current
 * @param firmware Charger firmware version
 * @returns Ordered charger commands, or `null` for an invalid request
 */
export function buildChargerCommands(allow: boolean, ampere: number, firmware: string): ChargerCommand[] | null {
	if (!allow) {
		return [{ parameter: "alw", value: 0 }];
	}
	if (!Number.isInteger(ampere) || ampere < MIN_CHARGE_CURRENT || ampere > MAX_CHARGE_CURRENT) {
		return null;
	}

	return [
		{ parameter: firmware === "033" ? "amp" : "amx", value: ampere },
		{ parameter: "alw", value: 1 },
	];
}

/** One wallbox competing for the shared installation current budget. */
export interface TotalCurrentParticipant {
	/**
	 * Current in amps the wallbox would draw this cycle before the budget cap is applied
	 * (its ChargeNOW current, or the ramped ChargeManager target). Use 0 when the wallbox is
	 * not charging this cycle, so it neither consumes budget nor is switched on by the cap.
	 */
	requestedAmp: number;
	/** Lowest current the wallbox may run at; a smaller remaining budget switches it off instead of throttling below this. */
	minAmp: number;
	/** ChargeNOW wallboxes are served before ChargeManager wallboxes, regardless of list order. */
	chargeNow: boolean;
}

/** Granted current for one wallbox after applying the installation current budget. */
export interface TotalCurrentAllocation {
	/** Whether the wallbox may charge after the budget cap */
	allow: boolean;
	/** Granted current in amps (0 when `allow` is false) */
	ampere: number;
}

/** Highest accepted installation current budget in amps (matches the admin UI maximum) */
export const MAX_AMP_TOTAL = 64;

/**
 * Validates the configured installation current budget (`maxAmpTotal`).
 *
 * 0 keeps its meaning "no total limit" (budget disabled), so existing instances that still store
 * the former default 0 continue to work unchanged. A missing value also disables the budget.
 * Any other value must be an integer in [0, MAX_AMP_TOTAL]; invalid values disable the budget and
 * are reported as invalid so the caller can log a warning.
 *
 * @param value Raw config value (may be undefined on upgraded instances)
 * @returns The budget in amps (0 = disabled) and whether the raw value was valid
 */
export function validateMaxAmpTotal(value: unknown): { ampere: number; valid: boolean } {
	if (value === undefined || value === null) {
		return { ampere: 0, valid: true };
	}
	if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_AMP_TOTAL) {
		return { ampere: 0, valid: false };
	}
	return { ampere: value, valid: true };
}

/**
 * Caps the summed charging current of all wallboxes to a single installation-wide budget in
 * amperes, protecting the supply fuse. This is a hard limit applied on top of the PV surplus
 * allocation ({@link decideChargeManagerFleet}) and of ChargeNOW: watts are irrelevant here, a
 * 20 A feed carries 20 A whether a wallbox charges one- or three-phase.
 *
 * This is the conservative summed-ampere model (variant A): every ampere counts against one
 * budget regardless of which physical phase it lands on, because the charger does not reliably
 * report its phase rotation. It never exceeds the fuse rating; it can leave some capacity unused
 * when the load is spread across phases.
 *
 * ChargeNOW wallboxes are served first, then ChargeManager wallboxes in list (priority) order.
 * A wallbox that no longer fits is throttled to the remaining budget, or switched off when even
 * its minimum would not fit. ChargeNOW participants must be included with their requested current
 * even when no vehicle is connected yet: otherwise several idle ChargeNOW wallboxes could all be
 * plugged in at once and trip the fuse before the next cycle re-plans.
 *
 * @param participants Wallboxes competing for the budget, in configuration (priority) order
 * @param maxAmpTotal Installation current budget in amps; 0 or invalid disables the cap (pass-through)
 * @returns One allocation per participant, in the same order as the input
 */
export function limitTotalCurrent(participants: TotalCurrentParticipant[], maxAmpTotal: number): TotalCurrentAllocation[] {
	// no valid budget configured - every wallbox keeps exactly what it requested
	if (!Number.isFinite(maxAmpTotal) || maxAmpTotal <= 0) {
		return participants.map(p => ({ allow: p.requestedAmp > 0, ampere: p.requestedAmp > 0 ? p.requestedAmp : 0 }));
	}

	const budget = Math.floor(maxAmpTotal);
	const allocations: TotalCurrentAllocation[] = participants.map(() => ({ allow: false, ampere: 0 }));

	// ChargeNOW first, then ChargeManager, each group kept in its original (priority) order
	const order = participants.map((_, index) => index).sort((a, b) => Number(participants[b].chargeNow) - Number(participants[a].chargeNow));

	let used = 0;
	for (const index of order) {
		const participant = participants[index];
		if (participant.requestedAmp <= 0) {
			continue;
		}
		const min = Math.max(MIN_CHARGE_CURRENT, Math.floor(participant.minAmp));
		// a single wallbox can never draw more than the whole budget
		const want = Math.min(Math.floor(participant.requestedAmp), budget);
		const remaining = budget - used;

		if (want <= remaining) {
			allocations[index] = { allow: true, ampere: want };
			used += want;
		} else if (remaining >= min) {
			// not enough left for the full request, but enough to keep the wallbox charging throttled
			allocations[index] = { allow: true, ampere: remaining };
			used += remaining;
		}
		// else: even the minimum does not fit - leave the wallbox off and keep the budget for nobody
	}

	return allocations;
}

/** Amps the measured draw may fall below the commanded current before a wallbox counts as self-limiting. */
export const DEMAND_DEADBAND = 1;
/** Consecutive cycles a wallbox must draw clearly below its commanded current before its unused budget is reclaimed. */
export const RECLAIM_DELAY_CYCLES = 3;
/** Headroom in amps offered above the commanded/measured current so a wallbox can demonstrate rising demand. */
export const DEMAND_HEADROOM = 1;

/** Input for the measured-current demand of a single wallbox. */
export interface EffectiveDemandInput {
	/** Current the wallbox was allowed to draw last cycle (its applied SetAmp) */
	commandedAmp: number;
	/** Actually measured charging current this cycle (max phase current) */
	measuredAmp: number;
	/** Current the wallbox would take if unconstrained (ChargeNOW current or ramped ChargeManager target) */
	wishAmp: number;
	/** Lowest current the wallbox may run at */
	minAmp: number;
	/** Highest current the wallbox may run at */
	maxAmp: number;
	/** Consecutive cycles the wallbox has already drawn clearly below its commanded current */
	reclaimDelay: number;
}

/** Result of the measured-current demand calculation. */
export interface EffectiveDemandResult {
	/** Current to feed into the installation budget allocation for this wallbox */
	demand: number;
	/** Updated consecutive-cycle under-draw counter */
	reclaimDelay: number;
}

/**
 * Turns the raw commanded current into a measured-aware demand for the installation budget.
 *
 * The static budget reserves the commanded current even when the vehicle draws less (own lower
 * limit, tapering near full, temperature derating). This function follows the actual draw: a
 * wallbox that consumes everything it is given is offered one step more (so it can grow toward its
 * wish), while a wallbox that keeps drawing clearly less than allowed has its unused budget
 * reclaimed after a dwell time, freeing it for other wallboxes. A stable hold zone one deadband
 * wide between the grow and reclaim thresholds prevents flapping around the vehicle's real limit.
 *
 * Safety is unaffected: the demand never exceeds the wish or the maximum, and the caller only ever
 * lowers a wallbox's command to reclaim capacity, so the summed current can never exceed the fuse.
 *
 * @param input Last commanded current, measured draw, wish, limits and the dwell counter
 * @returns The budget demand for this wallbox and the updated dwell counter
 */
export function effectiveCurrentDemand(input: EffectiveDemandInput): EffectiveDemandResult {
	const { commandedAmp, measuredAmp, wishAmp, minAmp, maxAmp, reclaimDelay } = input;
	if (![commandedAmp, measuredAmp, wishAmp, minAmp, maxAmp, reclaimDelay].every(Number.isFinite)) {
		return { demand: Number.isFinite(wishAmp) ? Math.max(0, Math.floor(wishAmp)) : 0, reclaimDelay: 0 };
	}

	const wish = Math.max(0, Math.min(Math.floor(wishAmp), Math.floor(maxAmp)));
	const measured = Math.floor(measuredAmp);
	const commanded = Math.floor(commandedAmp);
	const floor = Math.max(MIN_CHARGE_CURRENT, Math.floor(minAmp));

	// not really charging yet (cold start, or vehicle connected but not drawing): reserve the wish, no reclaim
	if (measured < MIN_CHARGE_CURRENT) {
		return { demand: wish, reclaimDelay: 0 };
	}
	// drawing everything it is allowed - offer one step more so it can grow toward its wish
	if (measured >= commanded) {
		return { demand: Math.min(wish, commanded + DEMAND_HEADROOM), reclaimDelay: 0 };
	}
	// within the deadband just below the commanded current: satisfied and stable, hold and keep watching
	if (measured >= commanded - DEMAND_DEADBAND) {
		return { demand: Math.min(wish, commanded), reclaimDelay: 0 };
	}
	// clearly under-drawing - confirm it is sustained before releasing the unused budget
	const nextDelay = reclaimDelay + 1;
	if (nextDelay <= RECLAIM_DELAY_CYCLES) {
		return { demand: Math.min(wish, commanded), reclaimDelay: nextDelay };
	}
	// sustained under-draw: reserve only the measured draw plus headroom, freeing the rest for other wallboxes
	return { demand: Math.min(wish, Math.max(floor, measured + DEMAND_HEADROOM)), reclaimDelay: nextDelay };
}

/**
 * Parses the wallbox number from a state id segment like `Wallbox_2` and checks it against the
 * configured wallboxes, so a state change for an unconfigured wallbox can be ignored instead of
 * failing on a missing entry.
 *
 * @param segment State id segment, e.g. `Wallbox_2`
 * @param wallboxCount Number of configured wallboxes
 * @returns The wallbox index, or null if it is not a valid index of a configured wallbox
 */
export function parseWallboxIndex(segment: string, wallboxCount: number): number | null {
	const match = /^Wallbox_(\d+)$/.exec(segment);
	if (!match) {
		return null;
	}
	const index = Number(match[1]);
	return Number.isSafeInteger(index) && index < wallboxCount ? index : null;
}

/** Error codes of a request that never got a usable answer from the charger */
const CONNECTION_ERROR_CODES = new Set([
	"ECONNREFUSED",
	"ECONNRESET",
	"ECONNABORTED",
	"EHOSTUNREACH",
	"EHOSTDOWN",
	"ENETUNREACH",
	"ENOTFOUND",
	"EAI_AGAIN",
	"ETIMEDOUT",
	"ERR_NETWORK",
]);

/**
 * Whether an error of a charger request is a connection problem - timeout, refused or unreachable
 * host, or an HTTP error status - rather than an answer the adapter could not understand.
 *
 * Only a connection problem may point at the configured IP address. A charger that answered with
 * invalid JSON or without the expected fields (e.g. no `nrg` array) is reachable, and asking to
 * verify its IP address only sends the user looking in the wrong place.
 *
 * @param error Error caught around a charger request and the parsing of its response
 * @returns `true` for a connection or HTTP status error, `false` for an unexpected response
 */
export function isConnectionError(error: unknown): boolean {
	if (typeof error !== "object" || error === null) {
		return false;
	}
	const { isAxiosError, code, message } = error as { isAxiosError?: unknown; code?: unknown; message?: unknown };
	if (isAxiosError === true) {
		return true;
	}
	if (typeof code === "string" && CONNECTION_ERROR_CODES.has(code)) {
		return true;
	}
	return typeof message === "string" && [...CONNECTION_ERROR_CODES].some(errorCode => message.includes(errorCode));
}

/**
 * States of a wallbox (relative to `Wallbox_<n>`) that only carry a live reading of the charger.
 * They are reset to `null` when the charger becomes unreachable, so no stale value (e.g. the last
 * charging power or grid voltage) is presented as current. Charger settings that persist on the
 * charger (`Power.ChargeCurrent`, `Power.EnabledPhases`, `info.accessControlState`), identity data
 * (`info.firmwareVersion`, `info.hardwareVersion`, hardware current limits), the adapter's own
 * `Settings.*` and all `statistics.*` (energy totals, reboot counter, RFID cards) are kept.
 * `null` is a valid value for every state type in ioBroker and means "no value known".
 */
export const LIVE_WALLBOX_STATES: readonly string[] = [
	"Power.Charge",
	"Power.ChargeCurrentVolatile",
	"Power.ChargingAllowed",
	"Power.GridPhases",
	"Power.GridFrequency",
	"Power.MeasuredMaxPhaseCurrent",
	"Power.VoltageL1",
	"Power.VoltageL2",
	"Power.VoltageL3",
	"info.carState",
	"info.carStateString",
	"info.unlockedByRFIDNo",
	"info.unlockedByRFIDName",
	// diagnostic datapoints (#922)
	...LIVE_DIAGNOSTIC_STATES,
];

/** Change of a wallbox's reachability that has to be published, see {@link connectionTransition}. */
export type ConnectionTransition = "went-offline" | "came-online" | null;

/**
 * Decides whether a charger read changes the published reachability of the wallbox.
 *
 * Only a change is reported, so `info.connection` is written, the live states are cleared and the
 * error is logged once per outage instead of on every cycle. Before the first read the
 * reachability is unknown (`null`); the first read then always reports its result.
 *
 * @param wasOnline Reachability after the previous read, `null` before the first read
 * @param reachable Whether the current read reached the charger
 * @returns `"went-offline"` / `"came-online"` on a change, `null` when nothing changed
 */
export function connectionTransition(wasOnline: boolean | null, reachable: boolean): ConnectionTransition {
	if (reachable) {
		return wasOnline === true ? null : "came-online";
	}
	return wasOnline === false ? null : "went-offline";
}

/**
 * Identifies a wallbox in log messages: its configured name in quotes, or its index in the
 * wallbox list (the `n` of `Wallbox_<n>`) when no name is configured, optionally followed by
 * its IP address.
 *
 * @param index Index of the wallbox in the configuration list (`wallBoxList`)
 * @param name Configured charger name (`wallBoxList[n].chargerName`), may be empty or missing
 * @param ipAddress Configured IP address to append in parentheses, omitted when empty
 * @returns e.g. `"WEST - Tesla" (192.168.11.181)`, `"WEST - Tesla"`, `1 (192.168.11.181)` or `1`
 */
export function wallboxLabel(index: number, name?: unknown, ipAddress?: unknown): string {
	const trimmedName = typeof name === "string" ? name.trim() : "";
	const label = trimmedName ? `"${trimmedName}"` : String(index);
	const trimmedIp = typeof ipAddress === "string" ? ipAddress.trim() : "";
	return trimmedIp ? `${label} (${trimmedIp})` : label;
}

/**
 * Source of the ChargeManager surplus measurement:
 * - `pvAndConsumption` – separate positive PV generation and household consumption states (default)
 * - `gridMeter` – one signed grid power state (import positive, export negative)
 */
export type GridInputMode = "pvAndConsumption" | "gridMeter";

/** Resolved surplus input mode of the instance configuration. */
export interface GridInputModeResolution {
	/** Mode the ChargeManager runs with */
	mode: GridInputMode;
	/**
	 * Why the configured mode was not used: `invalid-mode` for an unknown mode value,
	 * `missing-grid-state` for the grid meter mode without an object ID; `null` when the
	 * configured mode is used as it is
	 */
	fallback: "invalid-mode" | "missing-grid-state" | null;
}

/**
 * Resolves the surplus input mode from the instance configuration.
 *
 * The grid meter mode is only used when it is selected explicitly and a grid power object ID is
 * configured; everything else runs the PV-and-consumption mode, so an existing configuration
 * (without `gridMode`) behaves exactly as before. In the grid meter mode the PV and consumption
 * object IDs are ignored, even when they are still filled in.
 *
 * @param mode Configured `gridMode`
 * @param gridStateId Configured `stateGridPower`
 * @returns The mode to run with and the reason for a fallback
 */
export function resolveGridInputMode(mode: unknown, gridStateId: unknown): GridInputModeResolution {
	if (mode === undefined || mode === null || mode === "" || mode === "pvAndConsumption") {
		return { mode: "pvAndConsumption", fallback: null };
	}
	if (mode !== "gridMeter") {
		return { mode: "pvAndConsumption", fallback: "invalid-mode" };
	}
	if (typeof gridStateId !== "string" || !gridStateId.trim()) {
		return { mode: "pvAndConsumption", fallback: "missing-grid-state" };
	}
	return { mode: "gridMeter", fallback: null };
}

/** Options applied to every update of the grid meter state. */
export interface GridMeterOptions {
	/** Invert the sign of the value (for sources that report export as positive) */
	negate: boolean;
	/** Only use updates confirmed by their source (`ack` = true) */
	ackOnly: boolean;
}

/** Last accepted grid meter reading. */
export interface GridMeterSample {
	/** Grid power in W after Negate: import positive, export negative */
	power: number;
	/** Timestamp of the state update (`ts`, ms since epoch) */
	ts: number;
}

/** Outcome of one grid meter state update. */
export interface GridMeterUpdate {
	/** Reading to keep, or `null` when the update is not used */
	sample: GridMeterSample | null;
	/** `accepted`, or why the update is not used */
	reason: "accepted" | "missing" | "not-acknowledged" | "invalid";
}

/**
 * Checks one update of the grid meter state and applies Negate.
 *
 * Only finite numbers are used; strings, booleans, `null` and `NaN` are rejected. With Ack-only an
 * update with `ack` = false is skipped, so the last confirmed reading stays in use (and ages, see
 * {@link evaluateGridMeterReading}).
 *
 * @param state State update as delivered by ioBroker, `null`/`undefined` when the state is missing or deleted
 * @param options Negate and Ack-only
 * @returns The reading to keep, or the reason why the update is not used
 */
export function acceptGridMeterState(state: { val?: unknown; ack?: boolean; ts?: number } | null | undefined, options: GridMeterOptions): GridMeterUpdate {
	if (!state) {
		return { sample: null, reason: "missing" };
	}
	if (options.ackOnly && state.ack !== true) {
		return { sample: null, reason: "not-acknowledged" };
	}
	if (typeof state.val !== "number" || !Number.isFinite(state.val)) {
		return { sample: null, reason: "invalid" };
	}
	// `0 - x` instead of `-x` keeps a negated zero reading at 0 instead of -0
	const power = options.negate ? 0 - state.val : state.val;
	const ts = typeof state.ts === "number" && Number.isFinite(state.ts) ? state.ts : Date.now();
	return { sample: { power, ts }, reason: "accepted" };
}

/** Grid meter reading the ChargeManager may use this cycle. */
export interface GridMeterReading {
	/** Grid power in W (import positive, export negative), or `null` when it must not be used */
	gridPower: number | null;
	/** `available`, or why there is no usable reading */
	reason: "available" | "missing" | "stale";
}

/**
 * Decides whether the last accepted grid meter reading may drive the ChargeManager this cycle.
 *
 * Like the battery SoC age check, a reading older than `maximumAgeSeconds` is not used, so a dead
 * meter cannot keep the car charging from the grid; `0` disables the age check.
 *
 * @param sample Last accepted reading, `null` when there is none
 * @param nowMs Current time (ms since epoch)
 * @param maximumAgeSeconds Maximum age of the reading in seconds, 0 = no check
 * @returns The grid power to use, or why there is none
 */
export function evaluateGridMeterReading(sample: GridMeterSample | null, nowMs: number, maximumAgeSeconds: number): GridMeterReading {
	if (!sample || !Number.isFinite(sample.power)) {
		return { gridPower: null, reason: "missing" };
	}
	if (maximumAgeSeconds > 0) {
		const ageMs = nowMs - sample.ts;
		if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > maximumAgeSeconds * 1000) {
			return { gridPower: null, reason: "stale" };
		}
	}
	return { gridPower: sample.power, reason: "available" };
}

/**
 * Maps a signed grid power onto the inputs of {@link calculateAvailableSurplusPower}.
 *
 * The grid meter sees the house with all wallboxes, so the export is the surplus left over after
 * the wallboxes already took their share: `surplus = −grid + wallbox power − reserve (+ battery bonus)`.
 * This is expressed as `solarPower = −grid`, `houseConsumption = 0` and the wallbox power always
 * added back (`subtractChargerPower` = true, independent of `subtractSelfConsumption`); without
 * adding it back the controller would see its own charging as missing surplus and oscillate.
 * A missing reading yields `NaN`, which the surplus calculation rejects as invalid input.
 *
 * @param gridPower Grid power in W (import positive, export negative), `null` without a usable reading
 * @returns Surplus inputs for the fleet calculation
 */
export function surplusInputsFromGridMeter(gridPower: number | null): { solarPower: number; houseConsumption: number; subtractChargerPower: boolean } {
	return {
		solarPower: gridPower === null ? Number.NaN : 0 - gridPower,
		houseConsumption: 0,
		subtractChargerPower: true,
	};
}

/**
 * Applies the Negate option of a power input (PV generation, household consumption).
 *
 * Only a finite number is negated; anything else is returned unchanged, so the surplus calculation
 * still rejects it as invalid input. A negated zero stays 0 instead of -0.
 *
 * @param value Raw state value of the power input
 * @param negate Whether the Negate option is enabled for this input
 * @returns The (negated) value
 */
export function negatePowerValue<T>(value: T, negate: boolean): T | number {
	if (!negate || typeof value !== "number" || !Number.isFinite(value)) {
		return value;
	}
	return 0 - value;
}

/** Number of RFID card slots of a go-e charger (cards 1-10). */
export const RFID_CARD_SLOTS = 10;

/** One RFID card slot read from a charger status, ready to be written to `statistics.RFID{cardNumber}`. */
export interface RfidCardReading {
	/** 1-based card number, the `n` of `statistics.RFID<n>` (matches `uby` and `trx`) */
	cardNumber: number;
	/** Card name, `undefined` when the charger reports none (empty or `"n/a"`) */
	name?: string;
	/** Charged energy on this card in kWh */
	energyKWh: number;
	/** Card ID as reported by API V1, `undefined` when unknown (API V2 never exposes the ID itself) */
	cardId?: string;
}

const RFID_V1_ID_KEYS = ["rca", "rcr", "rcd", "rc4", "rc5", "rc6", "rc7", "rc8", "rc9", "rc1"];
const RFID_V1_NAME_KEYS = ["rna", "rnm", "rne", "rn4", "rn5", "rn6", "rn7", "rn8", "rn9", "rn1"];
const RFID_V1_ENERGY_KEYS = ["eca", "ecr", "ecd", "ec4", "ec5", "ec6", "ec7", "ec8", "ec9", "ec1"];

/**
 * The RFID card keys requested from API V2: the `cards` array (firmware below 60) and the
 * per-card keys `c<i>n` (name), `c<i>e` (energy in Wh) and `c<i>i` (card learned) introduced
 * with firmware 60.0. A charger simply leaves out the keys its firmware does not know.
 */
export const RFID_V2_FILTER_KEYS: string[] = ["cards", ...Array.from({ length: RFID_CARD_SLOTS }, (_, i) => [`c${i}n`, `c${i}e`, `c${i}i`]).flat()];

function cleanCardName(name: unknown): string | undefined {
	if (typeof name !== "string" && typeof name !== "number") {
		return undefined;
	}
	const trimmed = String(name).trim();
	return trimmed && trimmed !== "n/a" ? trimmed : undefined;
}

function whToKWh(energy: unknown): number {
	const wh = Number(energy);
	return Number.isFinite(wh) && wh > 0 ? Math.round(wh) / 1000 : 0;
}

/**
 * Reads the RFID cards from an API V1 status (`rca…rc1` ID, `rna…rn1` name, `eca…ec1` energy in
 * 0.1 kWh). Slots without a card ID (empty or `"0"`) are skipped.
 *
 * @param status API V1 status object
 * @returns the cards found, in slot order
 */
export function parseRfidCardsV1(status: Record<string, unknown>): RfidCardReading[] {
	const cards: RfidCardReading[] = [];
	for (let i = 0; i < RFID_CARD_SLOTS; i++) {
		const rawId = status[RFID_V1_ID_KEYS[i]];
		const cardId = typeof rawId === "string" || typeof rawId === "number" ? String(rawId).trim() : "";
		if (!cardId || cardId === "0") {
			continue;
		}
		const energy = Number(status[RFID_V1_ENERGY_KEYS[i]]) / 10;
		cards.push({
			cardNumber: i + 1,
			name: cleanCardName(status[RFID_V1_NAME_KEYS[i]]),
			energyKWh: Number.isFinite(energy) ? energy : 0,
			cardId: cardId !== "n/a" ? cardId : undefined,
		});
	}
	return cards;
}

/**
 * Reads the RFID cards from an API V2 status. Firmware 60.0+ reports `c<i>n` (name), `c<i>e`
 * (energy in Wh) and `c<i>i` (true when a card is learned) per slot 0-9; older firmware reports
 * the `cards` array of `{ name, energy, cardId }` objects (energy in Wh, `cardId` a boolean).
 * Slot index 0-9 maps to card number 1-10. A slot is reported when a card is learned or when it
 * still holds charged energy.
 *
 * @param status API V2 status object
 * @returns the cards found, or `null` when the status contains neither form (so the caller can
 *   fall back to the API V1 RFID keys)
 */
export function parseRfidCardsV2(status: Record<string, unknown>): RfidCardReading[] | null {
	const slots: { name: unknown; energy: unknown; learned: unknown }[] = [];
	const hasPerCardKeys = Array.from({ length: RFID_CARD_SLOTS }, (_, i) => i).some(
		i => status[`c${i}e`] !== undefined || status[`c${i}n`] !== undefined || status[`c${i}i`] !== undefined,
	);
	if (hasPerCardKeys) {
		for (let i = 0; i < RFID_CARD_SLOTS; i++) {
			slots.push({ name: status[`c${i}n`], energy: status[`c${i}e`], learned: status[`c${i}i`] });
		}
	} else if (Array.isArray(status.cards)) {
		for (const card of status.cards.slice(0, RFID_CARD_SLOTS) as unknown[]) {
			const entry = card !== null && typeof card === "object" ? (card as Record<string, unknown>) : {};
			slots.push({ name: entry.name, energy: entry.energy, learned: entry.cardId });
		}
	} else {
		return null;
	}

	const cards: RfidCardReading[] = [];
	slots.forEach((slot, i) => {
		const energyKWh = whToKWh(slot.energy);
		if (slot.learned !== true && energyKWh <= 0) {
			return;
		}
		cards.push({ cardNumber: i + 1, name: cleanCardName(slot.name), energyKWh });
	});
	return cards;
}

/**
 * Whether the RFID cards have to be taken from the API V1 status: always on gen 1/2 (no API V2),
 * and on gen 3+ as long as the last API V2 read did not contain card data of its own. This
 * fallback runs on every cycle, so the card energy never freezes at the value read at adapter
 * start (#889).
 *
 * @param hardwareMin3 Charger is gen 3+ (API V2 answered)
 * @param rfidFromV2 The last API V2 read delivered card data (`parseRfidCardsV2` returned a list)
 * @returns `true` when the API V1 RFID keys (`rca…`, `eca…`) should be parsed
 */
export function rfidCardsFromV1(hardwareMin3: boolean, rfidFromV2: boolean): boolean {
	return !hardwareMin3 || !rfidFromV2;
}

/**
 * HTTP API a charger is read and controlled with.
 *
 * - `v1`: HTTP API v1 (`/status`, `/mqtt`) for all reads and writes, plus HTTP API v2 on gen 3+ for
 *   phase switching, force state, RFID and other extras - the behaviour of all versions before #939.
 * - `v2`: HTTP API v2 only (`/api/status`, `/api/set`), for chargers without API v1 such as the
 *   go-e Charger CORE / PRO (firmware 60.x, #939).
 */
export type ChargerApiMode = "v1" | "v2";

/** API V2 keys requested to detect whether a charger answers on HTTP API v2 at all */
export const API_V2_PROBE_KEYS: readonly string[] = ["fwv", "typ"];

/**
 * API V2 keys read every cycle from a charger without API V1. These are the keys of the regular API V2
 * read plus the ones that replace API V1 data: `acs` (access control, the API V2 counterpart of `ast`)
 * and `cll` (current limits, holds the cable current limit). `ast`, `cbl` and `cards` are not requested:
 * the go-e CORE 60.4 has none of them; {@link normalizeStatusV2} derives `ast` and `cbl` from `acs` and
 * `cll`. The CORE silently ignores unknown keys (`filter=fwv,ast` answers `{"fwv":"60.4"}`). The cause
 * of an earlier HTTP 400 on a CORE 60.4 is unknown; the unfiltered retry is a safety net (#939). The
 * full filter is {@link API_V2_ONLY_FILTER_KEYS}. The diagnostic datapoints (#922) add the keys of
 * {@link DIAGNOSTIC_V2_ONLY_KEYS} (only `err`, which the CORE 60.4 reports); other diagnostic keys stay out
 * because that charger does not have them.
 */
export const API_V2_ONLY_STATUS_KEYS: readonly string[] = [
	"alw",
	"frc",
	"modelStatus",
	"mptwt",
	"acu",
	"eto",
	"wh",
	"amp",
	"rbc",
	"rbt",
	"car",
	"pha",
	"fwv",
	"nrg",
	"psm",
	"typ",
	"fhz",
	"trx",
	"acs",
	"ama",
	"cll",
	"mca",
	// diagnostic datapoints (#922): the error code
	...DIAGNOSTIC_V2_ONLY_KEYS,
];

/** RFID card keys of firmware 60.0+ (`c<i>n/e/i`), without the `cards` array that firmware 60.0 removed */
export const RFID_V2_CARD_SLOT_KEYS: readonly string[] = RFID_V2_FILTER_KEYS.filter(key => key !== "cards");

/** Filter of the read of a charger without API V1: {@link API_V2_ONLY_STATUS_KEYS} plus the RFID card slots */
export const API_V2_ONLY_FILTER_KEYS: readonly string[] = [...API_V2_ONLY_STATUS_KEYS, ...RFID_V2_CARD_SLOT_KEYS];

/**
 * API V2 status keys requested from a gen 3+ charger that also supports API V1 (e.g. HOMEfix V3, Gemini).
 * Covers every field needed by both `ParseStatusAPIV1` (via {@link statusV1FromV2}) and `ParseStatusAPIV2`
 * so a single HTTP GET per cycle suffices instead of polling both `/status` and `/api/status`.
 * Includes `acs` and `cll` alongside `ast` and `cbl` so {@link normalizeStatusV2} handles firmware 60.x
 * fallbacks seamlessly.
 */
export const API_V2_STATUS_KEYS: readonly string[] = [
	"alw",
	"frc",
	"modelStatus",
	"mptwt",
	"acu",
	"eto",
	"wh",
	"amp",
	"rbc",
	"rbt",
	"car",
	"pha",
	"fwv",
	"nrg",
	"psm",
	"typ",
	"fhz",
	"trx",
	"ast",
	"acs",
	"ama",
	"cbl",
	"cll",
	"mca",
];

/** Full API V2 status filter for gen 3+ chargers that also have API V1 (status + RFID + diagnostics) */
export const API_V2_FILTER_KEYS: readonly string[] = [...API_V2_STATUS_KEYS, ...RFID_V2_FILTER_KEYS, ...DIAGNOSTIC_V2_KEYS];

/**
 * URL of the status read of a gen 3+ charger that also supports API V1.
 *
 * @param ipAddress IP address (and optional port) of the charger
 * @param unfiltered read the full status without a filter (after the charger refused the filter)
 * @returns the `/api/status` URL
 */
export function apiV2StatusUrl(ipAddress: string, unfiltered: boolean): string {
	return unfiltered ? `http://${ipAddress}/api/status` : `http://${ipAddress}/api/status?filter=${API_V2_FILTER_KEYS.join(",")}`;
}

/**
 * URL of the status read of a charger without API V1.
 *
 * @param ipAddress IP address (and optional port) of the charger
 * @param unfiltered read the full status without a filter (after the charger refused the filter)
 * @returns the `/api/status` URL
 */
export function apiV2OnlyStatusUrl(ipAddress: string, unfiltered: boolean): string {
	return unfiltered ? `http://${ipAddress}/api/status` : `http://${ipAddress}/api/status?filter=${API_V2_ONLY_FILTER_KEYS.join(",")}`;
}

/**
 * Whether a failed primary API V2 poll on a charger that also supports API V1 should fall back to
 * API V1 (`/status`) rather than marking the charger unreachable immediately.
 *
 * Only HTTP 404 (HTTP API v2 disabled in the go-e app) and 401/403 (HTTP API v2 password-protected)
 * indicate that the charger itself is reachable while API V2 is unavailable. Network timeouts and
 * connection errors mean the charger is unreachable on both APIs, so an immediate V1 retry would only
 * double the timeout delay.
 *
 * @param error error caught around the API V2 request
 * @returns true when the adapter should clear `HardwareMin3` and fall back to API V1
 */
export function shouldFallbackApiV2ToV1(error: unknown): boolean {
	const status = httpStatusOf(error);
	return status === 404 || status === 401 || status === 403;
}

/**
 * Whether a failed filtered read of a charger without API V1 is retried without a filter: only for HTTP
 * 400. A safety net: a go-e CORE 60.4 answered an earlier filter with HTTP 400; the cause is unknown,
 * and unknown keys are ignored otherwise (#939). Timeouts, connection
 * problems and other HTTP errors are a different problem that an unfiltered read does not solve.
 *
 * @param error error of the filtered read
 * @param unfiltered whether the read already was unfiltered
 * @returns true to retry once without filter
 */
export function retryApiV2Unfiltered(error: unknown, unfiltered: boolean): boolean {
	return !unfiltered && httpStatusOf(error) === 400;
}

/** API V2 detection is retried every this many cycles for a charger that never answered since adapter start */
export const API_DETECT_RETRY_CYCLES = 6;

/**
 * Fills the API V2 keys some firmware does not report from their equivalents, without changing the
 * input. Firmware 60.4 of the go-e CORE (#939) reports no `ast` and no `cbl`:
 * - `ast` (access state) falls back to `acs` (access control setting) - only for 0 = open and 1 = RFID/App
 *   needed, which mean the same in both. `acs` 2 is "EVCMS" on firmware 60.4, while API V1 `ast` 2 means
 *   "electricity price / automatic", so it is not mapped.
 * - `cbl` (cable current limit) falls back to `cll.cableCurrentLimit`
 *
 * @param status API V2 status object
 * @returns a shallow copy with the fallbacks applied
 */
export function normalizeStatusV2(status: Record<string, unknown>): Record<string, unknown> {
	const normalized: Record<string, unknown> = { ...status };
	if ((normalized.ast === undefined || normalized.ast === null) && (status.acs === 0 || status.acs === 1)) {
		normalized.ast = status.acs;
	}
	const currentLimits = status.cll;
	if ((normalized.cbl === undefined || normalized.cbl === null) && typeof currentLimits === "object" && currentLimits !== null) {
		const cableLimit = (currentLimits as Record<string, unknown>).cableCurrentLimit;
		if (typeof cableLimit === "number" && Number.isFinite(cableLimit)) {
			normalized.cbl = cableLimit;
		}
	}
	return normalized;
}

/** API V1 shaped status built from an API V2 status, see {@link statusV1FromV2} */
export interface StatusV1FromV2 {
	/** reboot counter */
	rbc: number;
	/** time since boot in ms */
	rbt: number;
	/** car state as API V1 string ("0" = unknown/error) */
	car: string;
	/** requested current in A */
	amp: number;
	/** API V2 has no volatile current - the requested current is reported instead */
	amx: number;
	/** charge release as API V1 string ("1" / "0"), `""` when unknown */
	alw: string;
	/** API V1 phase bit field (bits 0-2 after, bits 3-5 before the contactor) */
	pha: number;
	/** total energy in 0.1 kWh */
	eto: number;
	/** API V1 energy array (currents in 0.1 A, phase powers in 0.1 kW, total power in 0.01 kW) */
	nrg: number[];
	/** firmware version */
	fwv: string;
	/** access state */
	ast?: number;
	/** absolute maximum current in A */
	ama?: number;
	/** cable current limit in A */
	cbl?: number;
	/** API V2 has no `uby`; the authorizing card comes from `trx` */
	uby?: undefined;
}

/**
 * Converts an API V2 phase array into the API V1 phase bit field. API V2 reports six flags: L1-L3
 * after the contactor (index 0-2) and L1-L3 before it (index 3-5), which are exactly bits 0-5 of API V1.
 *
 * NOTE: go-e does not document the layout of the API V2 array (the key list only says "phases"). The
 * order is taken from the documented API V1 / Modbus bit field (0b00ABCDEF, F = L1 after the contactor)
 * and fits the only real reading so far: an idle go-e CORE 60.4 with `[false,false,false,true,true,true]`
 * (supply present, contactor open).
 *
 * @param pha `pha` of the API V2 status (array of booleans); an API V1 number is passed through
 * @returns the API V1 bit field, 0 when unknown
 */
export function phaseFlagsFromV2(pha: unknown): number {
	if (typeof pha === "number" && Number.isInteger(pha) && pha >= 0) {
		return pha;
	}
	if (!Array.isArray(pha)) {
		return 0;
	}
	return pha.slice(0, 6).reduce((flags: number, active: unknown, index: number) => (active === true || active === 1 ? flags | (1 << index) : flags), 0);
}

/**
 * Converts the API V2 `nrg` array into the units of API V1, so the existing API V1 parsing can be
 * reused unchanged. Both have the same layout - U L1-L3, N (V), I L1-L3 (A), P L1-L3, N, total, pf
 * L1-L3, N - but API V1 reports currents in 0.1 A, phase powers in 0.1 kW and the total power in 0.01 kW,
 * while API V2 uses A and W. API V2 reports floats (e.g. 6486.381836 W, 9.52499962 A), so the converted
 * currents and powers are rounded to the integer steps of API V1 - the states then show the same
 * resolution as on API V1 chargers (power in 10 W steps, currents in 0.1 A). Voltages are passed on
 * unrounded: {@link phaseVoltagesFromNrg} rounds them to 0.01 V, as for the floats of a Gemini's API V1.
 *
 * NOTE: the go-e API V2 documentation names the order of the entries but no units. V, A and W are what
 * evcc and real chargers use. The power factors (index 12-15, `%` in API V1) are passed through
 * unscaled - their API V2 unit is not documented, and the adapter does not use them.
 *
 * @param nrg `nrg` of the API V2 status
 * @returns the array in API V1 units; entries that are not numbers become `NaN`
 */
export function nrgV1FromV2(nrg: unknown[]): number[] {
	return nrg.map((raw, index) => {
		const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
		if (!Number.isFinite(value)) {
			return Number.NaN;
		}
		if (index >= 4 && index <= 6) {
			return Math.round(value * 10); // A -> 0.1 A
		}
		if (index >= 7 && index <= 10) {
			return Math.round(value / 100); // W -> 0.1 kW
		}
		if (index === 11) {
			return Math.round(value / 10); // W -> 0.01 kW
		}
		return value;
	});
}

/**
 * Builds an API V1 shaped status from an API V2 status, for chargers without API V1 (#939). The API V1
 * parsing then writes exactly the same states with the same units as for every other charger.
 *
 * @param status API V2 status object (after {@link normalizeStatusV2})
 * @returns the API V1 shaped status
 * @throws {Error} when the status has no `nrg` array (not a usable charger status)
 */
export function statusV1FromV2(status: Record<string, unknown>): StatusV1FromV2 {
	if (!Array.isArray(status.nrg)) {
		throw new Error("API V2 status without nrg array");
	}
	const alw = status.alw === true || status.alw === 1 ? "1" : status.alw === false || status.alw === 0 ? "0" : "";
	const eto = Number(status.eto);
	const optionalNumber = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
	return {
		rbc: Number(status.rbc),
		rbt: Number(status.rbt),
		car: typeof status.car === "number" || typeof status.car === "string" ? String(status.car) : "0",
		amp: Number(status.amp),
		amx: Number(status.amp),
		alw,
		pha: phaseFlagsFromV2(status.pha),
		eto: status.eto === null || status.eto === undefined || !Number.isFinite(eto) ? Number.NaN : eto / 100, // Wh -> 0.1 kWh
		nrg: nrgV1FromV2(status.nrg as unknown[]),
		fwv: typeof status.fwv === "string" ? status.fwv : typeof status.fwv === "number" ? String(status.fwv) : "",
		ast: optionalNumber(status.ast),
		ama: optionalNumber(status.ama),
		cbl: optionalNumber(status.cbl),
	};
}

/** One write to a charger over HTTP API v2 (`/api/set?<key>=<value>`). */
export interface ApiV2Write {
	/** API V2 key */
	key: "frc" | "amp" | "trx";
	/** value to write */
	value: number;
}

/**
 * Translates a charger command into its HTTP API v2 write. API V2 has no writable `alw` and no `amx`:
 * the charge release is given with force state "on" and withdrawn with force state "off" - which is
 * what an API V1 `alw` write does on gen 3+ chargers - and the current is written to `amp`. Force state
 * "neutral", where the charger decides by itself, is never written.
 *
 * @param command command from {@link buildChargerCommands}
 * @returns the API V2 key and value to write
 */
export function apiV2WriteFor(command: ChargerCommand): ApiV2Write {
	if (command.parameter === "alw") {
		return { key: "frc", value: command.value === 1 ? FORCE_STATE_ON : FORCE_STATE_OFF };
	}
	return { key: "amp", value: command.value };
}

/**
 * Whether the charger accepted an HTTP API v2 write. `/api/set` answers with a JSON object holding
 * `true` for every accepted key, or an error message string.
 *
 * @param responseData raw response body of `/api/set`
 * @param key the key that was written
 * @returns `null` when accepted, otherwise the reason as text
 */
export function apiV2WriteRejection(responseData: unknown, key: string): string | null {
	let result: unknown = responseData;
	if (typeof responseData === "string") {
		try {
			result = JSON.parse(responseData);
		} catch {
			return `invalid answer ${JSON.stringify(responseData.slice(0, 100))}`;
		}
	}
	if (typeof result !== "object" || result === null) {
		return `invalid answer ${JSON.stringify(result)}`;
	}
	const value = (result as Record<string, unknown>)[key];
	return value === true ? null : `answer ${JSON.stringify(value ?? null)}`;
}

/**
 * HTTP status code of a failed charger request, when the charger answered at all.
 *
 * @param error error caught around a charger request
 * @returns the HTTP status, or `null` for timeouts, connection problems and other errors
 */
export function httpStatusOf(error: unknown): number | null {
	if (typeof error !== "object" || error === null) {
		return null;
	}
	const status = (error as { response?: { status?: unknown } }).response?.status;
	return typeof status === "number" && Number.isInteger(status) ? status : null;
}

/**
 * Explains an HTTP error status the charger answered with. A charger that answers with an HTTP status
 * is reachable, so asking to verify its IP address would point in the wrong direction.
 *
 * @param status HTTP status from {@link httpStatusOf}
 * @param api which HTTP API was called
 * @returns the hint, or `null` when there was no HTTP answer
 */
export function describeApiHttpError(status: number | null, api: ChargerApiMode): string | null {
	if (status === null) {
		return null;
	}
	const apiName = api === "v1" ? "HTTP API v1" : "HTTP API v2";
	if (status === 401 || status === 403) {
		return `the charger refuses access to its ${apiName} (HTTP ${status}) - probably password protection (hsa, not documented by go-e). Authentication of the local HTTP API is not supported by the adapter yet - allow local API access without password in the go-e app if possible`;
	}
	if (status === 404) {
		return api === "v1"
			? `the charger does not offer ${apiName} (HTTP 404) - enable "HTTP API v1" in the go-e app. Chargers without API v1 (e.g. go-e CORE / PRO) are used over API v2 automatically when "HTTP API v2" is enabled`
			: `the charger does not offer ${apiName} (HTTP 404) - enable "HTTP API v2" in the go-e app`;
	}
	return `the charger answered ${apiName} with HTTP ${status}`;
}

/** go-e API V2 `modelStatus` "NotChargingBecauseAccessControlWait": the charger waits for an RFID card or the app */
export const MODEL_STATUS_ACCESS_CONTROL_WAIT = 2;

/** car states with a vehicle plugged in: 2 = charging, 3 = waiting for the car, 4 = charge finished */
const CAR_STATES_PLUGGED_IN: readonly number[] = [2, 3, 4];

/**
 * Whether a charger refuses to charge because it waits for RFID/app authorization. go-e: "force state
 * is only considered after the authentication is either disabled, or enabled and authenticated"
 * (go-eCharger-API-v2 issue #218), so a force state "on" cannot start such a charger.
 *
 * @param modelStatus `modelStatus` of the last API V2 read (`NaN` when unknown)
 * @returns true while the charger waits for authorization
 */
export function waitsForAuthorization(modelStatus: number): boolean {
	return modelStatus === MODEL_STATUS_ACCESS_CONTROL_WAIT;
}

/** Inputs of {@link apiV2AuthorizeWrite} */
export interface ApiV2AuthorizeInput {
	/** the instance option "start transaction without RFID" of this charger */
	enabled: boolean;
	/** API the charger is used with */
	apiMode: ChargerApiMode;
	/** `trx` of the last API V2 read: `null` = no transaction, `undefined` = not reported */
	transaction: number | null | undefined;
	/** car state of the last read */
	carState: number;
}

/**
 * The write that starts a charging transaction without an RFID card (`trx=0`) before a charge release
 * on a charger that is used over API V2 only (#939). go-e documents `trx` as "null when no transaction,
 * 0 when without card"; writing 0 starts a transaction like the app does, and the charger clears it
 * when the vehicle is unplugged.
 *
 * This bypasses the RFID/app access protection of the charger, so it is only sent when the user enabled
 * it for the charger, for a charge release (`alw` 1), while no transaction runs and a vehicle is plugged in.
 *
 * @param command charger command about to be sent
 * @param input state of the charger and the option
 * @returns the `trx` write to send before the release, or `null`
 */
export function apiV2AuthorizeWrite(command: ChargerCommand, input: ApiV2AuthorizeInput): ApiV2Write | null {
	if (!input.enabled || input.apiMode !== "v2" || command.parameter !== "alw" || command.value !== 1) {
		return null;
	}
	if (input.transaction !== null || !CAR_STATES_PLUGGED_IN.includes(input.carState)) {
		return null;
	}
	return { key: "trx", value: 0 };
}

/**
 * The rejection a charger sent with an HTTP error status on an API V2 write. go-e answers `/api/set` with
 * a JSON object holding `true` or an error text per key; the HTTP status of a rejection is not documented.
 *
 * @param error error caught around an `/api/set` request
 * @param key the written key
 * @returns the rejection text, or `null` when the error carries no JSON answer for the key
 */
export function apiV2ErrorRejection(error: unknown, key: string): string | null {
	const status = httpStatusOf(error);
	if (status === null) {
		return null;
	}
	const data = (error as { response?: { data?: unknown } }).response?.data;
	let result: unknown = data;
	if (typeof data === "string") {
		try {
			result = JSON.parse(data);
		} catch {
			return null;
		}
	}
	if (typeof result !== "object" || result === null || !(key in result)) {
		return null;
	}
	const rejection = apiV2WriteRejection(result, key);
	return rejection === null ? null : `HTTP ${status}, ${rejection}`;
}

/** Keys every API V1 `/status` answer has; a charger only counts as having API V1 when its answer has them */
export const API_V1_STATUS_KEYS: readonly string[] = ["car", "amp", "fwv"];

/**
 * Whether an answer to `/status` is a real API V1 status. The go-e CORE (firmware 60.4, #939) has no
 * API V1 and answers `/status` with the text "The WebSocket handshake Upgrade field is missing" -
 * possibly even with HTTP 200 - and other firmware may answer with JSON that is not an API V1 status.
 *
 * @param data raw response body of `/status` (string) or an already parsed value
 * @returns true only for a JSON object holding all of {@link API_V1_STATUS_KEYS}
 */
export function isStatusV1Answer(data: unknown): boolean {
	let result: unknown = data;
	if (typeof data === "string") {
		try {
			result = JSON.parse(data);
		} catch {
			return false;
		}
	}
	if (typeof result !== "object" || result === null || Array.isArray(result)) {
		return false;
	}
	return API_V1_STATUS_KEYS.every(key => key in result);
}

/** go-e `psm` value of the charger's own automatic phase switching (shown as "auto" in the go-e app) */
export const PHASE_SWITCH_MODE_CHARGER_AUTO = 0;

/**
 * Phase count the charger charges with as far as the automatic switching is concerned: the fixed
 * phase mode it reports, or - while it switches the phases itself (`psm` 0) - the phases in use.
 * The phase write still compares with the fixed mode, so `psm` 0 is always converted to 1 or 2.
 *
 * @param enabledPhases Fixed phase count from `psm` (1 or 3, 0 for `psm` 0 or unknown)
 * @param phaseSwitchMode `psm` the charger reports (`NaN` if unknown)
 * @param activePhases Phases in use, see {@link activePhasesFromFlags}
 * @returns 1 or 3, or 0 if unknown (e.g. `psm` 0 while the contactor is open)
 */
export function phasesInUse(enabledPhases: number, phaseSwitchMode: number, activePhases: number): number {
	if (enabledPhases === 1 || enabledPhases === 3) {
		return enabledPhases;
	}
	return phaseSwitchMode === PHASE_SWITCH_MODE_CHARGER_AUTO && (activePhases === 1 || activePhases === 3) ? activePhases : 0;
}

/**
 * Number of phases the charger charges on: API V1 `pha` bits 0-2 (L1-L3 after the contactor).
 *
 * @param pha API V1 `pha` bit field
 * @returns 0-3, 0 while the contactor is open or the value is unknown
 */
export function activePhasesFromFlags(pha: unknown): number {
	const flags = Number(pha);
	return Number.isInteger(flags) && flags >= 0 ? [1, 2, 4].filter(bit => (flags & bit) !== 0).length : 0;
}

/**
 * Value of the state `Power.EnabledPhases`: the fixed phase mode of the charger, or - while the charger
 * switches the phases itself (`psm` 0) - the phases it charges on. The internal phase count used to
 * decide phase writes stays the fixed mode (0 for `psm` 0).
 *
 * @param psm `psm` the charger reports (1 = one phase, 2 = three phases, 0 = automatic)
 * @param activePhases phases in use, see {@link activePhasesFromFlags}
 * @returns 1 or 3 for a fixed mode, otherwise the phases in use (0 while idle)
 */
export function enabledPhasesState(psm: unknown, activePhases: number): number {
	if (psm === 1) {
		return 1;
	}
	if (psm === 2) {
		return 3;
	}
	return activePhases;
}

/**
 * Whether to log that a phase write overrides the charger's own automatic phase switching (`psm` 0).
 * The adapter overrides it on purpose; the hint is logged once until the charger reports another
 * `psm` and then automatic mode again (e.g. re-enabled in the go-e app).
 *
 * @param psm `psm` the charger last reported
 * @param alreadyLogged whether the hint was logged for the current automatic period
 * @returns true to log the hint now
 */
export function phaseAutoOverrideNotice(psm: unknown, alreadyLogged: boolean): boolean {
	return psm === PHASE_SWITCH_MODE_CHARGER_AUTO && !alreadyLogged;
}
