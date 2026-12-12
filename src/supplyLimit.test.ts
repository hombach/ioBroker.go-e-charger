import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	calculateAvailableSurplusPower,
	carryCurrentOverPhaseSwitch,
	type ChargeManagerControllerInput,
	decideChargeManager,
	decideChargeManagerFleet,
	decidePhaseSwitch,
	DEFAULT_SUPPLY_LIMIT_IMPORT_MINUTES,
	DEFAULT_SUPPLY_LIMIT_IMPORT_THRESHOLD,
	DEFAULT_SUPPLY_LIMIT_RELAX_RATE,
	type FleetParticipant,
	isSupplyLimited,
	limitTotalCurrent,
	MIN_CHARGE_CURRENT,
	PHASE_VOLTAGE,
	stepChargeCurrent,
	SUPPLY_LIMIT_RANGES,
	type SupplyLimitInput,
	supplyLimitReleasePower,
	type SupplyLimitState,
	type SupplyLimitUpdate,
	updateSupplyLimit,
} from "./lib/chargeManagerUtils";

const rootDir = join(__dirname, "..");
const readJson = (...parts: string[]): any => JSON.parse(readFileSync(join(rootDir, ...parts), "utf8"));

const defaults = {
	importThreshold: DEFAULT_SUPPLY_LIMIT_IMPORT_THRESHOLD,
	importMinutes: DEFAULT_SUPPLY_LIMIT_IMPORT_MINUTES,
	relaxRate: DEFAULT_SUPPLY_LIMIT_RELAX_RATE,
};
const none: SupplyLimitState = { limit: null, importCycles: 0 };

// plenty of PV, battery handling off: only the supply limit can cap the surplus
const sunny = {
	solarPower: 20000,
	houseConsumption: 1000,
	chargerPower: 0,
	subtractChargerPower: false,
	batterySoc: null,
	minBatterySoc: 70,
	batteryMode: "disabled" as const,
	reservePower: 100,
	maximumBatteryBonus: 2000,
};
const box = (phases: number, currentAmp: number): FleetParticipant => ({
	phases,
	minimumChargeCurrent: MIN_CHARGE_CURRENT,
	maximumChargeCurrent: 16,
	state: { currentAmp, shutdownDelay: 0 },
	claimsPower: true,
	released: true,
});

describe("supply limit", () => {
	describe("stepChargeCurrent", () => {
		it("follows a one-ampere drop while the supply limit sets the target", () => {
			assert.equal(stepChargeCurrent(12, 11, 16, 6, true), 11);
			assert.equal(stepChargeCurrent(12, 11, 16, 6), 12); // unchanged without the supply limit
			assert.equal(stepChargeCurrent(11, 12, 16, 6, true), 11); // upwards the deadband still holds
			assert.equal(stepChargeCurrent(12, 9, 16, 6, true), 11); // still one ampere per cycle
			assert.equal(stepChargeCurrent(12, 12, 16, 6, true), 12);
		});
	});

	describe("updateSupplyLimit", () => {
		// 9.9 kW house load including a 7.1 kW charge, 300 W from the grid
		const charging: SupplyLimitInput = {
			...defaults,
			gridImport: 300,
			houseConsumption: 9900,
			chargerPower: 7100,
			subtractChargerPower: true,
			reservePower: 100,
			maximumFleetPower: 16 * 230 * 3,
			cycleTimeMs: 10000,
		};
		const repeat = (cycles: number, state: SupplyLimitState, input: SupplyLimitInput): SupplyLimitUpdate => {
			let update: SupplyLimitUpdate = { state, event: null };
			for (let cycle = 0; cycle < cycles; cycle++) {
				update = updateSupplyLimit(update.state, input);
			}
			return update;
		};
		// two minutes at the 10 s cycle
		const sustained = (state: SupplyLimitState, input: SupplyLimitInput): SupplyLimitUpdate => repeat(12, state, input);

		it("learns a first limit only after two minutes above the threshold", () => {
			assert.deepEqual(repeat(11, none, charging), { state: { limit: null, importCycles: 11 }, event: null });
			assert.deepEqual(sustained(none, charging), { state: { limit: 9600, importCycles: 0 }, event: "created" });
		});

		it("learns nothing while the battery turns from charging to discharging", () => {
			// a car starts with 2 kW while the battery still charges with 1.3 kW; the GoodWe takes
			// 50 s to follow, the installation could carry the charge all along
			let state = none;
			for (const gridImport of [1001, 172, 158, 224, 246, 0, 0, 37, 19, 0]) {
				state = updateSupplyLimit(state, { ...charging, gridImport, houseConsumption: 2460, chargerPower: 2040 }).state;
			}
			assert.equal(state.limit, null);
		});

		it("scales the minutes with the cycle time", () => {
			assert.equal(repeat(3, none, { ...charging, cycleTimeMs: 30000 }).state.limit, null);
			assert.equal(repeat(4, none, { ...charging, cycleTimeMs: 30000 }).state.limit, 9600);
			assert.equal(repeat(39, none, { ...charging, cycleTimeMs: 3000 }).state.limit, null);
			assert.equal(repeat(40, none, { ...charging, cycleTimeMs: 3000 }).state.limit, 9600);
			// a cycle longer than the minutes still needs two cycles
			assert.equal(repeat(1, none, { ...charging, cycleTimeMs: 180000 }).state.limit, null);
			assert.equal(repeat(2, none, { ...charging, cycleTimeMs: 180000 }).state.limit, 9600);
		});

		it("falls back to two cycles on an invalid cycle time", () => {
			for (const cycleTimeMs of [0, -10000, Number.NaN, Number.POSITIVE_INFINITY]) {
				assert.equal(repeat(1, none, { ...charging, cycleTimeMs }).state.limit, null, String(cycleTimeMs));
				assert.equal(repeat(2, none, { ...charging, cycleTimeMs }).state.limit, 9600, String(cycleTimeMs));
			}
		});

		it("lowers an existing limit already in the second import cycle", () => {
			const update = repeat(2, { limit: 9900, importCycles: 0 }, charging);
			assert.deepEqual(update, { state: { limit: 9600, importCycles: 0 }, event: null });
		});

		it("does not count an import of exactly the threshold", () => {
			let state = none;
			for (let cycle = 0; cycle < 5; cycle++) {
				state = updateSupplyLimit(state, { ...charging, gridImport: DEFAULT_SUPPLY_LIMIT_IMPORT_THRESHOLD }).state;
			}
			assert.deepEqual(state, none);
			assert.equal(sustained(none, { ...charging, gridImport: DEFAULT_SUPPLY_LIMIT_IMPORT_THRESHOLD + 1 }).state.limit, 9900 - 151);
		});

		it("learns nothing while the ChargeManager wallboxes draw no power", () => {
			assert.deepEqual(sustained(none, { ...charging, chargerPower: 0 }).state, none);
		});

		it("lowers the limit again while the import persists", () => {
			const learned: SupplyLimitState = { limit: 9600, importCycles: 1 };
			assert.deepEqual(updateSupplyLimit(learned, { ...charging, houseConsumption: 9500, gridImport: 400 }), {
				state: { limit: 9100, importCycles: 0 },
				event: null,
			});
		});

		it("adds the wallboxes when the consumption value excludes them", () => {
			const excluded = { ...charging, houseConsumption: 2800, subtractChargerPower: false };
			assert.equal(sustained(none, excluded).state.limit, 2800 + 7100 - 300);
		});

		it("never learns a negative limit when the total draw is below the grid import", () => {
			// the consumption value is below the grid import, e.g. a sensor mismatch
			const mismatch = { ...charging, houseConsumption: 500, chargerPower: 2000, gridImport: 3000 };
			assert.deepEqual(sustained(none, mismatch), { state: { limit: 0, importCycles: 0 }, event: "created" });
			// the same with the wallboxes excluded from the consumption value: 200 + 1000 - 3000 < 0
			const excluded = { ...mismatch, houseConsumption: 200, chargerPower: 1000, subtractChargerPower: false };
			assert.equal(sustained(none, excluded).state.limit, 0);
			// an existing limit is lowered to 0 as well, not below
			assert.equal(repeat(2, { limit: 9600, importCycles: 0 }, mismatch).state.limit, 0);
		});

		it("holds the limit in a single import cycle instead of relaxing it", () => {
			assert.deepEqual(updateSupplyLimit({ limit: 9600, importCycles: 0 }, charging).state, { limit: 9600, importCycles: 1 });
		});

		it("treats a missing or invalid grid power as no import and keeps relaxing", () => {
			// null is what readGridMeter returns for no reading, a stale one, or one rejected by Ack-only
			for (const gridImport of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, "300", -500]) {
				const next = updateSupplyLimit({ limit: 9600, importCycles: 1 }, { ...charging, gridImport });
				assert.equal(next.state.importCycles, 0, String(gridImport));
				assert.ok(Math.abs((next.state.limit ?? 0) - (9600 + 250 / 6)) < 1e-9, String(gridImport));
				assert.equal(next.event, null);
			}
		});

		it("learns nothing from an invalid house consumption", () => {
			assert.deepEqual(sustained(none, { ...charging, houseConsumption: Number.NaN }).state, none);
		});

		it("relaxes by the default 250 W per minute at any cycle time", () => {
			const quiet = { ...charging, gridImport: 0 };
			assert.equal(updateSupplyLimit({ limit: 9600, importCycles: 0 }, { ...quiet, cycleTimeMs: 60000 }).state.limit, 9850);
			assert.equal(updateSupplyLimit({ limit: 9600, importCycles: 0 }, { ...quiet, cycleTimeMs: 30000 }).state.limit, 9725);
		});

		it("releases the limit exactly when it no longer caps the maximum current", () => {
			// other load 2800 W + reserve 100 W + maximum 11040 W: released from a relaxed limit of 13940 W
			const quiet = { ...charging, gridImport: 0, cycleTimeMs: 60000 };
			assert.deepEqual(updateSupplyLimit({ limit: 13690, importCycles: 0 }, quiet), { state: { limit: null, importCycles: 0 }, event: "released" });
			assert.deepEqual(updateSupplyLimit({ limit: 13689, importCycles: 0 }, quiet), { state: { limit: 13939, importCycles: 0 }, event: null });
		});

		it("stays without a limit when nothing is learned", () => {
			assert.deepEqual(updateSupplyLimit(none, { ...charging, gridImport: 0 }), { state: none, event: null });
		});

		describe("settings", () => {
			it("counts only an import above the configured threshold", () => {
				const strict = { ...charging, importThreshold: 500 };
				assert.deepEqual(sustained(none, strict).state, none, "300 W stays below 500 W");
				assert.deepEqual(sustained(none, { ...strict, gridImport: 500 }).state, none, "exactly the threshold");
				assert.equal(sustained(none, { ...strict, gridImport: 501 }).state.limit, 9900 - 501);
			});

			it("waits the configured minutes before a first limit", () => {
				const slow = { ...charging, importMinutes: 5 };
				assert.equal(repeat(29, none, slow).state.limit, null);
				assert.equal(repeat(30, none, slow).state.limit, 9600);
				// 0 minutes: the two cycles every lower limit needs as well
				assert.equal(repeat(1, none, { ...charging, importMinutes: 0 }).state.limit, null);
				assert.equal(repeat(2, none, { ...charging, importMinutes: 0 }).state.limit, 9600);
			});

			it("lowers an existing limit after two cycles whatever the minutes", () => {
				assert.equal(repeat(2, { limit: 9900, importCycles: 0 }, { ...charging, importMinutes: 30 }).state.limit, 9600);
			});

			it("relaxes at the configured rate", () => {
				const quiet = { ...charging, gridImport: 0, relaxRate: 1000 };
				assert.equal(updateSupplyLimit({ limit: 9600, importCycles: 0 }, { ...quiet, cycleTimeMs: 60000 }).state.limit, 10600);
				assert.ok(Math.abs((updateSupplyLimit({ limit: 9600, importCycles: 0 }, quiet).state.limit ?? 0) - (9600 + 1000 / 6)) < 1e-9);
			});
		});
	});

	describe("in the surplus", () => {
		// a full home battery: the formula offers 7300 W, the inverter delivers less
		const base = {
			solarPower: 7200,
			houseConsumption: 9900,
			chargerPower: 7100,
			subtractChargerPower: true,
			batterySoc: 100,
			minBatterySoc: 75,
			batteryMode: "priority" as const,
			reservePower: 100,
			maximumBatteryBonus: 3000,
		};

		it("returns the unchanged surplus without a limit", () => {
			assert.equal(calculateAvailableSurplusPower(base), 7300);
			assert.equal(calculateAvailableSurplusPower({ ...base, supplyLimit: null }), 7300);
			for (const supplyLimit of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
				assert.equal(calculateAvailableSurplusPower({ ...base, supplyLimit }), 7300, String(supplyLimit));
			}
		});

		it("caps the surplus at the limit minus the other house load and the reserve", () => {
			assert.equal(calculateAvailableSurplusPower({ ...base, supplyLimit: 9600 }), 9600 - 2800 - 100);
			assert.equal(calculateAvailableSurplusPower({ ...base, supplyLimit: 20000 }), 7300);
		});

		it("takes the whole consumption as other load when it excludes the wallboxes", () => {
			const excluded = { ...base, houseConsumption: 2800, subtractChargerPower: false };
			assert.equal(calculateAvailableSurplusPower(excluded), 7300);
			assert.equal(calculateAvailableSurplusPower({ ...excluded, supplyLimit: 9600 }), 6700);
		});

		it("still rejects invalid measurements", () => {
			assert.equal(calculateAvailableSurplusPower({ ...base, houseConsumption: Number.NaN, supplyLimit: 9600 }), null);
		});

		it("reports whether the limit sets the surplus", () => {
			assert.equal(isSupplyLimited({ ...base, supplyLimit: 9600 }), true);
			assert.equal(isSupplyLimited({ ...base, supplyLimit: 20000 }), false);
			assert.equal(isSupplyLimited(base), false);
			assert.equal(isSupplyLimited({ ...base, houseConsumption: Number.NaN, supplyLimit: 9600 }), false);
		});

		describe("decideChargeManager", () => {
			// a limit of 9500 W leaves 8400 W = 12 A on three phases
			const input = (overrides: Partial<ChargeManagerControllerInput> = {}): ChargeManagerControllerInput => ({
				...sunny,
				maximumChargeCurrent: 16,
				minimumChargeCurrent: MIN_CHARGE_CURRENT,
				phases: 3,
				state: { currentAmp: 13, shutdownDelay: 0 },
				released: true,
				...overrides,
			});

			it("follows a one-ampere drop at once", () => {
				const decision = decideChargeManager(input({ supplyLimit: 9500 }));
				assert.equal(decision.optimalCurrent, 12);
				assert.equal(decision.nextState.currentAmp, 12);
				assert.equal(decision.action, "enable");
				assert.equal(decision.supplyLimited, true);
			});

			it("is unchanged without a limit", () => {
				const decision = decideChargeManager(input());
				assert.equal(decision.optimalCurrent, 16);
				assert.equal(decision.nextState.currentAmp, 14);
				assert.equal("supplyLimited" in decision, false);
			});

			it("does not start below the start current", () => {
				// 1000 W other load + 100 W reserve + 6210 W (9 A) + 10 W
				const held = input({ supplyLimit: 7320, state: { currentAmp: 9, shutdownDelay: 0 }, released: false });
				const decision = decideChargeManager(held);
				assert.equal(decision.optimalCurrent, 9);
				assert.equal(decision.action, "hold");
				assert.equal(decision.reason, "hysteresis");
				assert.equal(decideChargeManager({ ...held, supplyLimit: null }).action, "enable");
			});
		});

		it("gives a second wallbox only what the first one left of the limit", () => {
			const [first, second] = decideChargeManagerFleet({ ...sunny, supplyLimit: 9500 }, [box(3, 12), box(3, 0)]);
			assert.equal(first.optimalCurrent, 12);
			assert.equal(second.optimalCurrent, 0);
			// without the limit the first box reserves its 16 A target, the second gets floor(7860 / 690) = 11 A
			assert.equal(decideChargeManagerFleet(sunny, [box(3, 12), box(3, 0)])[1].optimalCurrent, 11);
		});
	});

	describe("with automatic phase switching", () => {
		const phaseInput = { minimumChargeCurrent: MIN_CHARGE_CURRENT, maximumChargeCurrent: 16, switchDelay: 0, upDelayCycles: 2, downDelayCycles: 2 };
		const dwell = (currentPhases: number, availablePower: number): number => {
			let decision = { targetPhases: currentPhases, switchDelay: 0 };
			for (let cycle = 0; cycle < 3; cycle++) {
				decision = decidePhaseSwitch({ ...phaseInput, currentPhases, availablePower, switchDelay: decision.switchDelay });
			}
			return decision.targetPhases;
		};

		it("switches a three-phase charge down to one phase when the limit leaves less than the three-phase minimum", () => {
			// 6 A on three phases, 1000 W other load: a 4000 W limit leaves 2900 W, below 4140 W
			const shared = { ...sunny, chargerPower: 6 * PHASE_VOLTAGE * 3, supplyLimit: 4000 };
			const [decision] = decideChargeManagerFleet(shared, [box(3, 6)]);
			assert.equal(decision.availablePower, 2900);
			assert.equal(dwell(3, decision.availablePower), 1);
			// the current after the switch fits the limit (12 A = 2760 W), not the 16 A the PV would allow
			assert.equal(carryCurrentOverPhaseSwitch(decision.nextState.currentAmp, 3, 1, MIN_CHARGE_CURRENT, 16, decision.availablePower), 12);
			// without the limit the charge stays on three phases
			const [unlimited] = decideChargeManagerFleet({ ...shared, supplyLimit: null }, [box(3, 6)]);
			assert.equal(dwell(3, unlimited.availablePower), 3);
		});

		it("keeps a one-phase charge on one phase while the limit stays below the switch-up threshold", () => {
			// 16 A on one phase: a 5000 W limit leaves 3900 W, below the up threshold of 5175 W
			const shared = { ...sunny, chargerPower: 16 * PHASE_VOLTAGE, supplyLimit: 5000 };
			const [decision] = decideChargeManagerFleet(shared, [box(1, 16)]);
			assert.equal(decision.availablePower, 3900);
			assert.equal(decision.nextState.currentAmp, 16);
			assert.equal(dwell(1, decision.availablePower), 1);
			const [unlimited] = decideChargeManagerFleet({ ...shared, supplyLimit: null }, [box(1, 16)]);
			assert.equal(dwell(1, unlimited.availablePower), 3);
		});

		it("stops instead of switching down when the limit leaves less than one phase at the minimum", () => {
			// a 2400 W limit leaves 1300 W, below 6 A on one phase (1380 W): the switch would only cost a pause
			const [decision] = decideChargeManagerFleet({ ...sunny, chargerPower: 6 * PHASE_VOLTAGE * 3, supplyLimit: 2400 }, [box(3, 6)]);
			assert.equal(decision.availablePower, 1300);
			assert.equal(dwell(3, decision.availablePower), 3);
		});
	});

	describe("with the total current budget", () => {
		it("lets the tighter of the two limits decide", () => {
			// the supply limit gives the first wallbox 12 A and leaves nothing for the second
			const decisions = decideChargeManagerFleet({ ...sunny, supplyLimit: 9500 }, [box(3, 12), box(3, 0)]);
			const requests = decisions.map(decision => ({ requestedAmp: decision.nextState.currentAmp, minAmp: MIN_CHARGE_CURRENT, chargeNow: false }));
			assert.deepEqual(limitTotalCurrent(requests, 16), [
				{ allow: true, ampere: 12 },
				{ allow: false, ampere: 0 },
			]);
			// a 10 A budget is tighter than the supply limit
			assert.deepEqual(limitTotalCurrent(requests, 10)[0], { allow: true, ampere: 10 });
		});

		it("caps the power the limit is released at with the budget", () => {
			assert.equal(supplyLimitReleasePower([16, 16], 0), 32 * PHASE_VOLTAGE * 3);
			assert.equal(supplyLimitReleasePower([16, 16], 16), 16 * PHASE_VOLTAGE * 3);
			assert.equal(supplyLimitReleasePower([16], 32), 16 * PHASE_VOLTAGE * 3);
			assert.equal(supplyLimitReleasePower([16, 16], Number.NaN), 32 * PHASE_VOLTAGE * 3);
			assert.equal(supplyLimitReleasePower([Number.NaN, -5, 16], 0), 16 * PHASE_VOLTAGE * 3);
			assert.equal(supplyLimitReleasePower([], 16), 0);
		});

		it("releases a limit sooner when the budget caps the wallboxes", () => {
			// other load 2800 W + reserve 100 W; two 16 A wallboxes behind a 16 A budget draw at most 11040 W
			const quiet: SupplyLimitInput = {
				...defaults,
				gridImport: 0,
				houseConsumption: 9900,
				chargerPower: 7100,
				subtractChargerPower: true,
				reservePower: 100,
				maximumFleetPower: supplyLimitReleasePower([16, 16], 16),
				cycleTimeMs: 60000,
			};
			assert.equal(updateSupplyLimit({ limit: 13690, importCycles: 0 }, quiet).event, "released");
			const noBudget = { ...quiet, maximumFleetPower: supplyLimitReleasePower([16, 16], 0) };
			assert.equal(updateSupplyLimit({ limit: 13690, importCycles: 0 }, noBudget).state.limit, 13940);
		});
	});

	describe("replay of a charge at the inverter ceiling", () => {
		// the installation delivers at most 9600 W without the grid
		const SUPPLY = 9600;
		const run = (
			cycles: number,
			otherLoad: number,
			start: { amp: number; limit: SupplyLimitState },
			useLimit = true,
		): { amp: number; limit: SupplyLimitState; importing: number; amps: number[] } => {
			let amp = start.amp;
			let limit = start.limit;
			let importing = 0;
			const amps: number[] = [];
			for (let cycle = 0; cycle < cycles; cycle++) {
				const charger = amp * PHASE_VOLTAGE * 3;
				const house = otherLoad + charger;
				const gridImport = Math.max(0, house - SUPPLY);
				if (gridImport > DEFAULT_SUPPLY_LIMIT_IMPORT_THRESHOLD) {
					importing++;
				}
				if (useLimit) {
					limit = updateSupplyLimit(limit, {
						...defaults,
						gridImport,
						houseConsumption: house,
						chargerPower: charger,
						subtractChargerPower: true,
						reservePower: 100,
						maximumFleetPower: 16 * PHASE_VOLTAGE * 3,
						cycleTimeMs: 10000,
					}).state;
				}
				amp = decideChargeManager({
					solarPower: 7200,
					houseConsumption: house,
					chargerPower: charger,
					subtractChargerPower: true,
					batterySoc: 100,
					minBatterySoc: 75,
					batteryMode: "priority",
					reservePower: 100,
					maximumBatteryBonus: 3000,
					maximumChargeCurrent: 16,
					minimumChargeCurrent: MIN_CHARGE_CURRENT,
					phases: 3,
					state: { currentAmp: amp, shutdownDelay: 0 },
					released: true,
					supplyLimit: limit.limit,
				}).nextState.currentAmp;
				amps.push(amp);
			}
			return { amp, limit, importing, amps };
		};
		const fresh = { amp: 12, limit: none };

		it("keeps drawing from the grid without the limit", () => {
			const result = run(200, 2800, fresh, false);
			assert.equal(result.amp, 11); // the deadband holds one ampere above the 10 A target
			assert.equal(result.importing, 200);
		});

		it("drops to 9 A two cycles after two minutes of import and then stays below the import threshold", () => {
			const result = run(200, 2800, fresh);
			// the first limit waits two minutes (12 cycles) for the import to persist
			assert.deepEqual(result.amps.slice(0, 13), [11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 10, 9]);
			assert.equal(result.importing, 12);
			assert.ok(result.amps.every(amp => amp <= 11));
			// 10 A draws 100 W from the grid, below the threshold; the step onto the start current
			// ignores the deadband, so the ramp settles there once the relaxed limit allows 10 A
			assert.equal(result.amp, 10);
			assert.equal(result.limit.limit, null); // relaxed until it no longer caps anything
		});

		it("raises the current at once when the other house load drops", () => {
			const limited = run(15, 2800, fresh);
			assert.notEqual(limited.limit.limit, null);
			const result = run(30, 1100, { amp: limited.amp, limit: limited.limit });
			assert.equal(result.amps[0], limited.amp + 1); // no waiting for a probe
			assert.equal(result.importing, 0);
			assert.equal(result.amp, 12); // one ampere below the 13 A the surplus formula allows
		});
	});

	describe("admin config", () => {
		const jsonConfig = readJson("admin", "jsonConfig.json");
		const native = readJson("io-package.json").native;
		const items = jsonConfig.items._ChargeManagerTab.items;
		const expression = (code: string): ((data: Record<string, unknown>) => boolean) =>
			new Function("data", `return ${code};`) as (data: Record<string, unknown>) => boolean;
		const settings = {
			supplyLimitImportThreshold: "importThreshold",
			supplyLimitImportMinutes: "importMinutes",
			supplyLimitRelaxRate: "relaxRate",
		} as const;

		it("is off by default", () => {
			assert.equal(items.supplyLimitEnabled.default, false);
			assert.equal(native.supplyLimitEnabled, false);
		});

		it("uses the code defaults and ranges", () => {
			for (const [key, option] of Object.entries(settings)) {
				assert.equal(items[key].default, defaults[option], key);
				assert.equal(native[key], defaults[option], key);
				assert.deepEqual([items[key].min, items[key].max], [...SUPPLY_LIMIT_RANGES[option]], key);
			}
		});

		it("labels every value with its unit", () => {
			const units = { supplyLimitImportThreshold: "W", supplyLimitImportMinutes: "min", supplyLimitRelaxRate: "W/min" };
			const en = readJson("admin", "i18n", "en.json");
			for (const [key, unit] of Object.entries(units)) {
				assert.equal(items[key].unit, unit, key);
				assert.ok(en[items[key].label].endsWith(`[${unit}]`), `${key}: ${en[items[key].label]}`);
			}
			for (const file of readdirSync(join(rootDir, "admin", "i18n"))) {
				const texts = readJson("admin", "i18n", file);
				for (const key of Object.keys(units)) {
					assert.match(texts[items[key].label], /\[[^\]]+\]$/, `${file}: ${key}`);
				}
			}
		});

		it("shows the grid power object for the grid meter mode and for the supply limit only", () => {
			const cases = [
				{ data: { gridMode: "gridMeter", supplyLimitEnabled: false }, switchShown: false, gridShown: true, valuesShown: false },
				{ data: { gridMode: "gridMeter", supplyLimitEnabled: true }, switchShown: false, gridShown: true, valuesShown: false },
				{ data: { gridMode: "pvAndConsumption", supplyLimitEnabled: false }, switchShown: true, gridShown: false, valuesShown: false },
				{ data: { gridMode: "pvAndConsumption", supplyLimitEnabled: true }, switchShown: true, gridShown: true, valuesShown: true },
			];
			for (const { data, switchShown, gridShown, valuesShown } of cases) {
				const label = JSON.stringify(data);
				assert.equal(!expression(items.supplyLimitEnabled.hidden)(data), switchShown, `switch ${label}`);
				for (const key of ["stateGridPower", "gridPowerNegate", "gridPowerAckOnly", "gridPowerMaxAgeSeconds"]) {
					assert.equal(!expression(items[key].hidden)(data), gridShown, `${key} ${label}`);
				}
				for (const key of Object.keys(settings)) {
					assert.equal(!expression(items[key].hidden)(data), valuesShown, `${key} ${label}`);
				}
			}
		});

		it("does not save an enabled supply limit without the grid power object", () => {
			const item = items.stateGridPower;
			assert.equal(item.validatorNoSaveOnError, true);
			const validate = expression(item.validator);
			assert.equal(validate({ gridMode: "pvAndConsumption", supplyLimitEnabled: true, stateGridPower: "" }), false);
			assert.equal(validate({ gridMode: "pvAndConsumption", supplyLimitEnabled: true, stateGridPower: "x.0.grid" }), true);
			assert.equal(validate({ gridMode: "pvAndConsumption", supplyLimitEnabled: false, stateGridPower: "" }), true);
			// the grid meter mode keeps its own fallback for a missing object
			assert.equal(validate({ gridMode: "gridMeter", supplyLimitEnabled: true, stateGridPower: "" }), true);
		});

		it("has every text in every language", () => {
			const keys = ["supplyLimitEnabled", ...Object.keys(settings)].flatMap(key => [items[key].label, items[key].help]);
			keys.push(items.stateGridPower.validatorErrorText);
			for (const file of readdirSync(join(rootDir, "admin", "i18n"))) {
				const texts = readJson("admin", "i18n", file);
				for (const key of keys) {
					assert.ok(typeof texts[key] === "string" && texts[key].length > 0, `${file}: ${key}`);
				}
			}
		});
	});

	describe("main.ts wiring", () => {
		const source = readFileSync(join(__dirname, "main.ts"), "utf8");

		it("turns the supply limit on only when enabled, outside the grid meter mode and with a grid power object", () => {
			const setup = source.slice(source.indexOf("private async setupGridMeterInput"), source.indexOf("private updateGridMeterSample"));
			const pvBranch = setup.slice(setup.indexOf(`if (chargeManagerGridMode !== "gridMeter") {`), setup.indexOf("supplyLimitOptions = {"));
			assert.ok(setup.indexOf("supplyLimitOptions = null;") < setup.indexOf(`if (chargeManagerGridMode !== "gridMeter") {`), "reset first");
			assert.ok(pvBranch.includes("if (!this.config.supplyLimitEnabled) {"), "switch");
			assert.ok(pvBranch.includes("!this.config.stateGridPower.trim()"), "grid power object");
		});

		it("reads the grid power with Negate, Ack-only and the maximum age of the grid meter", () => {
			const block = source.slice(
				source.indexOf("if (supplyLimitOptions) {\n\t\t\tconst gridImport"),
				source.indexOf("updateSupplyLimit(supplyLimitState"),
			);
			assert.ok(block.includes("this.readGridMeter()"), "shared reading");
			assert.ok(source.includes("if (gridPowerStateId && id === gridPowerStateId) {"), "subscription feeds the shared sample");
		});
	});
});
