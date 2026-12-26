import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import axios, { AxiosError, type AxiosAdapter, type AxiosResponse } from "axios";
import { attachHttpDebugLog, httpBodyLength, httpFailureLine, httpRequestLine, httpResponseLine, HTTP_DEBUG_BODY_LIMIT } from "./lib/httpDebugLog";
import { ProjectUtils } from "./lib/projectUtils";
import type * as utils from "@iobroker/adapter-core";
import {
	buildChargerCommands,
	CAR_STATE_FINISHED,
	enforceOffState,
	FORCE_STATE_ON,
	mayWritePhaseSwitch,
	PHASE_SWITCH_DOWN_DELAY_MS,
	PHASE_SWITCH_UP_DELAY_MS,
	phaseSwitchDwellCycles,
	phaseSwitchStartsWait,
	planningPhases,
	phasesInUse,
	FORCE_STATE_NEUTRAL,
	releaseReadback,
	calculateOptimalChargeCurrent,
	chargePowerFromStatusV1,
	chargerPauseMs,
	DEFAULT_PHASE_TOGGLE_WAIT_MS,
	type ChargeNowEndInput,
	carryCurrentOverPhaseSwitch,
	type ChargeManagerControllerInput,
	decideChargeManager,
	decideChargeManagerFleet,
	decideChargeNowEnd,
	decideIdleRelease,
	decidePhaseSwitch,
	decisionAfterPhaseSwitch,
	type ChargeManagerDecision,
	describeHold,
	dropUnchangedChargerCommands,
	effectiveCurrentDemand,
	evaluateBatteryAvailability,
	holdRejectedRelease,
	type FleetParticipant,
	gridFrequencyFromStatus,
	limitTotalCurrent,
	validateMaxAmpTotal,
	parseWallboxIndex,
	isConnectionError,
	wallboxLabel,
	connectionTransition,
	LIVE_WALLBOX_STATES,
	isVehicleDisconnected,
	isVehiclePluggedIn,
	IDLE_CHARGE_POWER,
	type IdleReleaseInput,
	MAX_AMP_TOTAL,
	MAX_CHARGE_CURRENT,
	MIN_CHARGE_CURRENT,
	RECLAIM_DELAY_CYCLES,
	type TotalCurrentParticipant,
	PHASE_SWITCH_DELAY_CYCLES,
	PHASE_MODE_AUTO,
	autoPhaseSupported,
	phaseModeOf,
	PHASE_SWITCH_HYSTERESIS,
	phaseModeToSend,
	resolvePhaseModeWrite,
	phaseVoltagesFromNrg,
	PHASE_VOLTAGE,
	RELEASE_RETRY_INTERVAL,
	RELEASE_RETRY_LIMIT,
	resolveStartChargeCurrent,
	resolveWallboxCurrentLimits,
	seedChargeManagerState,
	SHUTDOWN_DELAY_CYCLES,
	START_CHARGE_CURRENT,
	stepChargeCurrent,
	requestedAllowAfter,
	updateReleaseRejects,
	updateShutdownDelay,
	withdrawReleaseWithModesOff,
	acceptGridMeterState,
	calculateAvailableSurplusPower,
	evaluateGridMeterReading,
	negatePowerValue,
	resolveGridInputMode,
	surplusInputsFromGridMeter,
	parseRfidCardsV1,
	parseRfidCardsV2,
	rfidCardsFromV1,
	RFID_V2_FILTER_KEYS,
	API_V2_ONLY_STATUS_KEYS,
	API_V2_PROBE_KEYS,
	apiV2WriteFor,
	apiV2WriteRejection,
	describeApiHttpError,
	FORCE_STATE_OFF,
	httpStatusOf,
	normalizeStatusV2,
	nrgV1FromV2,
	phaseFlagsFromV2,
	statusV1FromV2,
	apiV2AuthorizeWrite,
	apiV2ErrorRejection,
	waitsForAuthorization,
	MODEL_STATUS_ACCESS_CONTROL_WAIT,
	isStatusV1Answer,
	API_V2_ONLY_FILTER_KEYS,
	RFID_V2_CARD_SLOT_KEYS,
	apiV2OnlyStatusUrl,
	apiV2StatusUrl,
	retryApiV2Unfiltered,
	activePhasesFromFlags,
	enabledPhasesState,
	phaseAutoOverrideNotice,
	PHASE_SWITCH_MODE_CHARGER_AUTO,
} from "./lib/chargeManagerUtils";

describe("ChargeManager safety helpers", () => {
	describe("calculateOptimalChargeCurrent", () => {
		const validInput = {
			solarPower: 6000,
			houseConsumption: 1000,
			chargerPower: 0,
			subtractChargerPower: false,
			batterySoc: 70,
			minBatterySoc: 70,
			batteryMode: "priority" as const,
			reservePower: 100,
			maximumBatteryBonus: 2000,
			maximumChargeCurrent: MAX_CHARGE_CURRENT,
			phases: 1,
		};

		it("clamps insufficient surplus to an internal 0 A target", () => {
			assert.equal(
				calculateOptimalChargeCurrent({
					...validInput,
					solarPower: 0,
				}),
				0,
			);
		});

		it("clamps high surplus to the maximum charging current", () => {
			assert.equal(
				calculateOptimalChargeCurrent({
					...validInput,
					solarPower: 20_000,
				}),
				MAX_CHARGE_CURRENT,
			);
		});

		it("rejects an unknown phase count instead of calculating Infinity", () => {
			assert.equal(
				calculateOptimalChargeCurrent({
					...validInput,
					phases: 0,
				}),
				null,
			);
		});

		it("rejects non-finite and out-of-range inputs", () => {
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, solarPower: Number.NaN }), null);
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, batterySoc: 101 }), null);
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, minBatterySoc: -1 }), null);
		});

		it("handles a 100% minimum battery SOC without division by zero", () => {
			// 6000 - 1000 - 100 W reserve = 4900 W -> floor(4900 / 230) = 21 A (below the 32 A ceiling)
			assert.equal(
				calculateOptimalChargeCurrent({
					...validInput,
					batterySoc: 100,
					minBatterySoc: 100,
				}),
				21,
			);
		});

		it("adds charger consumption when it is included in household consumption", () => {
			assert.equal(
				calculateOptimalChargeCurrent({
					...validInput,
					solarPower: 100,
					houseConsumption: 0,
					chargerPower: 2300,
					subtractChargerPower: true,
				}),
				10,
			);
			assert.equal(
				calculateOptimalChargeCurrent({
					...validInput,
					solarPower: 100,
					houseConsumption: 0,
					chargerPower: 2300,
					subtractChargerPower: false,
				}),
				0,
			);
		});

		it("uses the configurable grid reserve", () => {
			// reserve 0 keeps the full 460 W surplus -> 2 A
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, solarPower: 460, houseConsumption: 0, reservePower: 0 }), 2);
			// a 460 W reserve cancels a 460 W surplus -> 0 A
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, solarPower: 460, houseConsumption: 0, reservePower: 460 }), 0);
		});

		it("scales the battery bonus with the configurable maximum", () => {
			const base = { ...validInput, solarPower: 0, houseConsumption: 0, batterySoc: 100, minBatterySoc: 50, reservePower: 0 };
			// no bonus -> no battery offset -> 0 A
			assert.equal(calculateOptimalChargeCurrent({ ...base, maximumBatteryBonus: 0 }), 0);
			// a 2300 W bonus is fully released at 100 % SOC -> 10 A
			assert.equal(calculateOptimalChargeCurrent({ ...base, maximumBatteryBonus: 2300 }), 10);
		});

		it("applies the battery bonus only in priority mode", () => {
			const base = { ...validInput, solarPower: 100, houseConsumption: 0, batterySoc: 100, reservePower: 100 };
			// priority releases the full 2000 W bonus at 100 % SOC -> 8 A
			assert.equal(calculateOptimalChargeCurrent({ ...base, batteryMode: "priority" }), 8);
			// minimumSoc keeps the battery power for the house -> no surplus
			assert.equal(calculateOptimalChargeCurrent({ ...base, batteryMode: "minimumSoc" }), 0);
			// disabled needs no SOC at all
			assert.equal(calculateOptimalChargeCurrent({ ...base, batteryMode: "disabled", batterySoc: null }), 0);
		});

		it("rejects a missing SOC only in the battery-aware modes", () => {
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, batterySoc: null }), null);
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, batteryMode: "minimumSoc", batterySoc: null }), null);
			assert.notEqual(calculateOptimalChargeCurrent({ ...validInput, batteryMode: "disabled", batterySoc: null }), null);
		});

		it("never turns the battery bonus into a penalty below the minimum SOC", () => {
			// 40 % SOC against a 70 % minimum would give a negative offset without the clamp
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, solarPower: 2400, houseConsumption: 0, reservePower: 0, batterySoc: 40 }), 10);
		});

		it("rejects a negative grid reserve or battery bonus", () => {
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, reservePower: -1 }), null);
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, maximumBatteryBonus: -1 }), null);
		});

		it("clamps to the configurable maximum charging current", () => {
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, solarPower: 20_000, maximumChargeCurrent: 10 }), 10);
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, solarPower: 20_000, maximumChargeCurrent: 32 }), 32);
		});

		it("rejects an invalid maximum charging current", () => {
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, maximumChargeCurrent: MIN_CHARGE_CURRENT - 1 }), null);
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, maximumChargeCurrent: MAX_CHARGE_CURRENT + 1 }), null);
			assert.equal(calculateOptimalChargeCurrent({ ...validInput, maximumChargeCurrent: 12.5 }), null);
		});

		it("accepts a per-wallbox maximum below the start current", () => {
			// an 8 A coded cable or a per-box maximum of 8 A is a valid limit, not invalid input
			for (let maximum = MIN_CHARGE_CURRENT; maximum < START_CHARGE_CURRENT; maximum++) {
				assert.equal(calculateOptimalChargeCurrent({ ...validInput, solarPower: 20_000, maximumChargeCurrent: maximum }), maximum);
			}
		});
	});

	describe("evaluateBatteryAvailability", () => {
		const validInput = {
			mode: "priority" as const,
			batterySoc: 70,
			minimumBatterySoc: 70,
			batterySocAgeMs: 0,
			maximumAgeSeconds: 300,
			hysteresis: 2,
			wasReady: false,
		};

		it("does not require a battery state in disabled mode", () => {
			assert.deepEqual(
				evaluateBatteryAvailability({
					...validInput,
					mode: "disabled",
					batterySoc: null,
					minimumBatterySoc: Number.NaN,
					batterySocAgeMs: null,
				}),
				{ ready: true, reason: "disabled", batterySoc: null },
			);
		});

		it("fails safe for missing and stale battery data", () => {
			assert.equal(evaluateBatteryAvailability({ ...validInput, batterySoc: null }).reason, "invalid");
			assert.equal(evaluateBatteryAvailability({ ...validInput, batterySocAgeMs: 300_001 }).reason, "stale");
		});

		it("retains readiness within the configured SOC hysteresis", () => {
			assert.equal(evaluateBatteryAvailability({ ...validInput, batterySoc: 69 }).ready, false);
			assert.equal(evaluateBatteryAvailability({ ...validInput, batterySoc: 70 }).ready, true);
			assert.equal(evaluateBatteryAvailability({ ...validInput, batterySoc: 68, wasReady: true }).ready, true);
			assert.equal(evaluateBatteryAvailability({ ...validInput, batterySoc: 67.9, wasReady: true }).ready, false);
		});

		it("allows disabling the age limit without accepting invalid SOC values", () => {
			assert.equal(evaluateBatteryAvailability({ ...validInput, batterySocAgeMs: null, maximumAgeSeconds: 0 }).ready, true);
			assert.equal(evaluateBatteryAvailability({ ...validInput, batterySoc: 101, maximumAgeSeconds: 0 }).reason, "invalid");
		});
	});

	describe("resolveWallboxCurrentLimits", () => {
		const base = {
			installationMaxCurrent: 32,
			configuredMaxCurrent: 0,
			configuredMinCurrent: 0,
			hardwareMaxCurrent: null,
			hardwareMinCurrent: null,
		};

		it("falls back to the installation limit and the technical floor when nothing else is set", () => {
			assert.deepEqual(resolveWallboxCurrentLimits(base), { minCurrent: MIN_CHARGE_CURRENT, maxCurrent: 32 });
		});

		it("lets the user throttle a single box below the installation limit", () => {
			assert.deepEqual(resolveWallboxCurrentLimits({ ...base, configuredMaxCurrent: 10 }), { minCurrent: MIN_CHARGE_CURRENT, maxCurrent: 10 });
		});

		it("never lets a per-box maximum exceed the installation limit", () => {
			assert.equal(resolveWallboxCurrentLimits({ ...base, installationMaxCurrent: 16, configuredMaxCurrent: 32 }).maxCurrent, 16);
		});

		it("takes the tightest of installation, user and hardware maxima", () => {
			assert.equal(resolveWallboxCurrentLimits({ ...base, installationMaxCurrent: 32, configuredMaxCurrent: 20, hardwareMaxCurrent: 16 }).maxCurrent, 16);
		});

		it("raises the minimum to the highest of user and hardware minima", () => {
			assert.equal(resolveWallboxCurrentLimits({ ...base, configuredMinCurrent: 8 }).minCurrent, 8);
			assert.equal(resolveWallboxCurrentLimits({ ...base, hardwareMinCurrent: 10 }).minCurrent, 10);
			assert.equal(resolveWallboxCurrentLimits({ ...base, configuredMinCurrent: 8, hardwareMinCurrent: 10 }).minCurrent, 10);
		});

		it("never lets the minimum exceed the resolved maximum", () => {
			assert.deepEqual(resolveWallboxCurrentLimits({ ...base, configuredMaxCurrent: 10, configuredMinCurrent: 16 }), { minCurrent: 10, maxCurrent: 10 });
		});

		it("treats 0 and invalid bounds as not set", () => {
			assert.deepEqual(resolveWallboxCurrentLimits({ ...base, configuredMaxCurrent: 0, configuredMinCurrent: 0 }), {
				minCurrent: MIN_CHARGE_CURRENT,
				maxCurrent: 32,
			});
			assert.deepEqual(resolveWallboxCurrentLimits({ ...base, hardwareMaxCurrent: 0, hardwareMinCurrent: -5 }), {
				minCurrent: MIN_CHARGE_CURRENT,
				maxCurrent: 32,
			});
		});

		it("clamps an out-of-range installation limit to the supported maximum", () => {
			assert.equal(resolveWallboxCurrentLimits({ ...base, installationMaxCurrent: 99 }).maxCurrent, MAX_CHARGE_CURRENT);
			assert.equal(resolveWallboxCurrentLimits({ ...base, installationMaxCurrent: 0 }).maxCurrent, MAX_CHARGE_CURRENT);
		});
	});

	describe("resolveWallboxCurrentLimits across multiple wallboxes", () => {
		// Models several boxes on one shared power supply. The same installation limit and hardware
		// cap must be respected by every box regardless of its own configuration. This is the basis
		// for the future total-installation-current management.

		// helper: resolve the effective max for each box against a shared installation limit / hardware cap
		function resolveMaxima(
			installationMaxCurrent: number,
			configuredMaxima: number[],
			hardwareMaxCurrent: number | null = null,
			hardwareMinCurrent: number | null = null,
		): number[] {
			return configuredMaxima.map(
				configuredMaxCurrent =>
					resolveWallboxCurrentLimits({
						installationMaxCurrent,
						configuredMaxCurrent,
						configuredMinCurrent: 0,
						hardwareMaxCurrent,
						hardwareMinCurrent,
					}).maxCurrent,
			);
		}

		it("caps every box at the shared installation limit and hardware cap (10/16/20, hw 16, system 15)", () => {
			// box 1: own 10 A wins; boxes 2 & 3: clamped to the 15 A installation limit (below the 16 A hardware cap)
			assert.deepEqual(resolveMaxima(15, [10, 16, 20], 16), [10, 15, 15]);
		});

		it("lets the hardware cap tighten boxes below a generous installation limit (system 32, hw 16)", () => {
			// installation allows 32 A, but every box only reports 16 A hardware -> all capped at 16
			assert.deepEqual(resolveMaxima(32, [10, 16, 20], 16), [10, 16, 16]);
		});

		it("respects the installation limit even when both config and hardware are higher (system 11)", () => {
			// a 11 A supply (e.g. a shared breaker) caps all boxes, whatever they request
			assert.deepEqual(resolveMaxima(11, [16, 20, 32], 32), [11, 11, 11]);
		});

		it("mixes hardware caps per box under a shared installation limit (system 20, hw 16/32/11)", () => {
			// box A hw 16, box B hw 32, box C hw 11; all under a 20 A installation limit, no user max
			assert.deepEqual(
				[
					resolveWallboxCurrentLimits({
						installationMaxCurrent: 20,
						configuredMaxCurrent: 0,
						configuredMinCurrent: 0,
						hardwareMaxCurrent: 16,
						hardwareMinCurrent: null,
					}).maxCurrent,
					resolveWallboxCurrentLimits({
						installationMaxCurrent: 20,
						configuredMaxCurrent: 0,
						configuredMinCurrent: 0,
						hardwareMaxCurrent: 32,
						hardwareMinCurrent: null,
					}).maxCurrent,
					resolveWallboxCurrentLimits({
						installationMaxCurrent: 20,
						configuredMaxCurrent: 0,
						configuredMinCurrent: 0,
						hardwareMaxCurrent: 11,
						hardwareMinCurrent: null,
					}).maxCurrent,
				],
				[16, 20, 11],
			);
		});

		it("applies independent per-box minima while sharing the installation maximum (system 20)", () => {
			// box A: user min 8; box B: hardware min 10 (mca); box C: no min -> technical floor
			assert.deepEqual(
				resolveWallboxCurrentLimits({
					installationMaxCurrent: 20,
					configuredMaxCurrent: 0,
					configuredMinCurrent: 8,
					hardwareMaxCurrent: null,
					hardwareMinCurrent: null,
				}),
				{ minCurrent: 8, maxCurrent: 20 },
			);
			assert.deepEqual(
				resolveWallboxCurrentLimits({
					installationMaxCurrent: 20,
					configuredMaxCurrent: 0,
					configuredMinCurrent: 0,
					hardwareMaxCurrent: null,
					hardwareMinCurrent: 10,
				}),
				{ minCurrent: 10, maxCurrent: 20 },
			);
			assert.deepEqual(
				resolveWallboxCurrentLimits({
					installationMaxCurrent: 20,
					configuredMaxCurrent: 0,
					configuredMinCurrent: 0,
					hardwareMaxCurrent: null,
					hardwareMinCurrent: null,
				}),
				{ minCurrent: MIN_CHARGE_CURRENT, maxCurrent: 20 },
			);
		});

		it("clamps a per-box minimum down when the shared supply is very tight (system 8)", () => {
			// a tight 8 A supply: a box asking for min 10 A cannot exceed the 8 A cap
			assert.deepEqual(
				resolveWallboxCurrentLimits({
					installationMaxCurrent: 8,
					configuredMaxCurrent: 0,
					configuredMinCurrent: 10,
					hardwareMaxCurrent: 16,
					hardwareMinCurrent: null,
				}),
				{ minCurrent: 8, maxCurrent: 8 },
			);
		});

		it("keeps a mix of user throttling and hardware caps consistent (system 25)", () => {
			// box A throttled to 12 by user; box B capped to 16 by hardware; box C free -> installation 25
			assert.deepEqual(resolveMaxima(25, [12, 0, 0], null), [12, 25, 25]);
			assert.equal(
				resolveWallboxCurrentLimits({
					installationMaxCurrent: 25,
					configuredMaxCurrent: 0,
					configuredMinCurrent: 0,
					hardwareMaxCurrent: 16,
					hardwareMinCurrent: null,
				}).maxCurrent,
				16,
			);
		});
	});

	describe("decideChargeManager", () => {
		function inputForTarget(targetCurrent: number, currentAmp = targetCurrent, shutdownDelay = 0, phases = 1): ChargeManagerControllerInput {
			return {
				solarPower: targetCurrent * 230 * phases + 100,
				houseConsumption: 0,
				chargerPower: 0,
				subtractChargerPower: false,
				batterySoc: 70,
				minBatterySoc: 70,
				batteryMode: "priority",
				reservePower: 100,
				maximumBatteryBonus: 2000,
				maximumChargeCurrent: MAX_CHARGE_CURRENT,
				minimumChargeCurrent: MIN_CHARGE_CURRENT,
				phases,
				state: { currentAmp, shutdownDelay },
			};
		}

		const boundaryCases = [
			{ current: 5, action: "hold", reason: "shutdown-delay", delay: 1 },
			{ current: 6, action: "hold", reason: "hysteresis", delay: 0 },
			{ current: 9, action: "hold", reason: "hysteresis", delay: 0 },
			{ current: 10, action: "enable", reason: "charging-current", delay: 0 },
			{ current: 16, action: "enable", reason: "charging-current", delay: 0 },
		] as const;

		for (const testCase of boundaryCases) {
			it(`returns ${testCase.action} at ${testCase.current} A`, () => {
				const decision = decideChargeManager(inputForTarget(testCase.current));

				assert.equal(decision.action, testCase.action);
				assert.equal(decision.reason, testCase.reason);
				assert.equal(decision.optimalCurrent, testCase.current);
				assert.deepEqual(decision.nextState, {
					currentAmp: testCase.current,
					shutdownDelay: testCase.delay,
				});
			});
		}

		describe("while the charger reports the charge release", () => {
			// 2026-09-26 17:50: 8-16 A, the ramp at 8 A for 3.5 minutes while the charger stayed at the
			// 10 A written last - the start hysteresis also froze the current of the running charge
			const released = (targetCurrent: number, currentAmp = targetCurrent): ChargeManagerControllerInput => ({
				...inputForTarget(targetCurrent, currentAmp),
				minimumChargeCurrent: 8,
				maximumChargeCurrent: 16,
				released: true,
			});

			it("writes every current from the minimum up", () => {
				for (const current of [8, 9]) {
					const decision = decideChargeManager(released(current));
					assert.equal(decision.action, "enable", `${current} A`);
					assert.deepEqual(decision.nextState, { currentAmp: current, shutdownDelay: 0 });
				}
			});

			it("follows a falling surplus down to the minimum", () => {
				assert.equal(decideChargeManager(released(8, 10)).nextState.currentAmp, 9);
				assert.equal(decideChargeManager(released(8, 10)).action, "enable");
				assert.equal(decideChargeManager(released(8, 9)).action, "enable");
			});

			it("still waits out the shutdown delay below the minimum", () => {
				const decision = decideChargeManager(released(7));
				assert.equal(decision.action, "hold");
				assert.equal(decision.reason, "shutdown-delay");
			});

			it("keeps the start hysteresis before the release", () => {
				for (const current of [8, 9]) {
					assert.equal(decideChargeManager({ ...released(current), released: false }).action, "hold", `${current} A`);
				}
				assert.equal(decideChargeManager({ ...released(10), released: false }).action, "enable");
			});
		});

		it("starts charging when the current ramp reaches 10 A", () => {
			const decision = decideChargeManager(inputForTarget(MAX_CHARGE_CURRENT, START_CHARGE_CURRENT - 1));

			assert.equal(decision.action, "enable");
			assert.equal(decision.reason, "charging-current");
			assert.equal(decision.optimalCurrent, MAX_CHARGE_CURRENT);
			assert.equal(decision.nextState.currentAmp, START_CHARGE_CURRENT);
		});

		it("starts a wallbox capped below 10 A at its own maximum", () => {
			// a box limited to 8 A can never reach the 10 A start current
			const decision = decideChargeManager({ ...inputForTarget(MAX_CHARGE_CURRENT, 7), maximumChargeCurrent: 8 });

			assert.equal(decision.action, "enable");
			assert.equal(decision.reason, "charging-current");
			assert.equal(decision.nextState.currentAmp, 8);
		});

		it("ramps a wallbox capped below 10 A up to charging instead of stalling", () => {
			// regression: such a box used to hold forever and never enable the charge release
			let state = { currentAmp: 0, shutdownDelay: 0 };
			let enabledAt: number | null = null;

			for (let cycle = 0; cycle < SHUTDOWN_DELAY_CYCLES + 5; cycle++) {
				const decision = decideChargeManager({ ...inputForTarget(MAX_CHARGE_CURRENT), maximumChargeCurrent: 8, state });
				assert.notEqual(decision.action, "disable");
				state = decision.nextState;
				if (enabledAt === null && decision.action === "enable") {
					enabledAt = cycle;
				}
			}

			assert.equal(enabledAt, 7); // one ampere per cycle from 0 A to the 8 A maximum
			assert.equal(state.currentAmp, 8);
			assert.equal(state.shutdownDelay, 0);
		});

		it("holds in the hysteresis range while ramping down", () => {
			const decision = decideChargeManager(inputForTarget(0, START_CHARGE_CURRENT, SHUTDOWN_DELAY_CYCLES));

			assert.equal(decision.action, "hold");
			assert.equal(decision.reason, "hysteresis");
			assert.deepEqual(decision.nextState, { currentAmp: START_CHARGE_CURRENT - 1, shutdownDelay: 0 });
		});

		it("disables after the twelfth completed shutdown-delay cycle", () => {
			const beforeLimit = decideChargeManager(inputForTarget(5, 5, SHUTDOWN_DELAY_CYCLES - 1));
			assert.equal(beforeLimit.action, "hold");
			assert.equal(beforeLimit.nextState.shutdownDelay, SHUTDOWN_DELAY_CYCLES);

			const afterLimit = decideChargeManager(inputForTarget(5, 5, SHUTDOWN_DELAY_CYCLES));
			assert.equal(afterLimit.action, "disable");
			assert.equal(afterLimit.reason, "insufficient-surplus");
			assert.equal(afterLimit.nextState.shutdownDelay, 0);
		});

		it("calculates the same start threshold for three-phase charging", () => {
			const decision = decideChargeManager(inputForTarget(START_CHARGE_CURRENT, START_CHARGE_CURRENT, 0, 3));

			assert.equal(decision.optimalCurrent, START_CHARGE_CURRENT);
			assert.equal(decision.action, "enable");
		});

		it("requests a fail-safe stop and resets state for invalid inputs", () => {
			const decision = decideChargeManager({
				...inputForTarget(START_CHARGE_CURRENT, START_CHARGE_CURRENT, 8),
				phases: 0,
			});

			assert.equal(decision.action, "disable");
			assert.equal(decision.reason, "invalid-input");
			assert.equal(decision.optimalCurrent, null);
			assert.deepEqual(decision.nextState, { currentAmp: 0, shutdownDelay: 0 });
		});

		it("does not count ramp-up to a raised minimum current as insufficient surplus", () => {
			// minimum 12 A, target 12 A, still ramping through 10 A - must not advance the shutdown delay
			const decision = decideChargeManager({ ...inputForTarget(12, 9, 8), minimumChargeCurrent: 12 });

			assert.equal(decision.action, "hold");
			assert.equal(decision.nextState.currentAmp, 10);
			assert.equal(decision.nextState.shutdownDelay, 0);
		});

		it("enables once the ramp reaches a raised minimum start current", () => {
			const decision = decideChargeManager({ ...inputForTarget(12, 11, 0), minimumChargeCurrent: 12 });

			assert.equal(decision.nextState.currentAmp, 12);
			assert.equal(decision.action, "enable");
		});

		it("rejects a minimum current above the maximum", () => {
			const decision = decideChargeManager({ ...inputForTarget(12, 12, 0), minimumChargeCurrent: 20, maximumChargeCurrent: 16 });

			assert.equal(decision.action, "disable");
			assert.equal(decision.reason, "invalid-input");
		});
	});

	describe("resolveStartChargeCurrent", () => {
		it("starts at the fixed start current when the wallbox allows it", () => {
			assert.equal(resolveStartChargeCurrent(MIN_CHARGE_CURRENT, 16), START_CHARGE_CURRENT);
			assert.equal(resolveStartChargeCurrent(8, 16), START_CHARGE_CURRENT);
		});

		it("starts at a raised minimum above the start current", () => {
			assert.equal(resolveStartChargeCurrent(12, 16), 12);
		});

		it("never asks for more than the wallbox maximum", () => {
			// an 8 A coded cable can never reach the 10 A start current
			assert.equal(resolveStartChargeCurrent(MIN_CHARGE_CURRENT, 8), 8);
			assert.equal(resolveStartChargeCurrent(12, 8), 8);
		});
	});

	describe("describeHold", () => {
		it("reports not enough surplus below the minimum current, released or not", () => {
			// otherwise the charge state alternates between "ramping up" and "not enough" all night
			for (const released of [false, true]) {
				assert.equal(describeHold(0, 8, released), "not-enough");
				assert.equal(describeHold(7, 8, released), "not-enough");
			}
		});

		it("ramps up from the minimum current on, or keeps charging a released charger", () => {
			assert.equal(describeHold(8, 8, false), "ramping");
			assert.equal(describeHold(16, 8, false), "ramping");
			assert.equal(describeHold(8, 8, true), "charging");
			assert.equal(describeHold(16, 8, true), "charging");
		});

		it("reports not enough surplus for unusable inputs", () => {
			for (const [optimal, minimum] of [
				[Number.NaN, 8],
				[16, Number.NaN],
				[Number.POSITIVE_INFINITY, 8],
				[16, Number.NEGATIVE_INFINITY],
			]) {
				assert.equal(describeHold(optimal, minimum, true), "not-enough", `${optimal}/${minimum}`);
			}
		});
	});

	describe("stepChargeCurrent", () => {
		it("never steps below zero during prolonged insufficient surplus", () => {
			let current = MIN_CHARGE_CURRENT;
			for (let cycle = 0; cycle < 1000; cycle++) {
				current = stepChargeCurrent(current, 0);
			}
			assert.equal(current, 0);
		});

		it("recovers invalid internal values and respects the maximum", () => {
			assert.equal(stepChargeCurrent(Number.NaN, 10), 1);
			assert.equal(stepChargeCurrent(-100, 0), 0);
			assert.equal(stepChargeCurrent(100, 100), MAX_CHARGE_CURRENT);
		});

		it("respects the configurable maximum", () => {
			assert.equal(stepChargeCurrent(31, 40, 32), 32); // ramps up, capped at the configured maximum
			assert.equal(stepChargeCurrent(32, 40, 32), 32); // already at the maximum, stays
			assert.equal(stepChargeCurrent(10, 40, 20), 11); // steps toward the target bounded by the maximum
		});

		it("ignores a one-ampere target change inside the range", () => {
			// a passing cloud moves the target by 1 A - following it makes the charger hunt
			assert.equal(stepChargeCurrent(10, 11, 16, 8), 10);
			assert.equal(stepChargeCurrent(10, 9, 16, 8), 10);
			assert.equal(stepChargeCurrent(10, 12, 16, 8), 11);
			assert.equal(stepChargeCurrent(10, 8, 16, 8), 9);
		});

		it("settles instead of oscillating when the target alternates by one ampere", () => {
			// the 2026-09-19 pattern: the target flipped between 10 and 11 A every cycle
			let current = 10;
			for (let cycle = 0; cycle < 20; cycle++) {
				current = stepChargeCurrent(current, cycle % 2 === 0 ? 11 : 10, 16, 8);
			}
			assert.equal(current, 10);
		});

		it("keeps both ends of the usable range reachable", () => {
			assert.equal(stepChargeCurrent(11, 12, 16, 12), 12); // ramping up to a raised minimum
			assert.equal(stepChargeCurrent(15, 16, 16, 8), 16); // reaching the configured maximum
			assert.equal(stepChargeCurrent(1, 0, 16, 8), 0); // stopping is never blocked
			assert.equal(stepChargeCurrent(9, 8, 16, 8), 8); // stepping down onto the minimum
		});

		it("never blocks the last step onto the start current", () => {
			// 2026-09-22: the target sat at exactly 10 A for hours and the ramp stayed at 9 A
			assert.equal(stepChargeCurrent(9, START_CHARGE_CURRENT, 16, 6), START_CHARGE_CURRENT);
			assert.equal(stepChargeCurrent(9, START_CHARGE_CURRENT + 1, 16, 6), START_CHARGE_CURRENT);
			assert.equal(stepChargeCurrent(8, 9, 16, 6), 8); // below the start the deadband still holds
			assert.equal(stepChargeCurrent(START_CHARGE_CURRENT, START_CHARGE_CURRENT + 1, 16, 6), START_CHARGE_CURRENT);
			assert.equal(stepChargeCurrent(START_CHARGE_CURRENT, START_CHARGE_CURRENT - 1, 16, 6), START_CHARGE_CURRENT);
			assert.equal(stepChargeCurrent(7, 8, 8, 6), 8); // a wallbox capped below 10 A starts at its maximum
			assert.equal(stepChargeCurrent(Number.NaN, START_CHARGE_CURRENT, 16, 6), 1);
		});

		it("starts charging when the surplus holds exactly the start current", () => {
			let state = { currentAmp: 0, shutdownDelay: 0 };
			let action = "";
			for (let cycle = 0; cycle < 30; cycle++) {
				const decision = decideChargeManager({
					solarPower: START_CHARGE_CURRENT * 230 * 3 + 100,
					houseConsumption: 0,
					chargerPower: 0,
					subtractChargerPower: false,
					batterySoc: 99,
					minBatterySoc: 90,
					batteryMode: "priority",
					reservePower: 100,
					maximumBatteryBonus: 0,
					maximumChargeCurrent: 16,
					minimumChargeCurrent: 6,
					phases: 3,
					state,
				});
				assert.equal(decision.optimalCurrent, START_CHARGE_CURRENT);
				state = decision.nextState;
				action = decision.action;
			}
			assert.equal(action, "enable");
			assert.equal(state.currentAmp, START_CHARGE_CURRENT);
		});

		it("recovers an invalid minimum instead of blocking the deadband", () => {
			assert.equal(stepChargeCurrent(10, 11, 16, Number.NaN), 10);
			assert.equal(stepChargeCurrent(10, 11, 16, 20), 10); // minimum above the maximum
			assert.equal(stepChargeCurrent(10, 11, 16, 0), 10);
		});
	});

	describe("buildChargerCommands", () => {
		it("sets the volatile current before enabling charging", () => {
			assert.deepEqual(buildChargerCommands(true, 10, "60.2"), [
				{ parameter: "amx", value: 10 },
				{ parameter: "alw", value: 1 },
			]);
		});

		it("uses the persistent current parameter for firmware 033", () => {
			assert.deepEqual(buildChargerCommands(true, 6, "033"), [
				{ parameter: "amp", value: 6 },
				{ parameter: "alw", value: 1 },
			]);
		});

		it("only revokes the charge release when disabling", () => {
			assert.deepEqual(buildChargerCommands(false, -100, "60.2"), [{ parameter: "alw", value: 0 }]);
		});

		it("rejects invalid currents when enabling", () => {
			assert.equal(buildChargerCommands(true, 5, "60.2"), null);
			assert.equal(buildChargerCommands(true, 33, "60.2"), null);
			assert.equal(buildChargerCommands(true, 6.5, "60.2"), null);
			assert.equal(buildChargerCommands(true, Number.NaN, "60.2"), null);
		});
	});

	describe("dropUnchangedChargerCommands", () => {
		const enable = [
			{ parameter: "amx" as const, value: 10 },
			{ parameter: "alw" as const, value: 1 },
		];

		it("sends nothing when the charger already reports the release and the current", () => {
			assert.deepEqual(dropUnchangedChargerCommands(enable, { alw: 1, amx: 0, amp: 10 }), []);
		});

		it("sends only the changed parameter and keeps the order", () => {
			assert.deepEqual(dropUnchangedChargerCommands(enable, { alw: 1, amp: 11 }), [{ parameter: "amx", value: 10 }]);
			assert.deepEqual(dropUnchangedChargerCommands(enable, { alw: 0, amp: 10 }), [{ parameter: "alw", value: 1 }]);
			assert.deepEqual(dropUnchangedChargerCommands(enable, { alw: 0, amp: 0 }), enable);
		});

		it("sends everything without a usable reported value", () => {
			assert.deepEqual(dropUnchangedChargerCommands(enable, {}), enable);
			assert.deepEqual(dropUnchangedChargerCommands(enable, { alw: Number.NaN, amp: Number.NaN }), enable);
			assert.deepEqual(dropUnchangedChargerCommands([{ parameter: "alw", value: 0 }], { alw: Number.NaN }), [{ parameter: "alw", value: 0 }]);
		});

		it("compares the persistent current for firmware 033 against amp, not amx", () => {
			assert.deepEqual(dropUnchangedChargerCommands([{ parameter: "amp", value: 6 }], { amx: 6, amp: 16 }), [{ parameter: "amp", value: 6 }]);
		});

		it("compares the volatile current against amp, because amx always reads back 0", () => {
			// firmware 60.6 mirrors a written amx into amp and keeps reporting amx=0
			assert.deepEqual(dropUnchangedChargerCommands(enable, { alw: 1, amx: 0, amp: 10 }), []);
			assert.deepEqual(dropUnchangedChargerCommands(enable, { alw: 1, amx: 10, amp: 16 }), [{ parameter: "amx", value: 10 }]);
			// a charger that does report amx must not fool the comparison either
			assert.deepEqual(dropUnchangedChargerCommands(enable, { alw: 1, amx: 10, amp: 10 }), []);
		});
	});

	describe("isVehicleDisconnected", () => {
		it("is true only for car state 1", () => {
			assert.equal(isVehicleDisconnected(1), true);
		});

		it("treats connected, unknown and invalid states as not disconnected", () => {
			for (const carState of [0, 2, 3, 4, 5, -1, Number.NaN]) {
				assert.equal(isVehicleDisconnected(carState), false, `car state ${carState}`);
			}
		});
	});

	describe("total current budget with car state 4 (ChargeNOW waiting for vehicle)", () => {
		// API V1 status of a go-e Gemini (firmware 60.6) with a vehicle plugged in after the release was
		// withdrawn: car state 4 ("charge finished") and no release - the charger keeps it until released
		const statusV1 = JSON.parse(
			readFileSync(join(__dirname, "..", "test", "fixtures", "api-v1-status-gemini-60.6-car4-release-withdrawn.json"), "utf8"),
		) as {
			car: string;
			alw: string;
		};
		// as ParseStatusAPIV1 reads it
		const carState = Number(statusV1.car) || 0;

		it("the fixture is a plugged-in vehicle without release", () => {
			assert.equal(carState, 4);
			assert.equal(statusV1.alw, "0");
			assert.equal(isVehicleDisconnected(carState), false);
		});

		it("counts car states 2, 3 and 4 as a plugged-in vehicle", () => {
			for (const state of [2, 3, 4]) {
				assert.equal(isVehiclePluggedIn(state), true, `car ${state}`);
			}
			for (const state of [0, 1, 5, 6, -1, Number.NaN]) {
				assert.equal(isVehiclePluggedIn(state), false, `car ${state}`);
			}
		});

		it("grants ChargeNOW its current from a 19 A budget for the plugged-in vehicle", () => {
			// as planTotalCurrentBudget builds the participant: no measured current yet, so the wish is reserved
			const wish = 16;
			const demand = effectiveCurrentDemand({ commandedAmp: 0, measuredAmp: 0, wishAmp: wish, minAmp: 6, maxAmp: 20, reclaimDelay: 0 }).demand;
			const requestedAmp = isVehiclePluggedIn(carState) ? demand : 0;
			assert.deepEqual(limitTotalCurrent([{ requestedAmp, minAmp: 6, chargeNow: true }], 19), [{ allow: true, ampere: 16 }]);
		});

		it("main.ts takes the plugged-in check for the budget, not only car states 2 and 3", () => {
			const source = readFileSync(join(__dirname, "main.ts"), "utf8");
			assert.ok(!/CarState === 2 \|\| [\w.]*CarState === 3/.test(source), "no budget vehicle check that leaves out car state 4");
			const budget = source.slice(source.indexOf("private planTotalCurrentBudget"), source.indexOf("const allocations = limitTotalCurrent"));
			assert.ok(budget.includes("isVehiclePluggedIn(info.CarState)"), "planTotalCurrentBudget");
			const loop = source.slice(source.indexOf("const budgetActive = maxAmpTotal > 0;"), source.indexOf("} else if (info.ChargeManager) {"));
			assert.equal(loop.match(/const hasVehicle = isVehiclePluggedIn\(info\.CarState\);/g)?.length, 2, "apply order and apply loop");
		});
	});

	describe("gridFrequencyFromStatus", () => {
		it("passes a reported grid frequency through unchanged", () => {
			assert.equal(gridFrequencyFromStatus(49.98), 49.98);
			assert.equal(gridFrequencyFromStatus(60.01), 60.01);
		});

		it("rounds the grid frequency to 2 decimal places", () => {
			assert.equal(gridFrequencyFromStatus(50.1234), 50.12);
			assert.equal(gridFrequencyFromStatus(49.996), 50);
		});

		it("reads 0, missing and malformed values as unknown", () => {
			[0, -50, null, undefined, Number.NaN, Number.POSITIVE_INFINITY, "50", {}].forEach((fhz, index) => {
				assert.equal(gridFrequencyFromStatus(fhz), null, `case ${index}`);
			});
		});
	});

	describe("phaseVoltagesFromNrg", () => {
		const PHASE1_ONLY = 0b00001001; // phase 1 in front of and after the contactor
		const THREE_PHASES = 0b00111111;

		it("reads L1, L2, L3 from nrg slots 0-2", () => {
			assert.deepEqual(phaseVoltagesFromNrg([231, 229, 233, 1, 0, 0, 0, 0, 0, 0, 0, 0], THREE_PHASES), [231, 229, 233]);
		});

		it("rounds the phase voltages to 2 decimal places", () => {
			assert.deepEqual(phaseVoltagesFromNrg([229.456, 230.1, 231.004, 0], THREE_PHASES), [229.46, 230.1, 231]);
		});

		it("keeps 0 V as a real reading", () => {
			assert.deepEqual(phaseVoltagesFromNrg([230, 0, 0, 0], PHASE1_ONLY), [230, 0, 0]);
		});

		it("accepts numeric strings", () => {
			assert.deepEqual(phaseVoltagesFromNrg(["231", "229", "233", "0"], String(THREE_PHASES)), [231, 229, 233]);
		});

		it("shows the N voltage as L1 on a single-phase supply with L and N swapped (go-e app logic)", () => {
			// example status from the official go-e API V1 documentation: pha 8, nrg [2,0,0,235,...]
			assert.deepEqual(phaseVoltagesFromNrg([2, 0, 0, 235, 0, 0, 0, 0, 0, 0, 0, 0], 8), [235, 0, 0]);
			assert.deepEqual(phaseVoltagesFromNrg([2, 0, 0, 235], "8"), [235, 0, 0]);
		});

		it("does not swap in N on a three-phase supply or when N is not higher", () => {
			assert.deepEqual(phaseVoltagesFromNrg([2, 0, 0, 235], THREE_PHASES), [2, 0, 0]);
			assert.deepEqual(phaseVoltagesFromNrg([231, 0, 0, 5], PHASE1_ONLY), [231, 0, 0]);
			assert.deepEqual(phaseVoltagesFromNrg([2, 0, 0, 235], undefined), [2, 0, 0]);
		});

		it("reads a missing array, missing slots and malformed values as unknown", () => {
			[undefined, null, "230", {}, 230].forEach((nrg, index) => {
				assert.deepEqual(phaseVoltagesFromNrg(nrg, THREE_PHASES), [null, null, null], `case ${index}`);
			});
			assert.deepEqual(phaseVoltagesFromNrg([230], THREE_PHASES), [230, null, null]);
			assert.deepEqual(phaseVoltagesFromNrg([-1, Number.NaN, "", 0], THREE_PHASES), [null, null, null]);
			assert.deepEqual(phaseVoltagesFromNrg([null, "abc", {}, 0], THREE_PHASES), [null, null, null]);
		});
	});

	describe("updateShutdownDelay", () => {
		it("counts consecutive low-current cycles", () => {
			assert.equal(updateShutdownDelay(5, MIN_CHARGE_CURRENT, 4), 5);
		});

		it("resets after sufficient surplus returns", () => {
			assert.equal(updateShutdownDelay(MIN_CHARGE_CURRENT, MIN_CHARGE_CURRENT, 12), 0);
			assert.equal(updateShutdownDelay(10, MIN_CHARGE_CURRENT, 12), 0);
		});
	});

	describe("decideChargeManagerFleet", () => {
		const shared = {
			solarPower: 11000,
			houseConsumption: 1000,
			chargerPower: 0,
			subtractChargerPower: false,
			batterySoc: null,
			minBatterySoc: 70,
			batteryMode: "disabled" as const,
			reservePower: 100,
			maximumBatteryBonus: 2000,
		};
		const box = (overrides: Partial<FleetParticipant> = {}): FleetParticipant => ({
			phases: 3,
			minimumChargeCurrent: MIN_CHARGE_CURRENT,
			maximumChargeCurrent: 16,
			state: { currentAmp: 0, shutdownDelay: 0 },
			claimsPower: true,
			...overrides,
		});

		it("matches the single-wallbox controller exactly", () => {
			const single = box({ state: { currentAmp: 11, shutdownDelay: 0 } });
			const expected = decideChargeManager({
				...shared,
				maximumChargeCurrent: single.maximumChargeCurrent,
				minimumChargeCurrent: single.minimumChargeCurrent,
				phases: single.phases,
				state: single.state,
			});
			// the fleet result carries the extra availablePower; the decision itself is identical
			const { availablePower, ...decision } = decideChargeManagerFleet(shared, [single])[0];
			assert.deepEqual(decision, expected);
			// 11000 - 1000 house - 100 reserve = 9900 W offered to the only wallbox
			assert.equal(availablePower, 9900);
		});

		it("passes the charge release on to the wallbox decision", () => {
			// 6700 - 1000 house - 100 reserve = 5600 W, 8 A on three phases, below the 10 A start
			const eightAmps = { ...shared, solarPower: 6700 };
			const running = box({ minimumChargeCurrent: 8, state: { currentAmp: 8, shutdownDelay: 0 } });
			assert.equal(decideChargeManagerFleet(eightAmps, [{ ...running, released: true }])[0].action, "enable");
			assert.equal(decideChargeManagerFleet(eightAmps, [running])[0].action, "hold");
		});

		it("does not hand the same surplus to two wallboxes", () => {
			// 9900 W surplus covers ~14 A on three phases - only once, not twice
			const [first, second] = decideChargeManagerFleet(shared, [
				box({ state: { currentAmp: 14, shutdownDelay: 0 } }),
				box({ state: { currentAmp: 14, shutdownDelay: 0 } }),
			]);
			assert.equal(first.optimalCurrent, 14);
			assert.equal(second.optimalCurrent, 0);
		});

		it("passes the leftover surplus on to the next wallbox", () => {
			// 13900 W surplus, the first box is capped at 10 A (6900 W), leaving 7000 W for the second
			const plenty = { ...shared, solarPower: 15000 };
			const [first, second] = decideChargeManagerFleet(plenty, [box({ maximumChargeCurrent: 10 }), box()]);
			assert.equal(first.optimalCurrent, 10);
			assert.equal(second.optimalCurrent, 10);
		});

		it("serves wallboxes in list order, so the first one has priority", () => {
			// 4900 W surplus is enough for one box only - whoever comes first takes it
			const tight = { ...shared, solarPower: 6000 };
			const [singlePhaseFirst, threePhaseSecond] = decideChargeManagerFleet(tight, [box({ phases: 1 }), box()]);
			assert.equal(singlePhaseFirst.optimalCurrent, 16);
			assert.equal(threePhaseSecond.optimalCurrent, 1);
			// the same two wallboxes in the opposite order hand the surplus to the other one
			const [threePhaseFirst, singlePhaseSecond] = decideChargeManagerFleet(tight, [box(), box({ phases: 1 })]);
			assert.equal(threePhaseFirst.optimalCurrent, 7);
			assert.equal(singlePhaseSecond.optimalCurrent, 0);
		});

		it("reserves nothing for a wallbox without a connected vehicle", () => {
			const [idle, waiting] = decideChargeManagerFleet(shared, [box({ claimsPower: false }), box()]);
			// the empty box still gets its regular decision, but must not starve its neighbour
			assert.equal(idle.optimalCurrent, 14);
			assert.equal(waiting.optimalCurrent, 14);
		});

		it("reserves the target of a wallbox that is still ramping up", () => {
			// a box at 1 A already claims its full 14 A target, so the second box sees nothing
			const [, second] = decideChargeManagerFleet(shared, [box({ state: { currentAmp: 1, shutdownDelay: 0 } }), box()]);
			assert.equal(second.optimalCurrent, 0);
		});

		it("keeps reserving for a wallbox that is ramping down", () => {
			// surplus is gone, but the first box still physically draws 10 A while ramping down
			const gone = { ...shared, solarPower: 1000 };
			const [first, second] = decideChargeManagerFleet(gone, [box({ state: { currentAmp: 10, shutdownDelay: 0 } }), box()]);
			assert.equal(first.nextState.currentAmp, 9);
			assert.equal(second.optimalCurrent, 0);
		});

		it("splits across different phase counts by power, not by current", () => {
			// 9900 W: the single-phase box takes 16 A (3680 W), leaving 6220 W = 9 A on three phases
			const [singlePhase, threePhase] = decideChargeManagerFleet(shared, [box({ phases: 1 }), box()]);
			assert.equal(singlePhase.optimalCurrent, 16);
			assert.equal(threePhase.optimalCurrent, 9);
		});

		it("adds the whole fleet back when the chargers are part of the household consumption", () => {
			// house includes both chargers drawing 5000 W in total; without adding them back
			// the fleet would see no surplus at all
			const included = { ...shared, solarPower: 11000, houseConsumption: 6000, chargerPower: 5000, subtractChargerPower: true };
			const [first] = decideChargeManagerFleet(included, [box(), box()]);
			assert.equal(first.optimalCurrent, 14);
		});

		it("returns one decision per participant and none for an empty fleet", () => {
			assert.deepEqual(decideChargeManagerFleet(shared, []), []);
			assert.equal(decideChargeManagerFleet(shared, [box(), box(), box()]).length, 3);
		});

		it("disables every wallbox when the shared inputs are invalid", () => {
			const broken = { ...shared, solarPower: Number.NaN };
			for (const decision of decideChargeManagerFleet(broken, [box(), box()])) {
				assert.equal(decision.action, "disable");
				assert.equal(decision.reason, "invalid-input");
				assert.equal(decision.optimalCurrent, null);
			}
		});
	});

	describe("decidePhaseSwitch", () => {
		const threePhaseMinPower = MIN_CHARGE_CURRENT * 3 * PHASE_VOLTAGE; // 4140 W - three phases at the 6 A minimum
		const onePhaseMaxPower = 32 * PHASE_VOLTAGE; // 7360 W - up threshold for a 32 A box
		const input = (overrides: Partial<Parameters<typeof decidePhaseSwitch>[0]> = {}): Parameters<typeof decidePhaseSwitch>[0] => ({
			currentPhases: 1,
			availablePower: 0,
			minimumChargeCurrent: MIN_CHARGE_CURRENT,
			maximumChargeCurrent: 32,
			switchDelay: 0,
			...overrides,
		});

		it("picks the start phase from the surplus without a dwell when the phase count is unknown (psm 0)", () => {
			const unknown = (availablePower: number, overrides: Partial<Parameters<typeof decidePhaseSwitch>[0]> = {}): ReturnType<typeof decidePhaseSwitch> =>
				decidePhaseSwitch(input({ currentPhases: 0, availablePower, upDelayCycles: 9, downDelayCycles: 18, ...overrides }));
			// the up threshold of a running one-phase charge: one phase at the maximum is not enough
			assert.deepEqual(unknown(onePhaseMaxPower - 1), { targetPhases: 1, switchDelay: 0 });
			assert.deepEqual(unknown(onePhaseMaxPower), { targetPhases: 3, switchDelay: 0 });
			assert.deepEqual(unknown(0), { targetPhases: 1, switchDelay: 0 });
			// no own switch to wait for: so far the charger switched by itself
			assert.deepEqual(unknown(onePhaseMaxPower, { blocked: true }), { targetPhases: 3, switchDelay: 0 });
			// before the start the floor is the start current, as for a known phase count
			const fromOnePhase = decidePhaseSwitch(input({ currentPhases: 1, availablePower: onePhaseMaxPower, waitingForStart: true, upDelayCycles: 0 }));
			assert.equal(unknown(onePhaseMaxPower, { waitingForStart: true }).targetPhases, fromOnePhase.targetPhases);
		});

		it("keeps an unknown phase count when the surplus or the current limits are not usable", () => {
			for (const overrides of [
				{ availablePower: Number.NaN },
				{ minimumChargeCurrent: Number.NaN },
				{ maximumChargeCurrent: Number.POSITIVE_INFINITY },
			]) {
				assert.deepEqual(
					decidePhaseSwitch(input({ currentPhases: 0, availablePower: 20000, ...overrides })),
					{ targetPhases: 0, switchDelay: 0 },
					JSON.stringify(overrides),
				);
			}
		});

		it("does not switch from a phase count other than 0, 1 or 3", () => {
			for (const currentPhases of [2, -1, Number.NaN]) {
				assert.deepEqual(
					decidePhaseSwitch(input({ currentPhases, availablePower: 20000 })),
					{ targetPhases: currentPhases, switchDelay: 0 },
					String(currentPhases),
				);
			}
		});

		it("stays in the hysteresis band without switching", () => {
			// between the three-phase minimum and the one-phase maximum neither direction switches
			const mid = (threePhaseMinPower + onePhaseMaxPower) / 2;
			assert.deepEqual(decidePhaseSwitch(input({ currentPhases: 1, availablePower: mid })), { targetPhases: 1, switchDelay: 0 });
			assert.deepEqual(decidePhaseSwitch(input({ currentPhases: 3, availablePower: mid })), { targetPhases: 3, switchDelay: 0 });
		});

		it("switches up to three phases only after the dwell time", () => {
			let state = input({ currentPhases: 1, availablePower: onePhaseMaxPower });
			for (let cycle = 0; cycle < PHASE_SWITCH_DELAY_CYCLES; cycle++) {
				const decision = decidePhaseSwitch(state);
				assert.equal(decision.targetPhases, 1); // still waiting out the dwell
				assert.equal(decision.switchDelay, cycle + 1);
				state = { ...state, switchDelay: decision.switchDelay };
			}
			const final = decidePhaseSwitch(state);
			assert.equal(final.targetPhases, 3);
			assert.equal(final.switchDelay, 0);
		});

		it("switches down to one phase when the surplus can no longer sustain three phases", () => {
			let state = input({ currentPhases: 3, availablePower: threePhaseMinPower - 1 });
			for (let cycle = 0; cycle < PHASE_SWITCH_DELAY_CYCLES; cycle++) {
				state = { ...state, switchDelay: decidePhaseSwitch(state).switchDelay };
			}
			assert.equal(decidePhaseSwitch(state).targetPhases, 1);
		});

		it("resets the dwell counter when the condition disappears", () => {
			const pending = decidePhaseSwitch(input({ currentPhases: 1, availablePower: onePhaseMaxPower, switchDelay: 5 }));
			assert.equal(pending.switchDelay, 6);
			// surplus falls back into the band before the dwell elapsed
			assert.deepEqual(decidePhaseSwitch(input({ currentPhases: 1, availablePower: threePhaseMinPower + 1, switchDelay: 6 })), {
				targetPhases: 1,
				switchDelay: 0,
			});
		});

		it("keeps a hysteresis band when the one-phase maximum is below the three-phase minimum", () => {
			// a 16 A box: one-phase max 3680 W < three-phase min 4140 W -> up threshold is the
			// three-phase minimum widened by PHASE_SWITCH_HYSTERESIS, not the bare minimum
			const smallBox = { minimumChargeCurrent: MIN_CHARGE_CURRENT, maximumChargeCurrent: 16 };
			const upThreshold = threePhaseMinPower * PHASE_SWITCH_HYSTERESIS;
			const elapsed = { switchDelay: PHASE_SWITCH_DELAY_CYCLES };
			// inside the band, on either side of the bare three-phase minimum: no up-switch, even
			// with the dwell already elapsed - this is the value both thresholds used to share
			for (const availablePower of [threePhaseMinPower - 1, threePhaseMinPower, upThreshold - 1]) {
				assert.equal(decidePhaseSwitch(input({ ...smallBox, ...elapsed, currentPhases: 1, availablePower })).targetPhases, 1);
			}
			// at the up threshold the switch fires
			assert.equal(decidePhaseSwitch(input({ ...smallBox, ...elapsed, currentPhases: 1, availablePower: upThreshold })).targetPhases, 3);
			// and three-phase charging is only given up below the three-phase minimum, not below the
			// up threshold - otherwise the surplus would cross a single value in both directions
			assert.equal(decidePhaseSwitch(input({ ...smallBox, ...elapsed, currentPhases: 3, availablePower: upThreshold - 1 })).targetPhases, 3);
			assert.equal(decidePhaseSwitch(input({ ...smallBox, ...elapsed, currentPhases: 3, availablePower: threePhaseMinPower })).targetPhases, 3);
			assert.equal(decidePhaseSwitch(input({ ...smallBox, ...elapsed, currentPhases: 3, availablePower: threePhaseMinPower - 1 })).targetPhases, 1);
		});

		it("never lets the band collapse, whatever the configured limits are", () => {
			// the band had width zero for every wallbox whose maximum is at most three times its
			// minimum, which is every 16 A box - a surplus sitting on that value flapped on the dwell
			for (const minimumChargeCurrent of [6, 8, 10, 12, 16]) {
				for (const maximumChargeCurrent of [16, 20, 32]) {
					if (minimumChargeCurrent > maximumChargeCurrent) {
						continue;
					}
					const limits = { minimumChargeCurrent, maximumChargeCurrent, switchDelay: PHASE_SWITCH_DELAY_CYCLES };
					const downThreshold = minimumChargeCurrent * 3 * PHASE_VOLTAGE;
					// the power that switches down must never also switch up
					assert.equal(decidePhaseSwitch(input({ ...limits, currentPhases: 1, availablePower: downThreshold })).targetPhases, 1);
				}
			}
		});

		it("does not switch down when one phase could not charge either", () => {
			// 2026-09-22 12:32: switched to one phase at 571 W with nothing charging, and the charger hung
			const zoe = { minimumChargeCurrent: 8, maximumChargeCurrent: 16, switchDelay: PHASE_SWITCH_DELAY_CYCLES };
			const onePhaseMinPower = 8 * PHASE_VOLTAGE; // 1840 W
			for (const availablePower of [571, 0, -500, onePhaseMinPower - 1]) {
				assert.deepEqual(decidePhaseSwitch(input({ ...zoe, currentPhases: 3, availablePower })), { targetPhases: 3, switchDelay: 0 });
			}
			assert.equal(decidePhaseSwitch(input({ ...zoe, currentPhases: 3, availablePower: onePhaseMinPower })).targetPhases, 1);
		});

		it("waits the separate dwell times for switching up and down", () => {
			const delays = { upDelayCycles: 6, downDelayCycles: 18 };
			const run = (state: Parameters<typeof decidePhaseSwitch>[0]): number => {
				let cycles = 0;
				while (decidePhaseSwitch(state).targetPhases === state.currentPhases) {
					state = { ...state, switchDelay: decidePhaseSwitch(state).switchDelay };
					cycles++;
				}
				return cycles;
			};
			assert.equal(run(input({ ...delays, currentPhases: 1, availablePower: onePhaseMaxPower })), 6);
			assert.equal(run(input({ ...delays, currentPhases: 3, availablePower: threePhaseMinPower - 1 })), 18);
			assert.equal(run(input({ ...delays, upDelayCycles: 0, currentPhases: 1, availablePower: onePhaseMaxPower })), 0);
		});

		it("falls back to the default dwell for an unusable dwell setting", () => {
			for (const upDelayCycles of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
				const atDefault = input({ upDelayCycles, currentPhases: 1, availablePower: onePhaseMaxPower, switchDelay: PHASE_SWITCH_DELAY_CYCLES - 1 });
				assert.equal(decidePhaseSwitch(atDefault).targetPhases, 1);
				assert.equal(decidePhaseSwitch({ ...atDefault, switchDelay: PHASE_SWITCH_DELAY_CYCLES }).targetPhases, 3);
			}
		});

		it("never switches while blocked, and starts the dwell over", () => {
			const due = { switchDelay: PHASE_SWITCH_DELAY_CYCLES, blocked: true };
			assert.deepEqual(decidePhaseSwitch(input({ ...due, currentPhases: 1, availablePower: onePhaseMaxPower })), { targetPhases: 1, switchDelay: 0 });
			assert.deepEqual(decidePhaseSwitch(input({ ...due, currentPhases: 3, availablePower: 2000 })), { targetPhases: 3, switchDelay: 0 });
		});

		describe("before the charge has started", () => {
			// 2026-09-25 12:04: minimum 8 A, 6831 W surplus - above the three-phase minimum of 5520 W,
			// below the three-phase start of 6900 W, so the ramp stopped at 8 A and never started; held off,
			// the switch is only planned and needs no dwell (phaseSwitchDwellCycles)
			const waiting = (overrides: Partial<Parameters<typeof decidePhaseSwitch>[0]> = {}): Parameters<typeof decidePhaseSwitch>[0] =>
				input({
					currentPhases: 3,
					minimumChargeCurrent: 8,
					maximumChargeCurrent: 16,
					waitingForStart: true,
					upDelayCycles: 0,
					downDelayCycles: 0,
					...overrides,
				});
			const target = (overrides: Partial<Parameters<typeof decidePhaseSwitch>[0]>): number => decidePhaseSwitch(waiting(overrides)).targetPhases;

			it("switches to one phase when the surplus carries the minimum but not the start on three phases", () => {
				assert.equal(target({ availablePower: 6831 }), 1);
			});

			it("keeps three phases once the surplus carries the three-phase start", () => {
				assert.equal(target({ availablePower: 6900 }), 3);
				assert.equal(target({ availablePower: 6899 }), 1);
			});

			it("stays on three phases when one phase could not start either", () => {
				assert.equal(target({ availablePower: 2300 }), 1);
				assert.equal(target({ availablePower: 2299 }), 3);
			});

			it("switches up to three phases as soon as the surplus carries the three-phase start", () => {
				assert.equal(target({ currentPhases: 1, availablePower: 6900 }), 3);
				assert.equal(target({ currentPhases: 1, availablePower: 6899 }), 1);
				// with the band of a running charge, a raised minimum of 12 A would wait for 10350 W
				assert.equal(target({ currentPhases: 1, minimumChargeCurrent: 12, availablePower: 8280 }), 3);
				assert.equal(target({ currentPhases: 1, minimumChargeCurrent: 12, availablePower: 8279 }), 1);
			});

			it("keeps the minimum as the floor while charging", () => {
				assert.equal(target({ waitingForStart: false, availablePower: 5520 }), 3);
				assert.equal(target({ waitingForStart: false, availablePower: 5519 }), 1);
			});

			it("uses a raised minimum above the start current as the floor", () => {
				assert.equal(target({ minimumChargeCurrent: 12, availablePower: 8280 }), 3);
				assert.equal(target({ minimumChargeCurrent: 12, availablePower: 8279 }), 1);
			});

			it("does not switch on an invalid surplus", () => {
				assert.deepEqual(decidePhaseSwitch(waiting({ availablePower: Number.NaN })), { targetPhases: 3, switchDelay: 0 });
			});
		});

		it("leaves invalid inputs untouched", () => {
			assert.deepEqual(decidePhaseSwitch(input({ currentPhases: 2, availablePower: 10000 })), { targetPhases: 2, switchDelay: 0 });
			assert.equal(decidePhaseSwitch(input({ currentPhases: 1, availablePower: Number.NaN, switchDelay: 3 })).targetPhases, 1);
		});
	});

	describe("carryCurrentOverPhaseSwitch", () => {
		it("starts three phases at the power charged on one phase, not at the one-phase amperes", () => {
			// 2026-10-06 12:26:17: 16 A on one phase, 7100 W surplus, minimum 8 A; the old amperes on three
			// phases drew about 11 kW and ramped down one ampere per cycle
			assert.equal(carryCurrentOverPhaseSwitch(16, 1, 3, 8, 16, 7100), 8);
			assert.equal(carryCurrentOverPhaseSwitch(16, 1, 3, MIN_CHARGE_CURRENT, 16, 7100), MIN_CHARGE_CURRENT);
		});

		it("never draws more on three phases than on one phase or at the three-phase minimum", () => {
			for (const minimum of [MIN_CHARGE_CURRENT, 8, 10]) {
				for (let current = minimum; current <= 32; current++) {
					const carried = carryCurrentOverPhaseSwitch(current, 1, 3, minimum, 32, 7100);
					assert.ok(carried >= minimum, `${current} A, minimum ${minimum} A`);
					assert.ok(carried * 3 <= Math.max(current, minimum * 3), `${current} A, minimum ${minimum} A`);
				}
			}
		});

		it("starts one phase at the power the three-phase ramp had reached", () => {
			// 2026-10-07 17:35:29: plugged in while the charger still held three phases; the ramp stood at
			// 4 A three-phase, one phase kept the 4 A and needed a minute to reach the start current
			// although the 2923 W surplus carried 12 A
			assert.equal(carryCurrentOverPhaseSwitch(4, 3, 1, 8, 16, 2823), 12);
		});

		it("goes on from the carried power when the ramp had only just begun", () => {
			assert.equal(carryCurrentOverPhaseSwitch(2, 3, 1, 8, 16, 2823), 6);
			assert.equal(carryCurrentOverPhaseSwitch(0, 3, 1, 8, 16, 2823), 0);
		});

		it("never draws more on one phase than the surplus or the maximum carries", () => {
			for (const availablePower of [0, 1840, 2823, 3394, 5519]) {
				for (let current = 0; current <= 16; current++) {
					const carried = carryCurrentOverPhaseSwitch(current, 3, 1, 8, 16, availablePower);
					assert.ok(carried * PHASE_VOLTAGE <= availablePower, `${availablePower} W, ${current} A: ${carried} A`);
					assert.ok(carried <= 16 && carried >= 0, `${availablePower} W, ${current} A: ${carried} A`);
				}
			}
		});

		it("comes down to the surplus during a charge instead of keeping the three-phase amperes", () => {
			// the 2026-09-21 hand-over: three phases at 10 A on 3394 W
			assert.equal(carryCurrentOverPhaseSwitch(10, 3, 1, MIN_CHARGE_CURRENT, 16, 3394), 14);
		});

		it("leaves a stopped ramp, an unchanged phase count and invalid input alone", () => {
			assert.equal(carryCurrentOverPhaseSwitch(0, 1, 3, 8, 16, 7100), 0);
			assert.equal(carryCurrentOverPhaseSwitch(16, 1, 1, 8, 16, 7100), 16);
			assert.equal(carryCurrentOverPhaseSwitch(16, 0, 3, 8, 16, 7100), 16);
			assert.equal(carryCurrentOverPhaseSwitch(16, 1, 2, 8, 16, 7100), 16);
			assert.equal(carryCurrentOverPhaseSwitch(16, 1, 3, Number.NaN, 16, 7100), 16);
			assert.ok(Number.isNaN(carryCurrentOverPhaseSwitch(Number.NaN, 1, 3, 8, 16, 7100)));
			assert.equal(carryCurrentOverPhaseSwitch(4, 3, 1, 8, Number.NaN, 2823), 4);
			assert.equal(carryCurrentOverPhaseSwitch(4, 3, 1, 8, 16, Number.NaN), 4);
			assert.ok(Number.isNaN(carryCurrentOverPhaseSwitch(Number.NaN, 3, 1, 8, 16, 2823)));
		});
	});

	describe("validateMaxAmpTotal", () => {
		it("keeps 0 as 'no total limit' (former default on existing installs)", () => {
			assert.deepEqual(validateMaxAmpTotal(0), { ampere: 0, valid: true });
		});

		it("disables the budget silently when the value is missing", () => {
			assert.deepEqual(validateMaxAmpTotal(undefined), { ampere: 0, valid: true });
			assert.deepEqual(validateMaxAmpTotal(null), { ampere: 0, valid: true });
		});

		it("accepts integer budgets up to the 64 A admin maximum", () => {
			assert.equal(MAX_AMP_TOTAL, 64);
			for (const value of [6, 16, 32, MAX_AMP_TOTAL]) {
				assert.deepEqual(validateMaxAmpTotal(value), { ampere: value, valid: true });
			}
		});

		it("rejects values above 64 A (formerly accepted up to 250 A)", () => {
			for (const value of [MAX_AMP_TOTAL + 1, 100, 250]) {
				assert.deepEqual(validateMaxAmpTotal(value), { ampere: 0, valid: false });
			}
		});

		it("rejects negative, fractional and non-numeric values", () => {
			for (const value of [-1, 16.5, Number.NaN, "16", true]) {
				assert.deepEqual(validateMaxAmpTotal(value), { ampere: 0, valid: false });
			}
		});
	});

	describe("maxAmpTotal admin config", () => {
		/**
		 * Finds a config item by attribute name in the (tabbed) jsonConfig schema
		 *
		 * @param items - jsonConfig items object
		 * @param name - attribute name
		 * @returns the item, or undefined
		 */
		const findItem = (items: Record<string, any>, name: string): any => {
			for (const [key, item] of Object.entries(items)) {
				if (key === name) {
					return item;
				}
				const found = item?.items ? findItem(item.items, name) : undefined;
				if (found) {
					return found;
				}
			}
			return undefined;
		};

		it("uses default 16 A and the same maximum as the code", () => {
			const jsonConfig = JSON.parse(readFileSync(join(__dirname, "..", "admin", "jsonConfig.json"), "utf8"));
			const item = findItem(jsonConfig.items, "maxAmpTotal");
			assert.equal(item.default, 16);
			assert.equal(item.max, MAX_AMP_TOTAL);
			assert.ok(item.default >= item.min && item.default <= item.max);
		});

		it("accepts 0 (budget disabled) as the label and help say, but no active budget below 6 A", () => {
			const jsonConfig = JSON.parse(readFileSync(join(__dirname, "..", "admin", "jsonConfig.json"), "utf8"));
			const item = findItem(jsonConfig.items, "maxAmpTotal");
			assert.equal(item.min, 0, "0 must be enterable - it disables the budget");
			assert.deepEqual(validateMaxAmpTotal(item.min), { ampere: 0, valid: true });
			assert.equal(item.validatorNoSaveOnError, true);
			assert.ok(item.validatorErrorText, "validator error text");
			// the admin validator is a JS expression over `data`
			const validate = new Function("data", `return ${item.validator};`) as (data: Record<string, number>) => boolean;
			assert.equal(validate({ maxAmpTotal: 0 }), true, "0 = disabled");
			for (const value of [6, 19, MAX_AMP_TOTAL]) {
				assert.equal(validate({ maxAmpTotal: value }), true, `${value} A`);
			}
			for (const value of [1, 5]) {
				assert.equal(validate({ maxAmpTotal: value }), false, `${value} A cannot charge any wallbox`);
			}
			for (const file of readdirSync(join(__dirname, "..", "admin", "i18n"))) {
				const texts = JSON.parse(readFileSync(join(__dirname, "..", "admin", "i18n", file), "utf8"));
				assert.ok(texts[item.validatorErrorText], `${file}: ${item.validatorErrorText}`);
			}
		});

		it("sits next to the maximum charging current of the power supply, both with unit A", () => {
			const jsonConfig = JSON.parse(readFileSync(join(__dirname, "..", "admin", "jsonConfig.json"), "utf8"));
			const supply = findItem(jsonConfig.items, "maxChargeCurrent");
			const total = findItem(jsonConfig.items, "maxAmpTotal");
			assert.equal(supply.newLine, true);
			assert.equal(total.newLine, false);
			assert.equal(supply.unit, "A");
			assert.equal(total.unit, "A");
		});
	});

	describe("limitTotalCurrent", () => {
		const box = (requestedAmp: number, minAmp = MIN_CHARGE_CURRENT, chargeNow = false): TotalCurrentParticipant => ({
			requestedAmp,
			minAmp,
			chargeNow,
		});

		it("passes every request through when the budget is disabled", () => {
			for (const budget of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
				assert.deepEqual(limitTotalCurrent([box(16), box(10)], budget), [
					{ allow: true, ampere: 16 },
					{ allow: true, ampere: 10 },
				]);
			}
		});

		it("keeps a single wallbox unchanged when it fits the budget", () => {
			assert.deepEqual(limitTotalCurrent([box(16)], 20), [{ allow: true, ampere: 16 }]);
		});

		it("caps a single wallbox that alone exceeds the whole budget", () => {
			assert.deepEqual(limitTotalCurrent([box(32)], 16), [{ allow: true, ampere: 16 }]);
		});

		it("throttles the wallbox that no longer fits and switches off the one below its minimum", () => {
			// three boxes want 16 A each against a 25 A budget: 16 fits, 9 throttled, nothing left for the third
			assert.deepEqual(limitTotalCurrent([box(16), box(16), box(16)], 25), [
				{ allow: true, ampere: 16 },
				{ allow: true, ampere: 9 },
				{ allow: false, ampere: 0 },
			]);
		});

		it("respects the per-box minimum when throttling", () => {
			// 20 A budget, first takes 16, only 4 A left which is below the 6 A minimum -> second off
			assert.deepEqual(limitTotalCurrent([box(16), box(10)], 20), [
				{ allow: true, ampere: 16 },
				{ allow: false, ampere: 0 },
			]);
		});

		it("serves ChargeNOW before ChargeManager regardless of list order", () => {
			// list order is manager-first, but the ChargeNOW box is served first and claims the budget;
			// only 4 A remain for the manager box, below its 6 A minimum, so it is switched off
			const result = limitTotalCurrent([box(16, MIN_CHARGE_CURRENT, false), box(16, MIN_CHARGE_CURRENT, true)], 20);
			assert.deepEqual(result, [
				{ allow: false, ampere: 0 },
				{ allow: true, ampere: 16 },
			]);
		});

		it("keeps the fuse safe when several idle ChargeNOW boxes are plugged in at once (cold start)", () => {
			// three ChargeNOW boxes each requesting 16 A against a 20 A feed: total draw must never exceed 20 A
			const result = limitTotalCurrent([box(16, 6, true), box(16, 6, true), box(16, 6, true)], 20);
			const totalDraw = result.reduce((sum, r) => sum + r.ampere, 0);
			assert.ok(totalDraw <= 20, `total draw ${totalDraw} A must stay within the 20 A budget`);
			assert.deepEqual(result, [
				{ allow: true, ampere: 16 },
				{ allow: false, ampere: 0 },
				{ allow: false, ampere: 0 },
			]);
		});

		it("skips wallboxes that are not charging without consuming budget", () => {
			assert.deepEqual(limitTotalCurrent([box(0), box(16)], 16), [
				{ allow: false, ampere: 0 },
				{ allow: true, ampere: 16 },
			]);
		});

		it("handles the prepared 10/16/20 A example under a 15 A installation budget", () => {
			// per-box maxima already resolved to 10/16/20; here they request those, capped to a 15 A total
			const result = limitTotalCurrent([box(10), box(16), box(20)], 15);
			assert.deepEqual(result, [
				{ allow: true, ampere: 10 },
				{ allow: false, ampere: 0 },
				{ allow: false, ampere: 0 },
			]);
			assert.ok(result.reduce((sum, r) => sum + r.ampere, 0) <= 15);
		});
	});

	describe("effectiveCurrentDemand", () => {
		const base = { commandedAmp: 16, measuredAmp: 16, wishAmp: 16, minAmp: 6, maxAmp: 16, reclaimDelay: 0 };

		it("reserves the wish while the vehicle is not drawing yet (cold start)", () => {
			// measured below the technical minimum = not really charging -> keep the full reservation
			assert.deepEqual(effectiveCurrentDemand({ ...base, commandedAmp: 10, measuredAmp: 0, wishAmp: 16 }), { demand: 16, reclaimDelay: 0 });
			assert.deepEqual(effectiveCurrentDemand({ ...base, commandedAmp: 10, measuredAmp: 3, wishAmp: 16 }), { demand: 16, reclaimDelay: 0 });
		});

		it("offers one step more when the vehicle draws everything it is allowed", () => {
			// drawing 9 at a 9 A command, wants 16 -> offer 10, no reclaim pending
			assert.deepEqual(effectiveCurrentDemand({ ...base, commandedAmp: 9, measuredAmp: 9, wishAmp: 16 }), { demand: 10, reclaimDelay: 0 });
		});

		it("never offers more than the wish or the maximum", () => {
			assert.deepEqual(effectiveCurrentDemand({ ...base, commandedAmp: 16, measuredAmp: 16, wishAmp: 16, maxAmp: 16 }), { demand: 16, reclaimDelay: 0 });
			assert.deepEqual(effectiveCurrentDemand({ ...base, commandedAmp: 10, measuredAmp: 10, wishAmp: 10 }), { demand: 10, reclaimDelay: 0 });
		});

		it("holds inside the deadband and resets the dwell counter", () => {
			// measured one amp below the command = satisfied/stable -> hold, no reclaim
			assert.deepEqual(effectiveCurrentDemand({ ...base, commandedAmp: 10, measuredAmp: 9, wishAmp: 16, reclaimDelay: 2 }), {
				demand: 10,
				reclaimDelay: 0,
			});
		});

		it("holds the reservation while confirming a sustained under-draw", () => {
			// commanded 16, only drawing 8: count up but keep reserving 16 until the dwell elapses
			let delay = 0;
			for (let cycle = 1; cycle <= RECLAIM_DELAY_CYCLES; cycle++) {
				const r = effectiveCurrentDemand({ ...base, commandedAmp: 16, measuredAmp: 8, wishAmp: 16, reclaimDelay: delay });
				assert.equal(r.demand, 16, `cycle ${cycle} should still reserve the full command`);
				assert.equal(r.reclaimDelay, cycle);
				delay = r.reclaimDelay;
			}
		});

		it("reclaims to measured + headroom once the under-draw is sustained", () => {
			// after the dwell, reserve only 8 + 1 = 9 and free the rest
			const r = effectiveCurrentDemand({ ...base, commandedAmp: 16, measuredAmp: 8, wishAmp: 16, reclaimDelay: RECLAIM_DELAY_CYCLES });
			assert.equal(r.demand, 9);
			assert.ok(r.reclaimDelay > RECLAIM_DELAY_CYCLES);
		});

		it("parks stably at the vehicle limit without flapping", () => {
			// after reclaiming to 9, the vehicle keeps drawing 8 -> hold at 9 (measured within the deadband), no re-reclaim
			const r = effectiveCurrentDemand({ ...base, commandedAmp: 9, measuredAmp: 8, wishAmp: 16, reclaimDelay: 0 });
			assert.deepEqual(r, { demand: 9, reclaimDelay: 0 });
		});

		it("never reclaims below the per-box minimum", () => {
			// drawing 4 A (abnormally low) against a 6 A minimum -> floor the demand at the minimum
			const r = effectiveCurrentDemand({ ...base, commandedAmp: 16, measuredAmp: 4, wishAmp: 16, minAmp: 6, reclaimDelay: RECLAIM_DELAY_CYCLES });
			// measured 4 is below MIN_CHARGE_CURRENT -> treated as "not drawing", reserves the wish
			assert.equal(r.demand, 16);
		});

		it("falls back to the wish on invalid input", () => {
			assert.deepEqual(effectiveCurrentDemand({ ...base, measuredAmp: Number.NaN, wishAmp: 12 }), { demand: 12, reclaimDelay: 0 });
		});
	});

	describe("decisionAfterPhaseSwitch", () => {
		const stop: ChargeManagerDecision = {
			action: "disable",
			reason: "insufficient-surplus",
			optimalCurrent: 7,
			nextState: { currentAmp: 7, shutdownDelay: 0 },
		};

		it("goes on charging instead of stopping once the carried current reaches the minimum", () => {
			assert.deepEqual(decisionAfterPhaseSwitch(stop, 16, 8), {
				action: "enable",
				reason: "charging-current",
				optimalCurrent: 7,
				nextState: { currentAmp: 16, shutdownDelay: 0 },
			});
			assert.equal(decisionAfterPhaseSwitch(stop, 8, 8).action, "enable");
		});

		it("still stops when the carried current stays below the minimum or is unusable", () => {
			for (const carriedAmp of [7, 0, Number.NaN]) {
				const decision = decisionAfterPhaseSwitch(stop, carriedAmp, 8);
				assert.equal(decision.action, "disable", String(carriedAmp));
				assert.equal(decision.nextState.shutdownDelay, 0);
			}
		});

		it("only carries the current over for every other decision", () => {
			const invalid: ChargeManagerDecision = {
				action: "disable",
				reason: "invalid-input",
				optimalCurrent: null,
				nextState: { currentAmp: 0, shutdownDelay: 0 },
			};
			assert.deepEqual(decisionAfterPhaseSwitch(invalid, 16, 8), { ...invalid, nextState: { currentAmp: 16, shutdownDelay: 0 } });
			const hold: ChargeManagerDecision = { action: "hold", reason: "shutdown-delay", optimalCurrent: 7, nextState: { currentAmp: 7, shutdownDelay: 5 } };
			assert.deepEqual(decisionAfterPhaseSwitch(hold, 16, 8), { ...hold, nextState: { currentAmp: 16, shutdownDelay: 5 } });
		});

		it("switches a three-phase charge down instead of stopping it when the shutdown delay runs out", () => {
			// 2026-09-26 12:22:43: 8-16 A, three phases, 5109 W - the shutdown withdrew the release
			// with the three-minute down dwell at 8 of 18 cycles, and one phase restarted 40 s later
			const shared = {
				solarPower: 5109 + 100,
				houseConsumption: 0,
				chargerPower: 0,
				subtractChargerPower: false,
				batterySoc: null,
				minBatterySoc: 70,
				batteryMode: "disabled" as const,
				reservePower: 100,
				maximumBatteryBonus: 2000,
			};
			const charging: FleetParticipant = {
				phases: 3,
				minimumChargeCurrent: 8,
				maximumChargeCurrent: 16,
				state: { currentAmp: 7, shutdownDelay: SHUTDOWN_DELAY_CYCLES },
				claimsPower: true,
				released: true,
			};
			const [decision] = decideChargeManagerFleet(shared, [charging]);
			assert.equal(decision.action, "disable");
			const phase = decidePhaseSwitch({
				currentPhases: 3,
				availablePower: decision.availablePower,
				minimumChargeCurrent: 8,
				maximumChargeCurrent: 16,
				switchDelay: 7,
				upDelayCycles: 6,
				downDelayCycles: decision.reason === "insufficient-surplus" ? 0 : 18,
			});
			assert.equal(phase.targetPhases, 1);
			const carriedAmp = carryCurrentOverPhaseSwitch(decision.nextState.currentAmp, 3, 1, 8, 16, decision.availablePower);
			const after = decisionAfterPhaseSwitch(decision, carriedAmp, 8);
			assert.equal(after.action, "enable");
			assert.ok(after.nextState.currentAmp * PHASE_VOLTAGE <= 5109, `${after.nextState.currentAmp} A on one phase`);
		});
	});

	describe("phaseModeToSend", () => {
		it("sends nothing when the charger already reports the requested mode", () => {
			assert.equal(phaseModeToSend(false, 1), null);
			assert.equal(phaseModeToSend(true, 3), null);
		});

		it("sends the requested mode when the charger reports another one", () => {
			assert.equal(phaseModeToSend(true, 1), 2);
			assert.equal(phaseModeToSend(false, 3), 1);
		});

		it("sends the requested mode when the reported mode is automatic, unknown or invalid", () => {
			for (const enabledPhases of [0, 2, Number.NaN]) {
				assert.equal(phaseModeToSend(false, enabledPhases), 1);
				assert.equal(phaseModeToSend(true, enabledPhases), 2);
			}
		});
	});

	describe("requestedAllowAfter", () => {
		it("takes a release request the charger already reports as met", () => {
			// ChargeManager stops after the vehicle was unplugged: the charger already reports alw=0,
			// so the withdrawal is not written - the old release must not stay the request
			assert.equal(requestedAllowAfter([{ parameter: "alw", value: 0 }], { alw: 0 }, 1), 0);
			assert.equal(
				requestedAllowAfter(
					[
						{ parameter: "amp", value: 10 },
						{ parameter: "alw", value: 1 },
					],
					{ alw: 1, amp: 6 },
					0,
				),
				1,
			);
		});

		it("keeps the request while the release still has to be written", () => {
			assert.equal(requestedAllowAfter([{ parameter: "alw", value: 1 }], { alw: 0 }, 0), 0);
			assert.equal(requestedAllowAfter([{ parameter: "alw", value: 0 }], { alw: 1 }, 1), 1);
			assert.equal(requestedAllowAfter([{ parameter: "alw", value: 1 }], { alw: 0 }, null), null);
		});

		it("keeps the request without a release command or a usable reading", () => {
			assert.equal(requestedAllowAfter([{ parameter: "amp", value: 10 }], { alw: 0, amp: 10 }, 1), 1);
			assert.equal(requestedAllowAfter([], { alw: 0 }, 1), 1);
			assert.equal(requestedAllowAfter([{ parameter: "alw", value: 0 }], {}, 1), 1);
			assert.equal(requestedAllowAfter([{ parameter: "alw", value: 0 }], { alw: Number.NaN }, 1), 1);
		});

		it("stops counting ignored releases once the unplugged charger reports alw=0", () => {
			// 2026-11-25: ChargeNOW released (alw=1 written), vehicle unplugged, ChargeManager stopped -
			// 30 cycles later the log said the release was ignored 30 times
			let requested: number | null = 1;
			let rejects = 0;
			for (let cycle = 0; cycle < 40; cycle++) {
				requested = requestedAllowAfter([{ parameter: "alw", value: 0 }], { alw: 0 }, requested);
				rejects = updateReleaseRejects(0, requested, rejects);
			}
			assert.equal(rejects, 0);
		});

		it("main.ts takes a met request before thinning out and clears it with both modes off", () => {
			const source = readFileSync(join(__dirname, "main.ts"), "utf8");
			const config = source.slice(source.indexOf("let pending = dropUnchangedChargerCommands"), source.indexOf("if (holdRejectedRelease("));
			assert.ok(config.includes("requestedAllowAfter(commands, this.wallboxInfoList[iWB].Reported,"), "Charge_Config");
			const bothOff = source.slice(source.indexOf("both modes off: if the adapter"), source.indexOf("totalChargeEnergy +="));
			assert.ok(/RequestedAllow = null;/.test(bothOff) && /ReleaseRejects = 0;/.test(bothOff), "both modes off");
		});
	});

	describe("updateReleaseRejects / holdRejectedRelease", () => {
		it("counts only releases the charger did not apply", () => {
			assert.equal(updateReleaseRejects(0, 1, 0), 1);
			assert.equal(updateReleaseRejects(0, 1, 4), 5);
			assert.equal(updateReleaseRejects(1, 1, 4), 0);
			assert.equal(updateReleaseRejects(0, 0, 4), 0);
		});

		it("counts nothing without a request or a usable reading", () => {
			assert.equal(updateReleaseRejects(0, null, 4), 0);
			assert.equal(updateReleaseRejects(Number.NaN, 1, 4), 0);
		});

		it("survives a corrupt counter", () => {
			assert.equal(updateReleaseRejects(0, 1, Number.NaN), 1);
			assert.equal(updateReleaseRejects(0, 1, -7), 1);
			assert.equal(updateReleaseRejects(0, 1, 2.6), 3);
		});

		it("retries every cycle up to the limit, for every car state", () => {
			// the logged wake-ups happened after 2 to 7 consecutive writes - thinning them out
			// earlier than that would cut charging off exactly where it was about to start
			for (let rejects = 0; rejects < RELEASE_RETRY_LIMIT; rejects++) {
				assert.equal(holdRejectedRelease(rejects, CAR_STATE_FINISHED), false);
			}
			for (const carState of [0, 1, 2, 3]) {
				assert.equal(holdRejectedRelease(RELEASE_RETRY_LIMIT * 10, carState), false);
			}
		});

		it("thins the retries out instead of giving up", () => {
			assert.equal(holdRejectedRelease(RELEASE_RETRY_LIMIT, CAR_STATE_FINISHED), false);
			for (let offset = 1; offset < RELEASE_RETRY_INTERVAL; offset++) {
				assert.equal(holdRejectedRelease(RELEASE_RETRY_LIMIT + offset, CAR_STATE_FINISHED), true);
			}
			assert.equal(holdRejectedRelease(RELEASE_RETRY_LIMIT + RELEASE_RETRY_INTERVAL, CAR_STATE_FINISHED), false);
			assert.equal(holdRejectedRelease(RELEASE_RETRY_LIMIT + RELEASE_RETRY_INTERVAL * 100, CAR_STATE_FINISHED), false);
		});

		it("does not hold on a corrupt counter", () => {
			assert.equal(holdRejectedRelease(Number.NaN, CAR_STATE_FINISHED), false);
		});

		it("never stops retrying, so a late wake-up still starts charging", () => {
			// the 2026-09-19 stretch: 540 cycles of "write alw=1, read back alw=0" at car state 4
			let rejects = 0;
			let writes = 0;
			const writtenAt: number[] = [];
			for (let cycle = 0; cycle < 540; cycle++) {
				if (!holdRejectedRelease(rejects, CAR_STATE_FINISHED)) {
					writes++;
					writtenAt.push(cycle);
				}
				// the charger keeps reporting 0 whether or not this cycle wrote
				rejects = updateReleaseRejects(0, 1, rejects);
			}
			// every one of the logged wake-ups (2 to 7 consecutive writes) is still covered
			assert.deepEqual(writtenAt.slice(0, 8), [0, 1, 2, 3, 4, 5, 6, 7]);
			// but the 90 minutes of hammering are cut down by more than half
			assert.ok(writes < 130, `expected well under 130 writes, got ${writes}`);
			// and the gap between retries never grows beyond the interval
			const gaps = writtenAt.slice(1).map((cycle, i) => cycle - writtenAt[i]);
			assert.equal(Math.max(...gaps), RELEASE_RETRY_INTERVAL);
		});
	});

	describe("resolvePhaseModeWrite", () => {
		it("fixes one or three phases and ends automatic switching", () => {
			assert.deepEqual(resolvePhaseModeWrite(1, true, 3), { auto: false, charge3Phase: false });
			assert.deepEqual(resolvePhaseModeWrite(3, true, 1), { auto: false, charge3Phase: true });
			assert.deepEqual(resolvePhaseModeWrite(3, false, 0), { auto: false, charge3Phase: true });
		});

		it("enables automatic switching only when the wallbox allows it", () => {
			assert.deepEqual(resolvePhaseModeWrite(PHASE_MODE_AUTO, true, 1), { auto: true, managedCharge3Phase: false });
			assert.equal(resolvePhaseModeWrite(PHASE_MODE_AUTO, false, 1), null);
		});

		it("starts automatic switching from the active phase count, so a running three-phase charge stays three-phase", () => {
			assert.deepEqual(resolvePhaseModeWrite(PHASE_MODE_AUTO, true, 3), { auto: true, managedCharge3Phase: true });
			// unknown phase count (psm not reported): no three-phase claim
			assert.deepEqual(resolvePhaseModeWrite(PHASE_MODE_AUTO, true, 0), { auto: true, managedCharge3Phase: false });
		});

		it("rejects every other value", () => {
			for (const value of [2, -1, 4, 1.5, Number.NaN, "0", "1", "3", true, false, null, undefined]) {
				assert.equal(resolvePhaseModeWrite(value, true, 3), null, String(value));
			}
		});
	});

	describe("autoPhaseSupported", () => {
		it("keeps automatic switching on gen 3+ hardware", () => {
			assert.equal(autoPhaseSupported(true, true), true);
		});

		it("drops it for a charger that answered without API V2", () => {
			assert.equal(autoPhaseSupported(false, true), false);
		});

		it("keeps it while the hardware is not known yet", () => {
			assert.equal(autoPhaseSupported(false, false), true);
			assert.equal(autoPhaseSupported(false, null), true);
		});
	});

	describe("phaseModeOf", () => {
		it("reports automatic before the manual phase request", () => {
			assert.equal(phaseModeOf(true, true), PHASE_MODE_AUTO);
			assert.equal(phaseModeOf(true, false), PHASE_MODE_AUTO);
		});

		it("reports the manual phase request otherwise", () => {
			assert.equal(phaseModeOf(false, true), 3);
			assert.equal(phaseModeOf(false, false), 1);
		});
	});

	describe("decideIdleRelease", () => {
		const idleState = { idleDelay: 0, latched: false };
		function input(overrides: Partial<IdleReleaseInput> = {}): IdleReleaseInput {
			return { releaseActive: true, carState: 2, chargePower: 0, controllerAction: "hold", delayCycles: 3, state: idleState, ...overrides };
		}

		it("withdraws the release once a connected vehicle ignored it for the whole delay", () => {
			let state = idleState;
			const withdrawals: boolean[] = [];
			for (let cycle = 0; cycle < 3; cycle++) {
				const decision = decideIdleRelease(input({ state }));
				withdrawals.push(decision.withdraw);
				state = decision.nextState;
			}
			assert.deepEqual(withdrawals, [false, false, true]);
			assert.deepEqual(state, { idleDelay: 0, latched: true });
		});

		it("counts waiting (3) and finished (4) vehicles as idle", () => {
			for (const carState of [3, 4]) {
				assert.equal(decideIdleRelease(input({ carState, state: { idleDelay: 2, latched: false } })).withdraw, true);
			}
		});

		it("resets the delay while the vehicle draws power", () => {
			const decision = decideIdleRelease(input({ chargePower: 1400, state: { idleDelay: 2, latched: false } }));
			assert.deepEqual(decision, { withdraw: false, nextState: idleState });
		});

		it("treats the power threshold as exclusive", () => {
			assert.equal(decideIdleRelease(input({ chargePower: IDLE_CHARGE_POWER - 1, state: { idleDelay: 2, latched: false } })).withdraw, true);
			assert.equal(decideIdleRelease(input({ chargePower: IDLE_CHARGE_POWER, state: { idleDelay: 2, latched: false } })).withdraw, false);
		});

		it("does not count without an active release or without a vehicle", () => {
			assert.deepEqual(decideIdleRelease(input({ releaseActive: false, state: { idleDelay: 2, latched: false } })).nextState, idleState);
			assert.deepEqual(decideIdleRelease(input({ carState: 1, state: { idleDelay: 2, latched: false } })).nextState, idleState);
			assert.deepEqual(decideIdleRelease(input({ carState: 0, state: { idleDelay: 2, latched: false } })).nextState, idleState);
		});

		it("ignores invalid power readings instead of withdrawing", () => {
			for (const chargePower of [Number.NaN, Number.POSITIVE_INFINITY]) {
				assert.equal(decideIdleRelease(input({ chargePower, state: { idleDelay: 2, latched: false } })).withdraw, false);
			}
		});

		it("keeps the release withdrawn while latched, even if the controller wants to enable", () => {
			const decision = decideIdleRelease(input({ controllerAction: "enable", chargePower: 0, state: { idleDelay: 0, latched: true } }));
			assert.deepEqual(decision, { withdraw: false, nextState: { idleDelay: 0, latched: true } });
		});

		it("clears the latch when the vehicle is unplugged or the surplus ends", () => {
			const latched = { idleDelay: 0, latched: true };
			assert.equal(decideIdleRelease(input({ carState: 1, state: latched })).nextState.latched, false);
			assert.equal(decideIdleRelease(input({ controllerAction: "disable", state: latched })).nextState.latched, false);
		});

		it("never waits less than one cycle and survives a corrupt delay counter", () => {
			assert.equal(decideIdleRelease(input({ delayCycles: 0 })).withdraw, true);
			assert.equal(decideIdleRelease(input({ delayCycles: 2, state: { idleDelay: Number.NaN, latched: false } })).withdraw, false);
		});
	});

	describe("decideChargeNowEnd", () => {
		const fresh = { sawVehicle: false, sawCharging: false, idleDelay: 0 };
		const charged = { sawVehicle: true, sawCharging: true, idleDelay: 0 };
		function input(overrides: Partial<ChargeNowEndInput> = {}): ChargeNowEndInput {
			return { carState: 2, stopWhenCarIdle: true, releaseActive: true, chargePower: 7000, delayCycles: 3, state: fresh, ...overrides };
		}

		it("keeps waiting while no vehicle was plugged in yet", () => {
			// switching ChargeNOW on and plugging in a moment later is the normal order of operations
			assert.deepEqual(decideChargeNowEnd(input({ carState: 1 })), { end: null, nextState: fresh });
		});

		it("ends the session when the vehicle is unplugged", () => {
			const decision = decideChargeNowEnd(input({ carState: 1, state: { ...fresh, sawVehicle: true } }));
			assert.deepEqual(decision, { end: "unplugged", nextState: fresh });
		});

		it("remembers a plugged-in vehicle in every connected car state", () => {
			for (const carState of [2, 3, 4]) {
				assert.equal(decideChargeNowEnd(input({ carState })).nextState.sawVehicle, true, `car ${carState}`);
			}
		});

		it("does not count an unknown car state as a vehicle", () => {
			// a failed read reports car state 0; it must not turn the next "no vehicle" into an unplug
			for (const carState of [0, 5, Number.NaN]) {
				assert.deepEqual(decideChargeNowEnd(input({ carState })), { end: null, nextState: fresh }, `car ${carState}`);
			}
		});

		it("keeps a running session across an unknown car state", () => {
			const decision = decideChargeNowEnd(input({ carState: 0, chargePower: 0, state: { ...charged, idleDelay: 2 } }));
			assert.deepEqual(decision, { end: null, nextState: charged });
		});

		it("ends the session once the vehicle drew no power for the whole idle delay", () => {
			let state = charged;
			const ends: (string | null)[] = [];
			for (let cycle = 0; cycle < 3; cycle++) {
				const decision = decideChargeNowEnd(input({ carState: 4, chargePower: 0, state }));
				ends.push(decision.end);
				state = decision.nextState;
			}
			assert.deepEqual(ends, [null, null, "idle"]);
			assert.deepEqual(state, fresh);
		});

		it("rides out the short car state 4 of a phase switch", () => {
			let state = fresh;
			for (const [carState, chargePower] of [
				[2, 4100],
				[4, 0],
				[4, 0],
				[2, 4100],
			] as const) {
				const decision = decideChargeNowEnd(input({ carState, chargePower, state }));
				assert.equal(decision.end, null);
				state = decision.nextState;
			}
			assert.deepEqual(state, charged);
		});

		it("never ends an idle session without stopWhenCarIdle", () => {
			const decision = decideChargeNowEnd(input({ carState: 4, chargePower: 0, stopWhenCarIdle: false, state: { ...charged, idleDelay: 2 } }));
			assert.deepEqual(decision, { end: null, nextState: charged });
		});

		it("never counts a missing power reading as idle", () => {
			const decision = decideChargeNowEnd(input({ carState: 4, chargePower: Number.NaN, state: { ...charged, idleDelay: 2 } }));
			assert.equal(decision.end, null);
		});

		it("waits for a vehicle that has not started charging yet", () => {
			// 2026-12-07: the vehicle drew 0 W for 5 minutes after plug-in (battery warm-up) and ChargeNOW
			// ended at 12:25:34; switched on again, the vehicle charged at 9.85 kW from 12:30:05
			let state = fresh;
			for (let cycle = 0; cycle < 30; cycle++) {
				const decision = decideChargeNowEnd(input({ carState: cycle % 2 ? 3 : 2, chargePower: 0, state }));
				assert.equal(decision.end, null, `cycle ${cycle}`);
				state = decision.nextState;
			}
			assert.deepEqual(state, { sawVehicle: true, sawCharging: false, idleDelay: 0 });
		});

		it("starts the idle delay only after the vehicle charged", () => {
			let state = decideChargeNowEnd(input({ carState: 2, chargePower: 9850, state: { ...fresh, sawVehicle: true } })).nextState;
			assert.deepEqual(state, charged);
			const ends: (string | null)[] = [];
			for (let cycle = 0; cycle < 3; cycle++) {
				const decision = decideChargeNowEnd(input({ carState: 4, chargePower: 0, state }));
				ends.push(decision.end);
				state = decision.nextState;
			}
			assert.deepEqual(ends, [null, null, "idle"]);
		});

		it("counts charging from the idle threshold on, not below it", () => {
			const below = decideChargeNowEnd(input({ chargePower: IDLE_CHARGE_POWER - 1 })).nextState.sawCharging;
			const at = decideChargeNowEnd(input({ chargePower: IDLE_CHARGE_POWER })).nextState.sawCharging;
			assert.deepEqual([below, at], [false, true]);
		});

		it("never counts a missing, negative or infinite power reading as charging", () => {
			// the charger reports -320 W for a moment at charge start; a failed read gives NaN
			for (const chargePower of [Number.NaN, -320, Number.POSITIVE_INFINITY]) {
				assert.equal(decideChargeNowEnd(input({ chargePower })).nextState.sawCharging, false, `power ${chargePower}`);
			}
		});

		it("does not count power in an unknown car state as charging", () => {
			assert.equal(decideChargeNowEnd(input({ carState: 0, chargePower: 7000 })).nextState.sawCharging, false);
		});

		it("forgets the charging after an unplug", () => {
			assert.deepEqual(decideChargeNowEnd(input({ carState: 1, state: charged })).nextState, fresh);
		});
	});

	describe("chargerPauseMs", () => {
		it("takes a reported pause and falls back to the default for anything unusable", () => {
			assert.equal(chargerPauseMs(600000, 1), 600000);
			assert.equal(chargerPauseMs(0, 1), 0);
			for (const value of [undefined, null, -1, Number.NaN, Number.POSITIVE_INFINITY, "600000"]) {
				assert.equal(chargerPauseMs(value, DEFAULT_PHASE_TOGGLE_WAIT_MS), DEFAULT_PHASE_TOGGLE_WAIT_MS, String(value));
			}
		});
	});

	describe("phaseSwitchStartsWait", () => {
		it("starts the wait for a switch while the car charges", () => {
			assert.equal(phaseSwitchStartsWait(2), true);
		});

		it("leaves the next switch free after one before the car draws current", () => {
			// 2026-11-14 15:07:34: 3 -> 1 phase together with the release at car=3; the lift to three
			// phases a minute later then waited the full 10 minutes with 800 W going to the grid
			for (const carState of [1, 3, CAR_STATE_FINISHED]) {
				assert.equal(phaseSwitchStartsWait(carState), false, String(carState));
			}
		});

		it("keeps the wait for an unknown or invalid car state", () => {
			for (const carState of [0, 5, -1, Number.NaN, "3", null, undefined]) {
				assert.equal(phaseSwitchStartsWait(carState), true, String(carState));
			}
		});

		it("main.ts only starts the wait through it when the switch was written", () => {
			const source = readFileSync(join(__dirname, "main.ts"), "utf8");
			assert.equal(source.split("LastPhaseSwitchMs = Date.now()").length, 2, "one place starts the wait");
			const compact = source.replace(/\s+/g, " ");
			assert.ok(
				compact.includes(
					"if (phaseSwitchStartsWait(this.wallboxInfoList[iWB].CarState)) { this.wallboxInfoList[iWB].LastPhaseSwitchMs = Date.now(); }",
				),
			);
		});

		// Switch_3Phases itself is not unit-tested (HTTP write). After a successful write it sets
		// LastPhaseSwitchMs only when phaseSwitchStartsWait is true; the AutoPhase plan then
		// blocks with lastSwitch !== null && now - lastSwitch < PhaseToggleWaitMs (main.ts).
		const lastSwitchAfterWrite = (carState: unknown, writtenAt: number): number | null => (phaseSwitchStartsWait(carState) ? writtenAt : null);
		const waitBlocks = (lastSwitch: number | null, now: number): boolean => lastSwitch !== null && now - lastSwitch < DEFAULT_PHASE_TOGGLE_WAIT_MS;
		const dueUp = {
			currentPhases: 1 as const,
			availablePower: 32 * PHASE_VOLTAGE,
			minimumChargeCurrent: MIN_CHARGE_CURRENT,
			maximumChargeCurrent: 32,
			switchDelay: PHASE_SWITCH_DELAY_CYCLES,
		};

		it("does not block the next switch after one written before the car draws current", () => {
			const writtenAt = 1_000_000;
			// one minute later, well inside the default 10-minute mptwt
			const later = writtenAt + PHASE_SWITCH_UP_DELAY_MS;
			for (const carState of [1, 3, CAR_STATE_FINISHED]) {
				const lastSwitch = lastSwitchAfterWrite(carState, writtenAt);
				const blocked = waitBlocks(lastSwitch, later);
				assert.equal(lastSwitch, null, String(carState));
				assert.equal(blocked, false, String(carState));
				assert.deepEqual(decidePhaseSwitch({ ...dueUp, blocked }), { targetPhases: 3, switchDelay: 0 }, String(carState));
			}
		});

		it("keeps the next switch blocked until mptwt after one written while the car charges", () => {
			const writtenAt = 1_000_000;
			const lastSwitch = lastSwitchAfterWrite(2, writtenAt);
			assert.equal(lastSwitch, writtenAt);
			const duringWait = writtenAt + PHASE_SWITCH_UP_DELAY_MS;
			const blockedDuring = waitBlocks(lastSwitch, duringWait);
			assert.equal(blockedDuring, true);
			assert.deepEqual(decidePhaseSwitch({ ...dueUp, blocked: blockedDuring }), { targetPhases: 1, switchDelay: 0 });
			const afterWait = writtenAt + DEFAULT_PHASE_TOGGLE_WAIT_MS;
			const blockedAfter = waitBlocks(lastSwitch, afterWait);
			assert.equal(blockedAfter, false);
			assert.deepEqual(decidePhaseSwitch({ ...dueUp, blocked: blockedAfter }), { targetPhases: 3, switchDelay: 0 });
		});
	});

	describe("planningPhases", () => {
		it("plans with a decided switch that waits for the release", () => {
			assert.equal(planningPhases(1, 3), 1);
			assert.equal(planningPhases(3, 1), 3);
		});

		it("falls back to the reported phase count without a usable pending switch", () => {
			for (const pending of [null, 0, 2, 4, -1, Number.NaN]) {
				assert.equal(planningPhases(pending, 3), 3, String(pending));
			}
		});
	});

	describe("phasesInUse", () => {
		it("takes the fixed phase mode the charger reports", () => {
			assert.equal(phasesInUse(1, 1, 3), 1);
			assert.equal(phasesInUse(3, 2, 1), 3);
		});

		it("takes the phases in use while the charger switches the phases itself (psm 0)", () => {
			assert.equal(phasesInUse(0, 0, 1), 1);
			assert.equal(phasesInUse(0, 0, 3), 3);
		});

		it("reports 0 (unknown) without a fixed mode and without a usable phase count in use", () => {
			// psm 0 with the contactor open, two phases in use, garbage, or no psm read yet
			for (const [enabled, psm, active] of [
				[0, 0, 0],
				[0, 0, 2],
				[0, 0, -1],
				[0, 0, Number.NaN],
				[0, Number.NaN, 3],
			]) {
				assert.equal(phasesInUse(enabled, psm, active), 0, `${enabled}/${psm}/${active}`);
			}
		});
	});

	describe("phaseSwitchDwellCycles", () => {
		it("keeps the dwell while charging is forced on", () => {
			assert.equal(phaseSwitchDwellCycles(PHASE_SWITCH_DOWN_DELAY_MS, 10000, FORCE_STATE_ON), 18);
			assert.equal(phaseSwitchDwellCycles(PHASE_SWITCH_UP_DELAY_MS, 7000, FORCE_STATE_ON), 9);
		});

		it("plans a switch at once while the charger is held off or its state is unknown", () => {
			// 2026-09-23 15:15-15:18: three minutes of dwell before a PV start on one phase
			for (const forceState of [FORCE_STATE_NEUTRAL, 1, 3, Number.NaN, "2", null, undefined]) {
				assert.equal(phaseSwitchDwellCycles(PHASE_SWITCH_DOWN_DELAY_MS, 10000, forceState), 0, String(forceState));
			}
		});
	});

	describe("mayWritePhaseSwitch", () => {
		it("switches while the release is active and stays active", () => {
			// 2026-09-22 13:56: 1 -> 3 phases during a charge, charging again after 20 seconds
			assert.equal(mayWritePhaseSwitch(FORCE_STATE_ON, "enable"), true);
			assert.equal(mayWritePhaseSwitch(FORCE_STATE_ON, "hold"), true);
		});

		it("never switches a charger that is held off or about to be", () => {
			for (const forceState of [FORCE_STATE_NEUTRAL, 1, 3, Number.NaN, "2", null, undefined]) {
				for (const action of ["enable", "hold", "disable"] as const) {
					assert.equal(mayWritePhaseSwitch(forceState, action), false, `frc ${String(forceState)}, ${action}`);
				}
			}
			assert.equal(mayWritePhaseSwitch(FORCE_STATE_ON, "disable"), false);
		});
	});

	describe("releaseReadback", () => {
		it("has no readback while the charger decides by itself", () => {
			// 2026-09-23 09:38: after a restart 60.6 reported alw false with frc 0 - a withdrawal was never sent
			assert.equal(releaseReadback(0, FORCE_STATE_NEUTRAL), undefined);
			assert.equal(releaseReadback(1, FORCE_STATE_NEUTRAL), undefined);
		});

		it("keeps the reported release for every other force state, also a missing or unusable one", () => {
			// 1 = off, 2 = on, 3 = undocumented
			for (const forceState of [1, 2, 3, Number.NaN, "0", null, undefined]) {
				assert.equal(releaseReadback(0, forceState), 0, String(forceState));
				assert.equal(releaseReadback(1, forceState), 1, String(forceState));
			}
			assert.equal(releaseReadback(undefined, 1), undefined);
		});
	});

	describe("enforceOffState", () => {
		it("holds off a charger in force state neutral the adapter did not release", () => {
			// 2026-09-22 18:19: 60.6 came back from a firmware restart with frc 0 and charged 6.1 kW from the grid
			assert.equal(enforceOffState(FORCE_STATE_NEUTRAL, false), true);
		});

		it("leaves a release the adapter gave itself running", () => {
			assert.equal(enforceOffState(FORCE_STATE_NEUTRAL, true), false);
		});

		it("leaves a held-off charger, force state on and an unusable force state alone", () => {
			for (const forceState of [1, 2, 3, -0.5, Number.NaN, "0", null, undefined, false]) {
				assert.equal(enforceOffState(forceState, false), false, String(forceState));
			}
		});
	});

	describe("chargePowerFromStatusV1", () => {
		// API V1 nrg of the go-e V4 charging a Renault Zoe on three phases (log of 2026-09-21 18:36)
		const charging = [233.12, 234.67, 236.84, 2.79, 118, 118, 118, 23, 23, 23, 0, 709, 85.34, 84.88, 84.54, 100];
		const withPower = (raw: unknown): unknown[] => charging.map((value, index) => (index === 11 ? raw : value));

		it("reads the total power in units of 10 W", () => {
			assert.equal(chargePowerFromStatusV1(charging), 7090);
			assert.equal(chargePowerFromStatusV1(withPower("709")), 7090);
		});

		it("keeps zero and the small negative readings of a stopping vehicle", () => {
			assert.equal(chargePowerFromStatusV1(withPower(0)), 0);
			assert.equal(chargePowerFromStatusV1(withPower(-34)), -340);
		});

		it("returns NaN for a missing or malformed reading, which never counts as idle", () => {
			for (const nrg of [undefined, null, "709", {}, [], charging.slice(0, 11)]) {
				assert.ok(Number.isNaN(chargePowerFromStatusV1(nrg)), JSON.stringify(nrg));
			}
			for (const raw of [null, true, "", "  ", "abc", Number.NaN, Number.POSITIVE_INFINITY]) {
				assert.ok(Number.isNaN(chargePowerFromStatusV1(withPower(raw))), String(raw));
			}
		});
	});

	describe("withdrawReleaseWithModesOff", () => {
		it("withdraws an active release the adapter gave", () => {
			assert.equal(withdrawReleaseWithModesOff(true, true), true);
		});

		it("leaves a release from the app, the button or a charger restart alone", () => {
			// 2026-09-21: every such release was withdrawn within one cycle until the Zoe gave up
			assert.equal(withdrawReleaseWithModesOff(true, false), false);
		});

		it("sends nothing when no release is active or its state is unknown", () => {
			for (const chargingAllowed of [false, null, undefined, 1, "true", Number.NaN]) {
				assert.equal(withdrawReleaseWithModesOff(chargingAllowed, true), false, `ChargingAllowed ${String(chargingAllowed)}`);
			}
		});
	});

	describe("seedChargeManagerState", () => {
		it("takes over a running charge at the current the charger reports", () => {
			// 2026-09-21: taken over with a used-up shutdown delay, the ChargeManager withdrew the release at once
			assert.deepEqual(seedChargeManagerState(1, 10, MIN_CHARGE_CURRENT, 16), { currentAmp: 10, shutdownDelay: 0 });
		});

		it("clamps the reported current into the ChargeManager range", () => {
			assert.equal(seedChargeManagerState(1, 32, MIN_CHARGE_CURRENT, 16).currentAmp, 16);
			assert.equal(seedChargeManagerState(1, 16, MIN_CHARGE_CURRENT, 16).currentAmp, 16);
			assert.equal(seedChargeManagerState(1, 3, 8, 16).currentAmp, 8);
			assert.equal(seedChargeManagerState(1, 10.7, MIN_CHARGE_CURRENT, 16).currentAmp, 10);
		});

		it("starts from 0 A without an active release or without a valid reading", () => {
			for (const [allow, amp] of [
				[0, 10],
				[undefined, 10],
				[Number.NaN, 10],
				[1, undefined],
				[1, Number.NaN],
				[1, 0],
				[1, -5],
			] as [number | undefined, number | undefined][]) {
				assert.deepEqual(seedChargeManagerState(allow, amp, MIN_CHARGE_CURRENT, 16), { currentAmp: 0, shutdownDelay: 0 }, `alw ${allow}, amp ${amp}`);
			}
		});
	});

	describe("parseWallboxIndex", () => {
		it("returns the index of a configured wallbox", () => {
			assert.equal(parseWallboxIndex("Wallbox_0", 2), 0);
			assert.equal(parseWallboxIndex("Wallbox_1", 2), 1);
		});

		it("rejects a wallbox number that is not configured instead of failing later", () => {
			for (const segment of ["Wallbox_2", "Wallbox_5", "Wallbox_-1", "Wallbox_", "Wallbox_x", "Wallbox_1.5", "Wallbox_1e3", "Settings"]) {
				assert.equal(parseWallboxIndex(segment, 2), null, segment);
			}
			assert.equal(parseWallboxIndex("Wallbox_0", 0), null);
		});
	});

	describe("isConnectionError", () => {
		it("takes timeouts, refused or unreachable hosts and HTTP status errors for connection problems", () => {
			const axiosError = (code?: string, status?: number): unknown =>
				Object.assign(new Error(`Request failed`), { isAxiosError: true, code, response: status ? { status } : undefined });
			assert.equal(isConnectionError(axiosError("ECONNABORTED")), true);
			assert.equal(isConnectionError(axiosError("ERR_NETWORK")), true);
			assert.equal(isConnectionError(axiosError("ERR_BAD_REQUEST", 404)), true);
			assert.equal(isConnectionError(axiosError("ERR_BAD_RESPONSE", 500)), true);
			for (const code of ["ECONNREFUSED", "EHOSTUNREACH", "ETIMEDOUT", "ENETUNREACH", "ENOTFOUND"]) {
				assert.equal(isConnectionError(Object.assign(new Error(code), { code })), true, code);
			}
			assert.equal(isConnectionError(new Error("connect EHOSTUNREACH 192.168.1.50:80")), true);
		});

		it("takes an answer that cannot be parsed for an unexpected response, not a connection problem", () => {
			let syntaxError: unknown;
			try {
				JSON.parse("<html>not json</html>");
			} catch (error) {
				syntaxError = error;
			}
			assert.equal(isConnectionError(syntaxError), false);
			// API V1 status without an nrg array
			let typeError: unknown;
			try {
				const status = JSON.parse(`{"car":"1"}`) as { nrg: number[] };
				status.nrg.slice(4, 7);
			} catch (error) {
				typeError = error;
			}
			assert.equal(isConnectionError(typeError), false);
			assert.equal(isConnectionError(new Error("missing nrg array")), false);
		});

		it("does not take anything that is not an error object for a connection problem", () => {
			for (const value of [undefined, null, "ECONNREFUSED", 42, {}]) {
				assert.equal(isConnectionError(value), false, JSON.stringify(value));
			}
		});
	});

	describe("connectionTransition", () => {
		it("reports the first read in either direction", () => {
			assert.equal(connectionTransition(null, true), "came-online");
			assert.equal(connectionTransition(null, false), "went-offline");
		});

		it("reports a change only once", () => {
			assert.equal(connectionTransition(true, false), "went-offline");
			assert.equal(connectionTransition(false, false), null);
			assert.equal(connectionTransition(false, true), "came-online");
			assert.equal(connectionTransition(true, true), null);
		});

		it("follows an outage through repeated cycles with exactly one change each way", () => {
			const reads = [true, true, false, false, false, true, true];
			let online: boolean | null = null;
			const changes: string[] = [];
			for (const reachable of reads) {
				const transition = connectionTransition(online, reachable);
				if (transition) {
					changes.push(transition);
					online = transition === "came-online";
				}
			}
			assert.deepEqual(changes, ["came-online", "went-offline", "came-online"]);
		});
	});

	describe("LIVE_WALLBOX_STATES", () => {
		it("contains the live readings that must not stay stale while a charger is unreachable", () => {
			for (const state of [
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
			]) {
				assert.ok(LIVE_WALLBOX_STATES.includes(state), state);
			}
		});

		it("keeps settings, statistics, identity data, persistent charger settings and the connection itself", () => {
			for (const state of LIVE_WALLBOX_STATES) {
				assert.ok(!state.startsWith("Settings."), state);
				assert.ok(!state.startsWith("statistics."), state);
			}
			for (const state of [
				"info.connection",
				"info.chargeState",
				"info.firmwareVersion",
				"info.hardwareVersion",
				"info.hardwareMaxChargeCurrent",
				"info.hardwareMinChargeCurrent",
				"info.accessControlState",
				"Power.ChargeCurrent",
				"Power.EnabledPhases",
			]) {
				assert.ok(!LIVE_WALLBOX_STATES.includes(state), state);
			}
		});

		it("has no duplicates", () => {
			assert.equal(new Set(LIVE_WALLBOX_STATES).size, LIVE_WALLBOX_STATES.length);
		});
	});

	describe("wallboxLabel", () => {
		it("uses the configured name in quotes", () => {
			assert.equal(wallboxLabel(1, "WEST - Tesla"), `"WEST - Tesla"`);
			assert.equal(wallboxLabel(1, "  WEST - Tesla  "), `"WEST - Tesla"`);
		});

		it("appends the IP address when given", () => {
			assert.equal(wallboxLabel(1, "WEST - Tesla", "192.168.11.181"), `"WEST - Tesla" (192.168.11.181)`);
			assert.equal(wallboxLabel(0, "", "192.168.11.180"), `0 (192.168.11.180)`);
		});

		it("falls back to the wallbox number without a usable name", () => {
			for (const name of [undefined, null, "", "   ", 42]) {
				assert.equal(wallboxLabel(2, name), "2", JSON.stringify(name));
			}
		});

		it("omits an empty or missing IP address", () => {
			for (const ip of [undefined, null, "", "  "]) {
				assert.equal(wallboxLabel(0, "Garage", ip), `"Garage"`, JSON.stringify(ip));
			}
		});
	});

	describe("RFID cards (#889)", () => {
		it("API V2 firmware 60+: reads c<i>n / c<i>e (Wh -> kWh) / c<i>i and maps slot 0-9 to card 1-10", () => {
			const status: Record<string, unknown> = {};
			for (let i = 0; i < 10; i++) {
				status[`c${i}n`] = "n/a";
				status[`c${i}e`] = 0;
				status[`c${i}i`] = false;
			}
			status.c0n = "tesla";
			status.c0e = 9961890;
			status.c0i = true;
			status.c9n = "guest";
			status.c9e = 1234.4;
			status.c9i = true;
			assert.deepEqual(parseRfidCardsV2(status), [
				{ cardNumber: 1, name: "tesla", energyKWh: 9961.89 },
				{ cardNumber: 10, name: "guest", energyKWh: 1.234 },
			]);
		});

		it("API V2 firmware below 60: reads the cards array { name, energy (Wh), cardId }", () => {
			const cards = [
				{ name: "n/a", energy: 45801, cardId: true },
				{ name: "Car 2", energy: 0, cardId: true },
				...Array.from({ length: 8 }, () => ({ name: "n/a", energy: 0, cardId: false })),
			];
			assert.deepEqual(parseRfidCardsV2({ cards }), [
				{ cardNumber: 1, name: undefined, energyKWh: 45.801 },
				{ cardNumber: 2, name: "Car 2", energyKWh: 0 },
			]);
		});

		it("API V2: keeps a slot that still holds energy, skips empty slots and never reports a card ID", () => {
			const result = parseRfidCardsV2({ cards: [{ name: "old", energy: 500, cardId: false }, null, { energy: "x", cardId: false }] });
			assert.ok(result?.every(card => card.cardId === undefined));
			assert.deepEqual(result, [{ cardNumber: 1, name: "old", energyKWh: 0.5 }]);
		});

		it("API V2: returns null when the status holds neither card form (fallback to API V1)", () => {
			assert.equal(parseRfidCardsV2({ psm: 2, typ: "11kW", trx: null }), null);
			assert.equal(parseRfidCardsV2({ rca: "abc", eca: 1400 }), null);
			assert.deepEqual(parseRfidCardsV2({ cards: [] }), []);
		});

		it("API V1: reads rca/rna/eca (0.1 kWh) and skips slots without card ID", () => {
			assert.deepEqual(parseRfidCardsV1({ rca: "04ab", rna: "tesla", eca: 99536, rcr: "", ecr: 50, rcd: "0", rc4: "n/a", rn4: "n/a", ec4: "1400" }), [
				{ cardNumber: 1, name: "tesla", energyKWh: 9953.6, cardId: "04ab" },
				{ cardNumber: 4, name: undefined, energyKWh: 140, cardId: undefined },
			]);
		});

		it("falls back to the API V1 RFID keys every cycle unless API V2 delivered card data", () => {
			assert.equal(rfidCardsFromV1(false, false), true, "gen 1/2");
			assert.equal(rfidCardsFromV1(false, true), true, "gen 1/2 (flag irrelevant)");
			assert.equal(rfidCardsFromV1(true, false), true, "gen 3+ without V2 card keys");
			assert.equal(rfidCardsFromV1(true, true), false, "gen 3+ with V2 card keys");
		});

		it("requests the real API V2 card keys instead of the API V1 ones", () => {
			assert.ok(RFID_V2_FILTER_KEYS.includes("cards"));
			for (const key of ["c0n", "c0e", "c0i", "c9n", "c9e", "c9i"]) {
				assert.ok(RFID_V2_FILTER_KEYS.includes(key), key);
			}
			assert.equal(RFID_V2_FILTER_KEYS.length, 31);
			const source = readFileSync(join(__dirname, "main.ts"), "utf8");
			assert.ok(source.includes("apiV2StatusUrl(ipAddress, info.ApiV2Unfiltered)"), "V2 read uses apiV2StatusUrl");
			const filterKeys = new URL(apiV2StatusUrl("192.0.2.1", false)).searchParams.get("filter")?.split(",") ?? [];
			for (const key of RFID_V2_FILTER_KEYS) {
				assert.ok(filterKeys.includes(key), `V2 filter includes ${key}`);
			}
			for (const v1Key of ["rca", "rna", "eca", "ec1"]) {
				assert.ok(!filterKeys.includes(v1Key), `V2 filter still requests ${v1Key}`);
			}
		});
	});
	describe("chargers without API V1 (#939)", () => {
		// sanitized /api/status of a go-e Charger CORE (typ go-eCharger_Phoenix, styp core_cable, firmware 60.4) -
		// only the keys the adapter reads, no IDs, addresses, names or tokens
		const coreStatus = JSON.parse(readFileSync(join(__dirname, "..", "test", "fixtures", "api-v2-status-core-60.4.json"), "utf8")) as Record<
			string,
			unknown
		>;

		it("uses a sanitized fixture without identifying data", () => {
			assert.equal(coreStatus.typ, "go-eCharger_Phoenix");
			assert.equal(coreStatus.fwv, "60.4");
			assert.equal(coreStatus.hla, undefined, "no legacy API switch on this firmware");
			for (const key of [
				"sse",
				"imei",
				"imsi",
				"iccid",
				"macs",
				"maca",
				"macp",
				"obm",
				"wifis",
				"ccw",
				"mia",
				"cle",
				"fna",
				"ffna",
				"host",
				"CN",
				"tab",
				"wan",
			]) {
				assert.ok(!(key in coreStatus), `fixture must not contain ${key}`);
			}
			assert.ok(!/\d+\.\d+\.\d+\.\d+/.test(JSON.stringify(coreStatus)), "fixture must not contain IP addresses");
		});

		it("fills the missing ast and cbl from acs and cll without changing the input", () => {
			const normalized = normalizeStatusV2(coreStatus);
			assert.equal(normalized.ast, 1, "acs 1 = RFID/App needed");
			assert.equal(normalized.cbl, 32, "cll.cableCurrentLimit");
			assert.equal(coreStatus.ast, undefined);
			assert.equal(coreStatus.cbl, undefined);
			// reported values win over the fallbacks
			const reported = normalizeStatusV2({ ...coreStatus, ast: 0, cbl: 13 });
			assert.equal(reported.ast, 0);
			assert.equal(reported.cbl, 13);
			assert.equal(normalizeStatusV2({ acs: "x", cll: null }).ast, undefined);
		});

		it("converts the API V2 phase array into the API V1 bit field", () => {
			assert.equal(phaseFlagsFromV2(coreStatus.pha), 56, "L1-L3 before the contactor = bits 3-5");
			assert.equal(phaseFlagsFromV2([true, true, true, true, true, true]), 63);
			assert.equal(phaseFlagsFromV2([true, false, false, true, false, false]), 9);
			assert.equal(phaseFlagsFromV2(56), 56, "API V1 number passes through");
			assert.equal(phaseFlagsFromV2(null), 0);
			assert.equal(phaseFlagsFromV2("56"), 0);
		});

		it("converts the API V2 nrg units (A, W) into API V1 units (0.1 A, 0.1 kW, 0.01 kW)", () => {
			// three-phase charge at 15.9 A, 3.6 kW per phase, 10.98 kW in total
			const nrg = nrgV1FromV2([230, 231, 229, 0, 15.9, 16, 15.8, 3600, 3700, 3680, 0, 10980, 99, 98, 97, 0]);
			assert.deepEqual(nrg.slice(0, 4), [230, 231, 229, 0], "voltages unchanged");
			assert.deepEqual(nrg.slice(4, 7), [159, 160, 158], "currents in 0.1 A");
			assert.deepEqual(nrg.slice(7, 11), [36, 37, 37, 0], "phase powers in 0.1 kW");
			assert.equal(nrg[11], 1098, "total power in 0.01 kW");
			assert.deepEqual(nrg.slice(12), [99, 98, 97, 0], "power factors unchanged");
			assert.equal(chargePowerFromStatusV1(nrg), 10980, "the API V1 power reading yields the API V2 watts");
			assert.ok(Number.isNaN(nrgV1FromV2([null, "x"])[0]));
			assert.equal(nrgV1FromV2(["230"])[0], 230);
		});

		it("rounds the API V2 float readings to the API V1 resolution (go-e CORE 60.4 while charging)", () => {
			const nrg = nrgV1FromV2([230.45, 229.87, 231.06, 1.62, 9.52499962, 9.4, 9.38, 2161.4, 2149.9, 2175.08, 0, 6486.381836, 0.99, 0.98, 0.97, 0]);
			assert.deepEqual(nrg.slice(0, 4), [230.45, 229.87, 231.06, 1.62], "voltages not rounded to whole volts");
			assert.deepEqual(nrg.slice(4, 7), [95, 94, 94], "currents in whole 0.1 A");
			assert.deepEqual(nrg.slice(7, 11), [22, 21, 22, 0], "phase powers in whole 0.1 kW");
			assert.equal(nrg[11], 649, "total power in whole 0.01 kW");
			assert.deepEqual(nrg.slice(12), [0.99, 0.98, 0.97, 0], "power factors passed through");
			for (const value of nrg.slice(4, 12)) {
				assert.ok(Number.isInteger(value), String(value));
			}
			assert.equal(chargePowerFromStatusV1(nrg), 6490, "Power.Charge in W like an API V1 charger, not 6486.381836");
			assert.equal(Math.max(...nrg.slice(4, 7)) / 10, 9.5, "MeasuredMaxPhaseCurrent 9.5 A, not 9.52499962");
			assert.deepEqual(phaseVoltagesFromNrg(nrg, 56), [230.45, 229.87, 231.06], "voltages with 0.01 V like the Gemini");
		});

		it("builds an API V1 shaped status from the CORE status", () => {
			const status = statusV1FromV2(normalizeStatusV2(coreStatus));
			assert.equal(status.car, "1", "car state as API V1 string");
			assert.equal(status.alw, "0", "alw false");
			assert.equal(status.amp, 10);
			assert.equal(status.amx, 10, "no volatile current in API V2 - amp instead");
			assert.equal(status.pha, 56);
			assert.equal(status.eto / 10, 40.47, "40470 Wh = 40.47 kWh after the API V1 scaling");
			assert.equal(status.fwv, "60.4");
			assert.equal(status.ast, 1);
			assert.equal(status.ama, 16);
			assert.equal(status.cbl, 32);
			assert.equal(status.rbc, 6);
			assert.equal(status.rbt, 29471961);
			assert.equal(status.uby, undefined, "the authorizing card comes from trx");
			assert.equal(chargePowerFromStatusV1(status.nrg), 0, "idle charger");
			assert.deepEqual(phaseVoltagesFromNrg(status.nrg, status.pha), [223.56, 235.69, 225.86]);
		});

		it("maps the remaining API V2 value forms", () => {
			const base = { nrg: [] };
			assert.equal(statusV1FromV2({ ...base, alw: true }).alw, "1");
			assert.equal(statusV1FromV2({ ...base, alw: 1 }).alw, "1");
			assert.equal(statusV1FromV2({ ...base, alw: 0 }).alw, "0");
			assert.equal(statusV1FromV2({ ...base }).alw, "", "unknown release is not reported as withdrawn");
			assert.equal(statusV1FromV2({ ...base, car: null }).car, "0", "internal error");
			assert.equal(statusV1FromV2({ ...base, car: 2 }).car, "2");
			assert.ok(Number.isNaN(statusV1FromV2({ ...base }).eto));
			assert.equal(statusV1FromV2({ ...base, fwv: 60 }).fwv, "60");
			assert.throws(() => statusV1FromV2({ car: 1 }), /nrg/);
		});

		it("gives the release as force state on/off and the current as amp, never force state neutral", () => {
			assert.equal(FORCE_STATE_OFF, 1);
			assert.equal(FORCE_STATE_ON, 2);
			assert.deepEqual(apiV2WriteFor({ parameter: "alw", value: 1 }), { key: "frc", value: FORCE_STATE_ON });
			assert.deepEqual(apiV2WriteFor({ parameter: "alw", value: 0 }), { key: "frc", value: FORCE_STATE_OFF });
			assert.deepEqual(apiV2WriteFor({ parameter: "amx", value: 12 }), { key: "amp", value: 12 });
			assert.deepEqual(apiV2WriteFor({ parameter: "amp", value: 6 }), { key: "amp", value: 6 });
			const writes = (buildChargerCommands(true, 10, "60.4") ?? []).map(apiV2WriteFor);
			assert.deepEqual(
				writes,
				[
					{ key: "amp", value: 10 },
					{ key: "frc", value: FORCE_STATE_ON },
				],
				"current before the release, as with API V1",
			);
			assert.deepEqual((buildChargerCommands(false, 10, "60.4") ?? []).map(apiV2WriteFor), [{ key: "frc", value: FORCE_STATE_OFF }]);
			assert.ok(!writes.some(write => write.key === "frc" && write.value === FORCE_STATE_NEUTRAL));
		});

		it("does not re-send an unchanged release or current read back from the CORE status", () => {
			const status = statusV1FromV2(normalizeStatusV2(coreStatus));
			// the CORE reports frc 0 (neutral): no readback, so the withdrawal is always sent
			const reported = { alw: releaseReadback(Number(status.alw), coreStatus.frc), amp: status.amp, amx: status.amx };
			assert.deepEqual(dropUnchangedChargerCommands([{ parameter: "alw", value: 0 }], reported), [{ parameter: "alw", value: 0 }]);
			assert.equal(enforceOffState(coreStatus.frc, false), true, "frc 0 without own release is held off");
			// after the adapter gave force state off, the charger reports frc 1 and alw false
			const off = { alw: releaseReadback(0, FORCE_STATE_OFF), amp: 10, amx: 10 };
			assert.deepEqual(dropUnchangedChargerCommands([{ parameter: "alw", value: 0 }], off), []);
			assert.deepEqual(dropUnchangedChargerCommands([{ parameter: "amx", value: 10 }], off), [], "current already set");
			assert.deepEqual(dropUnchangedChargerCommands([{ parameter: "amx", value: 11 }], off), [{ parameter: "amx", value: 11 }]);
		});

		it("recognizes accepted and rejected /api/set answers", () => {
			assert.equal(apiV2WriteRejection(`{"frc":true}`, "frc"), null);
			assert.equal(apiV2WriteRejection({ amp: true }, "amp"), null);
			assert.equal(apiV2WriteRejection(`{"amp":"value out of range"}`, "amp"), `answer "value out of range"`);
			assert.equal(apiV2WriteRejection(`{}`, "frc"), "answer null");
			assert.match(apiV2WriteRejection("<html>", "frc") ?? "", /invalid answer/);
			assert.match(apiV2WriteRejection("null", "frc") ?? "", /invalid answer/);
		});

		it("reads the HTTP status of a failed request and explains it without pointing at the IP address", () => {
			const axiosError = (status?: number): unknown =>
				Object.assign(new Error("Request failed"), { isAxiosError: true, response: status ? { status } : undefined });
			assert.equal(httpStatusOf(axiosError(404)), 404);
			assert.equal(httpStatusOf(axiosError()), null, "timeout - no answer");
			assert.equal(httpStatusOf(new Error("ECONNREFUSED")), null);
			assert.equal(httpStatusOf(null), null);
			assert.equal(describeApiHttpError(null, "v2"), null);
			for (const status of [401, 403]) {
				const hint = describeApiHttpError(status, "v2") ?? "";
				assert.match(hint, /[Aa]uthentication/);
				assert.match(hint, /probably password protection \(hsa, not documented by go-e\)/);
				assert.match(hint, /HTTP API v2/);
				assert.ok(!/IP address/.test(hint));
			}
			assert.match(describeApiHttpError(404, "v1") ?? "", /enable "HTTP API v1".*API v2 automatically/);
			assert.match(describeApiHttpError(404, "v2") ?? "", /enable "HTTP API v2"/);
			assert.match(describeApiHttpError(500, "v1") ?? "", /HTTP 500/);
		});

		it("requests every key the API V2 only read needs", () => {
			for (const key of ["alw", "frc", "car", "amp", "eto", "nrg", "pha", "fwv", "typ", "psm", "trx", "ama", "cll", "acs", "mca", "rbc", "rbt", "fhz"]) {
				assert.ok(API_V2_ONLY_STATUS_KEYS.includes(key), key);
			}
			// without mptwt the phase switching always waits the 10-minute default between two switches
			assert.ok(API_V2_ONLY_STATUS_KEYS.includes("mptwt"), "mptwt");
			for (const key of API_V2_ONLY_STATUS_KEYS) {
				assert.ok(!["rca", "rna", "eca", "uby", "amx"].includes(key), `${key} is an API V1 key`);
			}
			assert.deepEqual([...API_V2_PROBE_KEYS], ["fwv", "typ"]);
			const source = readFileSync(join(__dirname, "main.ts"), "utf8");
			assert.ok(source.includes("apiV2OnlyStatusUrl(ipAddress, info.ApiV2Unfiltered)"), "API V2 only read uses the API V2 only filter");
		});

		it("asks a charger without API V1 only for keys the go-e CORE 60.4 knows - no ast, cbl or cards (#939)", () => {
			for (const key of ["ast", "cbl", "cards"]) {
				assert.ok(!API_V2_ONLY_FILTER_KEYS.includes(key), key);
			}
			assert.equal(RFID_V2_CARD_SLOT_KEYS.length, 30);
			for (const key of API_V2_ONLY_FILTER_KEYS) {
				assert.ok(key in coreStatus, `${key} is in the status of the go-e CORE 60.4`);
			}
			assert.equal(new Set(API_V2_ONLY_FILTER_KEYS).size, API_V2_ONLY_FILTER_KEYS.length, "no key twice");
			const url = apiV2OnlyStatusUrl("<IP>", false);
			assert.ok(url.startsWith("http://<IP>/api/status?filter=alw,frc,modelStatus,"));
			assert.ok(url.endsWith(",c9n,c9e,c9i"));
			assert.equal(apiV2OnlyStatusUrl("<IP>", true), "http://<IP>/api/status");
			// the read of gen 3+ chargers with API V1 (Gemini) keeps its filter including ast, cbl and cards via apiV2StatusUrl
			const source = readFileSync(join(__dirname, "main.ts"), "utf8");
			assert.ok(source.includes("apiV2StatusUrl(ipAddress, info.ApiV2Unfiltered)"));
		});

		it("retries a refused filtered read once without filter - only for HTTP 400", () => {
			const httpError = (status?: number): unknown =>
				Object.assign(new Error("Request failed"), { isAxiosError: true, response: status ? { status, data: "" } : undefined });
			assert.equal(retryApiV2Unfiltered(httpError(400), false), true);
			assert.equal(retryApiV2Unfiltered(httpError(400), true), false, "already unfiltered - no second retry");
			for (const status of [401, 403, 404, 500]) {
				assert.equal(retryApiV2Unfiltered(httpError(status), false), false, String(status));
			}
			assert.equal(retryApiV2Unfiltered(httpError(), false), false, "timeout");
			assert.equal(retryApiV2Unfiltered(new SyntaxError("Unexpected token"), false), false, "unreadable answer");
		});

		it("counts /status as API V1 only for a JSON object with API V1 keys (go-e CORE answers with a WebSocket error text)", () => {
			const coreAnswer = "The WebSocket handshake Upgrade field is missing";
			assert.equal(isStatusV1Answer(coreAnswer), false, "HTTP 200 with the plain text of the go-e CORE");
			assert.equal(isStatusV1Answer(""), false);
			assert.equal(isStatusV1Answer("{}"), false, "JSON object without API V1 keys");
			assert.equal(isStatusV1Answer('{"error":"not found"}'), false);
			assert.equal(isStatusV1Answer('{"fwv":"60.4","typ":"go-eCharger_Phoenix"}'), false, "API V2 style object");
			assert.equal(isStatusV1Answer("[1,2]"), false);
			assert.equal(isStatusV1Answer("null"), false);
			assert.equal(isStatusV1Answer("42"), false);
			assert.equal(isStatusV1Answer(undefined), false);
			assert.equal(isStatusV1Answer('{"car":"1","amp":"16","fwv":"060.6","alw":"0"}'), true, "API V1 status");
			assert.equal(isStatusV1Answer({ car: "2", amp: "10", fwv: "054.7" }), true, "already parsed");
			const source = readFileSync(join(__dirname, "main.ts"), "utf8");
			const detect = source.slice(source.indexOf("private async detectApiMode"), source.indexOf("async Read_ChargerAPIV2Only"));
			assert.ok(detect.includes("isStatusV1Answer(response.data)"), "detection checks the /status answer");
			// a non-2xx answer (e.g. 400/426 with the same text) makes axios throw - also no API V1
			assert.ok(/for \(let attempt[\s\S]*catch \(error\) \{\s*v1Error = error;/.test(detect));
		});

		it("maps only acs 0/1 into the access state - acs 2 (EVCMS) is not 'electricity price / automatic'", () => {
			assert.equal(normalizeStatusV2({ acs: 0 }).ast, 0);
			assert.equal(normalizeStatusV2({ acs: 1 }).ast, 1);
			assert.equal(normalizeStatusV2({ acs: 2 }).ast, undefined);
			assert.equal(normalizeStatusV2({ acs: 2, ast: 2 }).ast, 2, "a reported ast is kept");
		});

		it("passes the API V2 car states 0/null and 6 on, so they are not shown as error", () => {
			const base = { ...coreStatus };
			assert.equal(statusV1FromV2({ ...base, car: null }).car, "0");
			assert.equal(statusV1FromV2({ ...base, car: 6 }).car, "6");
			const source = readFileSync(join(__dirname, "main.ts"), "utf8");
			assert.ok(/case "0":[\s\S]{0,250}`Unknown`/.test(source), "car 0 is shown as Unknown");
			assert.ok(/case "6":[\s\S]{0,250}`Initializing`/.test(source), "car 6 is shown as Initializing");
		});

		it("detects a charger that waits for RFID/app authorization from modelStatus", () => {
			assert.equal(MODEL_STATUS_ACCESS_CONTROL_WAIT, 2);
			assert.equal(waitsForAuthorization(2), true);
			for (const modelStatus of [0, 3, 4, 12, Number.NaN]) {
				assert.equal(waitsForAuthorization(modelStatus), false, String(modelStatus));
			}
		});

		it("starts a transaction without RFID (trx=0) only when enabled, API V2 only, no transaction and a vehicle plugged in", () => {
			const release = { parameter: "alw", value: 1 } as const;
			const ready = { enabled: true, apiMode: "v2", transaction: null, carState: 3 } as const;
			assert.deepEqual(apiV2AuthorizeWrite(release, ready), { key: "trx", value: 0 });
			for (const carState of [2, 3, 4]) {
				assert.deepEqual(apiV2AuthorizeWrite(release, { ...ready, carState }), { key: "trx", value: 0 }, `car ${carState}`);
			}
			assert.equal(apiV2AuthorizeWrite(release, { ...ready, enabled: false }), null, "option off (default)");
			assert.equal(apiV2AuthorizeWrite(release, { ...ready, apiMode: "v1" }), null, "chargers with API V1");
			assert.equal(apiV2AuthorizeWrite(release, { ...ready, transaction: 0 }), null, "transaction without card runs");
			assert.equal(apiV2AuthorizeWrite(release, { ...ready, transaction: 2 }), null, "transaction with card runs");
			assert.equal(apiV2AuthorizeWrite(release, { ...ready, transaction: undefined }), null, "trx not reported");
			for (const carState of [0, 1, 5, 6]) {
				assert.equal(apiV2AuthorizeWrite(release, { ...ready, carState }), null, `car ${carState}`);
			}
			assert.equal(apiV2AuthorizeWrite({ parameter: "alw", value: 0 }, ready), null, "never for a withdrawal");
			assert.equal(apiV2AuthorizeWrite({ parameter: "amp", value: 10 }, ready), null, "never for the current");
		});

		it("reads the rejection text of an /api/set answer with an HTTP error status", () => {
			const httpError = (status: number, data: unknown): unknown =>
				Object.assign(new Error("Request failed"), { isAxiosError: true, response: { status, data } });
			assert.equal(apiV2ErrorRejection(httpError(400, '{"frc":"value out of range"}'), "frc"), 'HTTP 400, answer "value out of range"');
			assert.equal(apiV2ErrorRejection(httpError(400, { amp: "invalid" }), "amp"), 'HTTP 400, answer "invalid"');
			assert.equal(apiV2ErrorRejection(httpError(403, "<html>Forbidden</html>"), "frc"), null, "no JSON answer - HTTP hint instead");
			assert.equal(apiV2ErrorRejection(httpError(400, '{"psm":true}'), "frc"), null, "no answer for the key");
			assert.equal(apiV2ErrorRejection(httpError(400, '{"frc":true}'), "frc"), null);
			assert.equal(apiV2ErrorRejection(new Error("timeout"), "frc"), null);
		});

		it("offers the trx option per charger in the admin, next to the release behaviour, in every admin language", () => {
			const jsonConfig = JSON.parse(readFileSync(join(__dirname, "..", "admin", "jsonConfig.json"), "utf8"));
			const items = jsonConfig.items._StandardTab.items.wallBoxList.items as { attr: string; default?: unknown; newLine?: boolean }[];
			const index = items.findIndex(item => item.attr === "startTransactionWithoutRfid");
			assert.ok(index > 0, "option in the charger list");
			assert.equal(items[index].default, false);
			assert.equal(items[index - 1].attr, "stopWhenCarIdle", "same row as the release withdrawal");
			assert.ok(!items[index].newLine);
			for (const file of readdirSync(join(__dirname, "..", "admin", "i18n"))) {
				const texts = JSON.parse(readFileSync(join(__dirname, "..", "admin", "i18n", file), "utf8"));
				for (const key of ["LBL_startTransactionWithoutRfid", "LBL_startTransactionWithoutRfidHelp", "LBL_startTransactionWithoutRfidTooltip"]) {
					assert.ok(typeof texts[key] === "string" && texts[key].length > 0, `${file}: ${key}`);
				}
			}
		});
	});

	describe("debug log of every HTTP request (#939)", () => {
		const url = "http://192.0.2.10/api/status?filter=alw,c0n";

		it("formats the request, success and failure lines without successful bodies", () => {
			assert.equal(httpRequestLine("get", "http://192.0.2.10/status"), "HTTP GET http://192.0.2.10/status");
			assert.equal(httpBodyLength('{"c0n":"Private Name"}'), 22);
			assert.equal(httpBodyLength(undefined), 0);
			const success = httpResponseLine(url, 200, 41.6, '{"alw":false,"c0n":"Private Name"}');
			assert.equal(success, `HTTP 200 in 42 ms, 34 chars: ${url}`);
			assert.ok(!success.includes("Private Name"), "no body of a successful answer");
			const answer = "The WebSocket handshake Upgrade field is missing";
			const failure = httpFailureLine("http://192.0.2.10/status", { response: { status: 400, data: answer } }, 12);
			assert.equal(failure, `HTTP 400 in 12 ms: http://192.0.2.10/status - answer (48 chars): ${JSON.stringify(answer)}`);
			const long = httpFailureLine(url, { response: { status: 500, data: "x".repeat(1000) } }, Number.NaN);
			assert.ok(long.includes(`(1000 chars): "${"x".repeat(HTTP_DEBUG_BODY_LIMIT)}..."`));
			assert.ok(long.includes("in ? ms"));
			assert.equal(
				httpFailureLine(url, Object.assign(new Error("timeout of 5000ms exceeded"), { code: "ECONNABORTED" }), 5003),
				`HTTP request failed after 5003 ms: ${url} - ECONNABORTED: timeout of 5000ms exceeded`,
			);
		});

		it("logs URL, status, duration and length of every request of the axios instance", async () => {
			let clock = 1000;
			const lines: string[] = [];
			const adapter: AxiosAdapter = config => {
				clock += 25;
				if (String(config.url).endsWith("/status")) {
					const response = {
						status: 400,
						statusText: "Bad Request",
						headers: {},
						config,
						data: "The WebSocket handshake Upgrade field is missing",
					} as AxiosResponse;
					return Promise.reject(new AxiosError("Request failed with status code 400", "ERR_BAD_REQUEST", config, null, response));
				}
				return Promise.resolve({ status: 200, statusText: "OK", headers: {}, config, data: '{"frc":true,"c0n":"Private Name"}' } as AxiosResponse);
			};
			const instance = axios.create({ adapter, timeout: 5000 });
			attachHttpDebugLog(
				instance,
				message => lines.push(message),
				() => clock,
			);
			await instance.get("http://192.0.2.10/api/set?frc=2", { transformResponse: r => r });
			await assert.rejects(instance.get("http://192.0.2.10/status", { transformResponse: r => r }));
			assert.deepEqual(lines, [
				"HTTP GET http://192.0.2.10/api/set?frc=2",
				"HTTP 200 in 25 ms, 33 chars: http://192.0.2.10/api/set?frc=2",
				"HTTP GET http://192.0.2.10/status",
				'HTTP 400 in 25 ms: http://192.0.2.10/status - answer (48 chars): "The WebSocket handshake Upgrade field is missing"',
			]);
			const source = readFileSync(join(__dirname, "main.ts"), "utf8");
			assert.ok(
				source.includes("attachHttpDebugLog(this.axiosInstance, message => this.log.debug(message))"),
				"attached to the adapter's per-instance axios client",
			);
			assert.ok(!/^const axiosInstance =/m.test(source), "no module-level singleton axiosInstance");
			assert.ok(source.includes("this.detachHttpDebugLog?.()"), "detaches interceptors on re-attach and unload");
			assert.ok(!/log\.debug\([^)]*\$\{response\.data\}/.test(source), "no successful body in the debug log");
		});

		it("detaches interceptors cleanly and isolates separate axios instances (no compact-mode leak)", async () => {
			let clock = 1000;
			const adapter: AxiosAdapter = config => {
				clock += 10;
				return Promise.resolve({ status: 200, statusText: "OK", headers: {}, config, data: "{}" } as AxiosResponse);
			};

			// Separate instances (simulating two compact-mode adapter instances) do not share interceptors
			const linesA: string[] = [];
			const linesB: string[] = [];
			const instanceA = axios.create({ adapter, timeout: 5000 });
			const instanceB = axios.create({ adapter, timeout: 5000 });
			const detachA = attachHttpDebugLog(
				instanceA,
				msg => linesA.push(msg),
				() => clock,
			);
			const detachB = attachHttpDebugLog(
				instanceB,
				msg => linesB.push(msg),
				() => clock,
			);

			await instanceA.get("http://192.0.2.10/status");
			assert.equal(linesA.length, 2, "instance A logs request + response once");
			assert.equal(linesB.length, 0, "instance B receives nothing from instance A");

			await instanceB.get("http://192.0.2.11/status");
			assert.equal(linesB.length, 2, "instance B logs request + response once");
			assert.equal(linesA.length, 2, "instance A receives nothing from instance B");

			// Detaching ejects both request and response interceptors so restarts never accumulate handlers
			detachA();
			linesA.length = 0;
			await instanceA.get("http://192.0.2.10/status");
			assert.equal(linesA.length, 0, "detached instance logs nothing");

			// Re-attaching after detach logs exactly once per request (no duplicates)
			const detachA2 = attachHttpDebugLog(
				instanceA,
				msg => linesA.push(msg),
				() => clock,
			);
			await instanceA.get("http://192.0.2.10/status");
			assert.equal(linesA.length, 2, "re-attached instance logs exactly once per request");

			detachA2();
			detachB();
		});
	});

	describe("charger's own automatic phase switching (psm 0)", () => {
		it("counts the phases in use from pha bits 0-2 (after the contactor)", () => {
			assert.equal(activePhasesFromFlags(0b111000), 0, "idle: supply on three phases, contactor open");
			assert.equal(activePhasesFromFlags(0b111111), 3);
			assert.equal(activePhasesFromFlags(0b111001), 1);
			assert.equal(activePhasesFromFlags(0b001001), 1);
			assert.equal(activePhasesFromFlags(0b111011), 2);
			assert.equal(activePhasesFromFlags("63"), 3, "API V1 values may arrive as strings");
			for (const pha of [undefined, null, Number.NaN, -1, 1.5, "x"]) {
				assert.equal(activePhasesFromFlags(pha), 0, String(pha));
			}
		});

		it("shows the fixed phase mode, or with psm 0 the phases in use", () => {
			assert.equal(enabledPhasesState(1, 3), 1, "fixed one phase");
			assert.equal(enabledPhasesState(2, 0), 3, "fixed three phases, also while idle");
			assert.equal(enabledPhasesState(PHASE_SWITCH_MODE_CHARGER_AUTO, 3), 3, "charger auto, charging on three phases");
			assert.equal(enabledPhasesState(0, 1), 1, "charger auto, charging on one phase");
			assert.equal(enabledPhasesState(0, 0), 0, "charger auto, idle");
			assert.equal(enabledPhasesState(undefined, 0), 0, "psm unknown");
		});

		it("logs the override of psm 0 once per automatic period", () => {
			// simulates the latch of ParseStatusAPIV2 (reset on psm != 0) and logPhaseAutoOverride (set when logged)
			let logged = false;
			const notices: number[] = [];
			const read = (psm: number): void => {
				if (psm !== PHASE_SWITCH_MODE_CHARGER_AUTO) {
					logged = false;
				}
			};
			const write = (psm: number, cycle: number): void => {
				if (phaseAutoOverrideNotice(psm, logged)) {
					logged = true;
					notices.push(cycle);
				}
			};
			read(0);
			write(0, 1); // first override: hint
			write(0, 2); // write rejected or repeated before the next read: no second hint
			read(1); // the charger now reports the adapter's mode
			read(1);
			read(0); // the user re-enabled auto in the go-e app
			write(0, 3); // hint again
			assert.deepEqual(notices, [1, 3]);
			assert.equal(phaseAutoOverrideNotice(1, false), false, "no hint for a fixed mode");
			assert.equal(phaseAutoOverrideNotice(Number.NaN, false), false, "no hint while psm is unknown");
			const source = readFileSync(join(__dirname, "main.ts"), "utf8");
			assert.ok(source.includes("this.logPhaseAutoOverride(iWB, psm);"), "Switch_3Phases logs the override");
			assert.ok(/if \(status\.psm !== PHASE_SWITCH_MODE_CHARGER_AUTO\) \{[\s\S]{0,150}PhaseAutoNoticeLogged = false;/.test(source), "latch reset");
			assert.ok(source.includes("enabledPhasesState(status.psm, this.wallboxInfoList[iWB].ActivePhases)"), "state from enabledPhasesState");
		});
	});
});

describe("grid meter input (#919)", () => {
	const plain = { negate: false, ackOnly: false };

	describe("resolveGridInputMode", () => {
		it("keeps PV generation and house consumption for existing configurations", () => {
			assert.deepEqual(resolveGridInputMode(undefined, undefined), { mode: "pvAndConsumption", fallback: null });
			assert.deepEqual(resolveGridInputMode("pvAndConsumption", "smartmeter.0.power"), { mode: "pvAndConsumption", fallback: null });
		});

		it("uses the grid meter only when selected and configured", () => {
			assert.deepEqual(resolveGridInputMode("gridMeter", "smartmeter.0.power"), { mode: "gridMeter", fallback: null });
		});

		it("falls back to PV generation and house consumption without a grid power object", () => {
			for (const id of [undefined, null, "", "   "]) {
				assert.deepEqual(resolveGridInputMode("gridMeter", id), { mode: "pvAndConsumption", fallback: "missing-grid-state" }, JSON.stringify(id));
			}
		});

		it("rejects an unknown mode", () => {
			assert.deepEqual(resolveGridInputMode("grid", "smartmeter.0.power"), { mode: "pvAndConsumption", fallback: "invalid-mode" });
		});
	});

	describe("acceptGridMeterState", () => {
		it("keeps import positive and export negative", () => {
			assert.deepEqual(acceptGridMeterState({ val: 1200, ack: true, ts: 1000 }, plain), { sample: { power: 1200, ts: 1000 }, reason: "accepted" });
			assert.deepEqual(acceptGridMeterState({ val: -3000, ack: true, ts: 1000 }, plain), { sample: { power: -3000, ts: 1000 }, reason: "accepted" });
		});

		it("inverts the sign with Negate", () => {
			const negate = { negate: true, ackOnly: false };
			assert.equal(acceptGridMeterState({ val: 3000, ack: true, ts: 1 }, negate).sample?.power, -3000);
			assert.equal(acceptGridMeterState({ val: -500, ack: true, ts: 1 }, negate).sample?.power, 500);
			assert.ok(Object.is(acceptGridMeterState({ val: 0, ack: true, ts: 1 }, negate).sample?.power, 0));
		});

		it("skips unacknowledged updates with Ack-only", () => {
			const ackOnly = { negate: false, ackOnly: true };
			assert.deepEqual(acceptGridMeterState({ val: -3000, ack: false, ts: 1 }, ackOnly), { sample: null, reason: "not-acknowledged" });
			assert.equal(acceptGridMeterState({ val: -3000, ack: true, ts: 1 }, ackOnly).reason, "accepted");
			// without Ack-only the source's ack flag does not matter
			assert.equal(acceptGridMeterState({ val: -3000, ack: false, ts: 1 }, plain).reason, "accepted");
		});

		it("rejects missing and non-numeric values", () => {
			assert.equal(acceptGridMeterState(null, plain).reason, "missing");
			assert.equal(acceptGridMeterState(undefined, plain).reason, "missing");
			for (const val of [null, "-3000", true, Number.NaN, Number.POSITIVE_INFINITY, {}]) {
				assert.deepEqual(acceptGridMeterState({ val, ack: true, ts: 1 }, plain), { sample: null, reason: "invalid" }, JSON.stringify(val));
			}
		});
	});

	describe("evaluateGridMeterReading", () => {
		const now = 1_000_000;

		it("has no reading before the first accepted value", () => {
			assert.deepEqual(evaluateGridMeterReading(null, now, 0), { gridPower: null, reason: "missing" });
		});

		it("ignores the age when the check is disabled", () => {
			assert.deepEqual(evaluateGridMeterReading({ power: -2000, ts: 0 }, now, 0), { gridPower: -2000, reason: "available" });
		});

		it("rejects a reading older than the maximum age", () => {
			assert.deepEqual(evaluateGridMeterReading({ power: -2000, ts: now - 30_000 }, now, 30), { gridPower: -2000, reason: "available" });
			assert.deepEqual(evaluateGridMeterReading({ power: -2000, ts: now - 30_001 }, now, 30), { gridPower: null, reason: "stale" });
			// a timestamp in the future is not trusted either
			assert.equal(evaluateGridMeterReading({ power: -2000, ts: now + 1 }, now, 30).reason, "stale");
		});
	});

	describe("surplus from the grid meter", () => {
		const shared = {
			chargerPower: 0,
			batterySoc: null,
			minBatterySoc: 70,
			batteryMode: "disabled" as const,
			reservePower: 100,
			maximumBatteryBonus: 2000,
		};

		it("turns export into surplus", () => {
			// 3000 W export, wallbox idle: 3000 - 100 reserve
			assert.equal(calculateAvailableSurplusPower({ ...shared, ...surplusInputsFromGridMeter(-3000) }), 2900);
			// 500 W import: no surplus
			assert.equal(calculateAvailableSurplusPower({ ...shared, ...surplusInputsFromGridMeter(500) }), -600);
		});

		it("adds the wallbox power back, because the grid meter contains it", () => {
			// wallbox draws 4140 W (6 A three-phase), the house still exports 700 W: 4840 W minus the reserve are available
			// independent of subtractSelfConsumption, so the controller does not oscillate
			const inputs = surplusInputsFromGridMeter(-700);
			assert.equal(inputs.subtractChargerPower, true);
			assert.equal(calculateAvailableSurplusPower({ ...shared, ...inputs, chargerPower: 4140 }), 4740);
		});

		it("matches the PV-and-consumption calculation for the same situation", () => {
			// PV 6000 W, house 1500 W (without wallbox), wallbox 2300 W: grid = 1500 + 2300 - 6000 = -2200 W
			const pvMode = calculateAvailableSurplusPower({
				...shared,
				solarPower: 6000,
				houseConsumption: 1500 + 2300,
				chargerPower: 2300,
				subtractChargerPower: true,
			});
			const gridMode = calculateAvailableSurplusPower({ ...shared, ...surplusInputsFromGridMeter(-2200), chargerPower: 2300 });
			assert.equal(gridMode, pvMode);
		});

		it("adds the battery bonus as in the PV-and-consumption mode", () => {
			const priority = { ...shared, batteryMode: "priority" as const, batterySoc: 85, minBatterySoc: 70 };
			// bonus = 2000 / 30 * 15 = 1000 W
			assert.equal(calculateAvailableSurplusPower({ ...priority, ...surplusInputsFromGridMeter(-1000) }), 1900);
		});

		it("treats a missing reading as invalid input, so the ChargeManager does not charge", () => {
			assert.equal(calculateAvailableSurplusPower({ ...shared, ...surplusInputsFromGridMeter(null) }), null);
			const decision = decideChargeManager({
				...shared,
				...surplusInputsFromGridMeter(null),
				maximumChargeCurrent: 16,
				minimumChargeCurrent: MIN_CHARGE_CURRENT,
				phases: 3,
				state: { currentAmp: 10, shutdownDelay: 0 },
			});
			assert.equal(decision.action, "disable");
			assert.equal(decision.reason, "invalid-input");
		});
	});
});

describe("negatePowerValue (Negate for solar power and home power consumption)", () => {
	it("leaves the value unchanged without Negate", () => {
		assert.equal(negatePowerValue(-2500, false), -2500);
		assert.equal(negatePowerValue(1800, false), 1800);
	});

	it("inverts the sign with Negate", () => {
		assert.equal(negatePowerValue(-2500, true), 2500);
		assert.equal(negatePowerValue(1800, true), -1800);
		assert.ok(Object.is(negatePowerValue(0, true), 0));
	});

	it("passes invalid values through, so the surplus calculation still rejects them", () => {
		for (const value of [null, undefined, "-2500", Number.NaN, Number.NEGATIVE_INFINITY]) {
			assert.ok(Object.is(negatePowerValue(value, true), value), JSON.stringify(value));
		}
	});

	it("turns a negative PV value into the same surplus as a positive one", () => {
		const shared = {
			chargerPower: 0,
			subtractChargerPower: false,
			batterySoc: null,
			minBatterySoc: 70,
			batteryMode: "disabled" as const,
			reservePower: 100,
			maximumBatteryBonus: 2000,
		};
		const negated = calculateAvailableSurplusPower({
			...shared,
			solarPower: negatePowerValue(-6000, true),
			houseConsumption: negatePowerValue(-1500, true),
		});
		assert.equal(negated, calculateAvailableSurplusPower({ ...shared, solarPower: 6000, houseConsumption: 1500 }));
		assert.equal(negated, 4400);
	});
});

describe("Settings.ChargeCurrent across an adapter restart", () => {
	// 2026-12-07: ChargeNOW charged at 16 A; the adapter restart wrote the start value (the 6 A
	// minimum) into Settings.ChargeCurrent and the vehicle went on at 4 kW until it was set again
	function fakeAdapter(stored: ioBroker.State | null | undefined): { adapter: utils.AdapterInstance; writes: unknown[] } {
		const writes: unknown[] = [];
		const adapter = {
			setObjectNotExistsAsync: () => Promise.resolve(),
			extendObject: () => Promise.resolve(),
			getStateAsync: () => Promise.resolve(stored),
			setState: (_id: string, state: unknown) => {
				writes.push(state);
				return Promise.resolve();
			},
		} as unknown as utils.AdapterInstance;
		return { adapter, writes };
	}
	const state = (val: ioBroker.StateValue): ioBroker.State => ({ val, ack: true, ts: 0, lc: 0, from: "test" });
	const create = (adapter: utils.AdapterInstance): Promise<void> =>
		new ProjectUtils(adapter).checkAndSetValueNumber(
			"Wallbox_0.Settings.ChargeCurrent",
			6,
			"charge current output",
			"A",
			"level.current",
			true,
			true,
			true,
			6,
			16,
			1,
		);

	it("keeps a stored charge current, including values outside the current range", async () => {
		// the range is applied where ChargeNOW uses the value, so a stored 0 or 32 is clamped there
		for (const val of [16, 6, 0, 32]) {
			const { adapter, writes } = fakeAdapter(state(val));
			await create(adapter);
			assert.deepEqual(writes, [], `stored ${val}`);
		}
	});

	it("seeds the start value when the stored state has no value (null)", async () => {
		const { adapter, writes } = fakeAdapter(state(null));
		await create(adapter);
		assert.deepEqual(writes, [{ val: 6, ack: true }]);
	});

	it("acknowledges an unconfirmed stored charge current without changing it", async () => {
		const { adapter, writes } = fakeAdapter({ ...state(16), ack: false });
		await create(adapter);
		assert.deepEqual(writes, [{ val: 16, ack: true }]);
	});

	it("writes the start value only when there is no stored state", async () => {
		for (const stored of [null, undefined]) {
			const { adapter, writes } = fakeAdapter(stored);
			await create(adapter);
			assert.deepEqual(writes, [{ val: 6, ack: true }], `stored ${stored}`);
		}
	});

	it("main.ts never overwrites the stored value when it creates the state", () => {
		const compact = readFileSync(join(__dirname, "main.ts"), "utf8").replace(/\s+/g, " ");
		const calls = [...compact.matchAll(/checkAndSetValueNumber\( `Wallbox_\$\{iWB\}\.Settings\.ChargeCurrent`, ([^;]*?)\);/g)];
		assert.equal(calls.length, 2, "the start and the refresh after the charger read");
		for (const call of calls) {
			const args = call[1].split(",").map(arg => arg.trim());
			// value, description, unit, role, writeable, dontUpdate, ...
			assert.equal(args[5], "true", `dontUpdate in: ${call[0]}`);
		}
	});
});

describe("supported firmware versions (firstStart)", () => {
	// firstStart() cannot run in a unit test: loading main.ts needs a js-controller installation.
	// So the supported-firmware switch is checked in the source instead.
	const source = readFileSync(join(__dirname, "main.ts"), "utf8");
	const firstStart = source.slice(source.indexOf("private async firstStart()"), source.indexOf("private scheduleStateMachine()"));
	const switchStart = firstStart.indexOf("switch (this.wallboxInfoList[iWB].Firmware)");
	const defaultStart = firstStart.indexOf("default:", switchStart);
	const supportedCases = [...firstStart.slice(switchStart, defaultStart).matchAll(/case "([^"]+)":/g)].map(match => match[1]);

	it("lists firmware 61.0 right after 60.6 as explicitly supported", () => {
		assert.ok(switchStart > 0 && defaultStart > switchStart, "firstStart firmware switch found");
		const index = supportedCases.indexOf("60.6");
		assert.ok(index >= 0, "60.6 is supported");
		assert.equal(supportedCases[index + 1], "61.0");
	});

	it("keeps the unknown-firmware warning and the Sentry message in the default branch only", () => {
		const supportedBranch = firstStart.slice(switchStart, defaultStart);
		const defaultBranch = firstStart.slice(defaultStart);
		assert.ok(!supportedBranch.includes("Not explicitly supported firmware"));
		assert.ok(!supportedBranch.includes("captureMessage"));
		assert.ok(defaultBranch.includes("Not explicitly supported firmware"));
		assert.ok(defaultBranch.includes('Sentry.captureMessage("Adapter go-e-Charger found unknown firmware"'));
		assert.ok(!supportedCases.includes("61.1"), "only listed versions are supported");
	});
});
