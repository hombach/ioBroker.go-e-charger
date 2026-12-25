import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	calculateOptimalChargeCurrent,
	type ChargeCalculationInput,
	type ChargeManagerControllerInput,
	chargePowerAt,
	type ChargePowerTrack,
	decideChargeManager,
	decideChargeManagerFleet,
	type FleetParticipant,
	type FleetSurplusInput,
	LEARN_CHARGE_POWER_TAPER_SHARE,
	learnChargePower,
	type LearnedChargePower,
	PHASE_VOLTAGE,
	stepChargeCurrent,
	trackChargePower,
} from "./lib/chargeManagerUtils";

const rootDir = join(__dirname, "..");
const readJson = (...parts: string[]): any => JSON.parse(readFileSync(join(rootDir, ...parts), "utf8"));

// Renault Zoe, measured with go-e nrg on 2026-10-04: three phases 8 A 4.1 kW, 9 A 5.45 kW, 10 A 6.2 kW
const zoe: LearnedChargePower = { 3: { 8: 4100, 9: 5450 } };

const sample = (overrides: Partial<Parameters<typeof learnChargePower>[1]> = {}): Parameters<typeof learnChargePower>[1] => ({
	phases: 3,
	amps: 8,
	powerW: 4100,
	measuredAmp: 7.9,
	steady: true,
	...overrides,
});

const calculation = (overrides: Partial<ChargeCalculationInput> = {}): ChargeCalculationInput => ({
	// the surplus is the solar power alone: no house load, no reserve, no battery
	solarPower: 6000,
	houseConsumption: 0,
	chargerPower: 0,
	subtractChargerPower: false,
	batterySoc: null,
	minBatterySoc: 0,
	batteryMode: "disabled",
	reservePower: 0,
	maximumBatteryBonus: 0,
	maximumChargeCurrent: 16,
	phases: 3,
	...overrides,
});

const controller = (overrides: Partial<ChargeManagerControllerInput> = {}): ChargeManagerControllerInput => ({
	...calculation(),
	minimumChargeCurrent: 6,
	state: { currentAmp: 8, shutdownDelay: 0 },
	released: true,
	...overrides,
});

describe("learned charging power (#931)", () => {
	describe("learnChargePower", () => {
		it("takes the first steady sample as the power of the step", () => {
			assert.deepEqual(learnChargePower({}, sample()), { 3: { 8: 4100 } });
		});

		it("moves a learned step a fifth of the way towards a new sample", () => {
			assert.deepEqual(learnChargePower({ 3: { 8: 4100 } }, sample({ powerW: 4600 })), { 3: { 8: 4200 } });
		});

		it("keeps the other steps and phase counts", () => {
			const learned = learnChargePower({ 1: { 8: 1560 }, 3: { 9: 5450 } }, sample());
			assert.deepEqual(learned, { 1: { 8: 1560 }, 3: { 8: 4100, 9: 5450 } });
		});

		it("does not change the table it was given", () => {
			const learned = { 3: { 8: 4100 } };
			learnChargePower(learned, sample({ powerW: 5000 }));
			assert.deepEqual(learned, { 3: { 8: 4100 } });
		});

		it("accepts a measured current exactly at the taper share", () => {
			assert.deepEqual(learnChargePower({}, sample({ amps: 10, measuredAmp: 10 * LEARN_CHARGE_POWER_TAPER_SHARE, powerW: 6200 })), { 3: { 10: 6200 } });
		});

		it("does not learn the vehicle's own taper at the end of a charge", () => {
			// 2026-10-04 16:08: 12 A set, 8.1 A drawn
			const learned = {};
			assert.equal(learnChargePower(learned, sample({ amps: 12, measuredAmp: 8.1, powerW: 4200 })), learned);
			assert.equal(learnChargePower(learned, sample({ amps: 10, measuredAmp: 8.4 })), learned);
			// rounded to whole amperes both would pass
			assert.equal(learnChargePower(learned, sample({ amps: 8, measuredAmp: 6.6 })), learned);
			assert.equal(learnChargePower(learned, sample({ amps: 16, measuredAmp: 13.5 })), learned);
		});

		it("ignores samples that are not steady or not valid", () => {
			const learned = { 3: { 8: 4100 } };
			const invalid: Partial<Parameters<typeof learnChargePower>[1]>[] = [
				{ steady: false },
				{ phases: 2 },
				{ phases: 0 },
				{ amps: 8.5 },
				{ amps: 5 },
				{ amps: 33 },
				{ amps: Number.NaN },
				{ powerW: Number.NaN },
				{ powerW: Number.POSITIVE_INFINITY },
				{ powerW: 99 },
				{ powerW: -4100 },
				{ measuredAmp: Number.NaN },
			];
			for (const overrides of invalid) {
				assert.equal(learnChargePower(learned, sample(overrides)), learned, JSON.stringify(overrides));
			}
		});

		it("starts over from a table that is not an object", () => {
			assert.deepEqual(learnChargePower(null, sample()), { 3: { 8: 4100 } });
		});
	});

	describe("chargePowerAt", () => {
		it("uses the learned power of the step", () => {
			assert.equal(chargePowerAt(9, 3, zoe), 5450);
		});

		it("scales an unknown step down from the nearest learned one above it", () => {
			assert.equal(chargePowerAt(7, 3, zoe), (4100 * 7) / 8);
			assert.equal(chargePowerAt(6, 3, zoe), (4100 * 6) / 8);
			// 9 A lies between two learned steps: the one above counts
			assert.equal(chargePowerAt(9, 3, { 3: { 8: 4100, 10: 6200 } }), (6200 * 9) / 10);
		});

		it("never estimates a step above the learned ones below 230 V per phase", () => {
			// the power factor of the Zoe rises with the current: 8 A scaled up gives 5125 W at 10 A, it draws 6200 W
			const learned = { 3: { 8: 4100 } };
			assert.equal(chargePowerAt(9, 3, learned), 9 * PHASE_VOLTAGE * 3);
			assert.equal(chargePowerAt(10, 3, learned), 10 * PHASE_VOLTAGE * 3);
			assert.equal(chargePowerAt(10, 3, zoe), 10 * PHASE_VOLTAGE * 3);
		});

		it("scales up a learned step above 230 V per phase", () => {
			// 240 V grid at full power factor
			assert.equal(chargePowerAt(10, 3, { 3: { 8: 5760 } }), 7200);
		});

		it("falls back to 230 V per phase three or more amperes away from anything learned", () => {
			assert.equal(chargePowerAt(12, 3, zoe), 12 * PHASE_VOLTAGE * 3);
			assert.equal(chargePowerAt(5, 3, zoe), 5 * PHASE_VOLTAGE * 3);
		});

		it("never borrows from the other phase count", () => {
			assert.equal(chargePowerAt(8, 1, zoe), 8 * PHASE_VOLTAGE);
		});

		it("is 230 V per phase without a table", () => {
			assert.equal(chargePowerAt(10, 3, null), 10 * PHASE_VOLTAGE * 3);
			assert.equal(chargePowerAt(10, 3, undefined), 10 * PHASE_VOLTAGE * 3);
			assert.equal(chargePowerAt(0, 3, zoe), 0);
		});
	});

	describe("calculateOptimalChargeCurrent", () => {
		it("picks the highest current whose learned power fits into the surplus", () => {
			// 230 V x A says 8 A (5.52 kW); the Zoe draws 5.45 kW at 9 A
			assert.equal(calculateOptimalChargeCurrent(calculation()), 8);
			assert.equal(calculateOptimalChargeCurrent(calculation({ learnedPower: zoe })), 9);
		});

		it("does not pick a step the vehicle overdraws while only 8 A is learned", () => {
			const learned = { 3: { 8: 4100 } };
			assert.equal(calculateOptimalChargeCurrent(calculation({ solarPower: 5300, learnedPower: learned })), 8);
			assert.equal(calculateOptimalChargeCurrent(calculation({ solarPower: 6209, learnedPower: learned })), 8);
			assert.equal(calculateOptimalChargeCurrent(calculation({ solarPower: 6210, learnedPower: learned })), 9);
		});

		it("takes a step whose power equals the surplus", () => {
			assert.equal(calculateOptimalChargeCurrent(calculation({ solarPower: 5450, learnedPower: zoe })), 9);
			assert.equal(calculateOptimalChargeCurrent(calculation({ solarPower: 5449, learnedPower: zoe })), 8);
		});

		it("stays at the maximum current", () => {
			assert.equal(calculateOptimalChargeCurrent(calculation({ solarPower: 20000, learnedPower: zoe, maximumChargeCurrent: 9 })), 9);
		});

		it("stays below the minimum when no step fits", () => {
			const learned = { 3: { 6: 4300 } };
			// 230 V x A would allow 6 A for 4200 W, the vehicle draws 4300 W there
			assert.equal(calculateOptimalChargeCurrent(calculation({ solarPower: 4200 })), 6);
			assert.equal(calculateOptimalChargeCurrent(calculation({ solarPower: 4200, learnedPower: learned })), 5);
			assert.equal(calculateOptimalChargeCurrent(calculation({ solarPower: -500, learnedPower: learned })), 0);
		});

		it("is unchanged by a table for the other phase count", () => {
			assert.equal(calculateOptimalChargeCurrent(calculation({ learnedPower: { 1: { 8: 1560 } } })), 8);
		});

		it("still rejects invalid inputs", () => {
			assert.equal(calculateOptimalChargeCurrent(calculation({ solarPower: Number.NaN, learnedPower: zoe })), null);
		});
	});

	describe("stepChargeCurrent", () => {
		it("follows a one-ampere step up only when asked to", () => {
			assert.equal(stepChargeCurrent(8, 9, 16, 6), 8);
			assert.equal(stepChargeCurrent(8, 9, 16, 6, false, true), 9);
		});

		it("keeps the deadband on the way down", () => {
			assert.equal(stepChargeCurrent(9, 8, 16, 6, false, true), 9);
		});
	});

	describe("decideChargeManager", () => {
		it("steps up to a learned step one ampere away (2026-10-04: 8 A held with 6 kW of surplus)", () => {
			assert.equal(decideChargeManager(controller()).nextState.currentAmp, 8);
			assert.equal(decideChargeManager(controller({ learnedPower: zoe })).nextState.currentAmp, 9);
		});

		it("keeps the deadband for a step that was not measured yet", () => {
			// 9 A (6210 W) and 10 A (6900 W) are only estimated: target 10, one ampere per cycle
			const learned = { 3: { 8: 4100 } };
			assert.equal(decideChargeManager(controller({ learnedPower: learned, solarPower: 6899 })).nextState.currentAmp, 8);
			assert.equal(decideChargeManager(controller({ learnedPower: learned, solarPower: 6900 })).nextState.currentAmp, 9);
		});

		it("does not hunt between two learned steps", () => {
			const learned = { 3: { 8: 4100, 9: 5450, 10: 6200 } };
			let state = { currentAmp: 8, shutdownDelay: 0 };
			const amps: number[] = [];
			for (const solarPower of [6000, 5400, 6100, 5000, 6000, 4200]) {
				state = decideChargeManager(controller({ learnedPower: learned, solarPower, state })).nextState;
				amps.push(state.currentAmp);
			}
			// up at once, down only once the surplus no longer carries 8 A either
			assert.deepEqual(amps, [9, 9, 9, 9, 9, 9]);
			state = decideChargeManager(controller({ learnedPower: learned, solarPower: 4000, state })).nextState;
			assert.equal(state.currentAmp, 8);
		});
	});

	describe("decideChargeManagerFleet", () => {
		const shared: FleetSurplusInput = {
			solarPower: 10000,
			houseConsumption: 0,
			chargerPower: 0,
			subtractChargerPower: false,
			batterySoc: null,
			minBatterySoc: 0,
			batteryMode: "disabled",
			reservePower: 0,
			maximumBatteryBonus: 0,
		};
		const participant = (overrides: Partial<FleetParticipant> = {}): FleetParticipant => ({
			phases: 3,
			minimumChargeCurrent: 6,
			maximumChargeCurrent: 16,
			state: { currentAmp: 9, shutdownDelay: 0 },
			claimsPower: true,
			released: true,
			...overrides,
		});

		it("reserves the learned power of a wallbox for the next one", () => {
			const [, without] = decideChargeManagerFleet(shared, [participant({ maximumChargeCurrent: 9 }), participant()]);
			const [, withLearned] = decideChargeManagerFleet(shared, [participant({ maximumChargeCurrent: 9, learnedPower: zoe }), participant()]);
			assert.equal(without.availablePower, 10000 - 9 * PHASE_VOLTAGE * 3);
			assert.equal(withLearned.availablePower, 10000 - 5450);
		});

		it("reserves 230 V per phase for a step above the learned ones", () => {
			const [, next] = decideChargeManagerFleet(shared, [participant({ maximumChargeCurrent: 9, learnedPower: { 3: { 8: 4100 } } }), participant()]);
			assert.equal(next.availablePower, 10000 - 9 * PHASE_VOLTAGE * 3);
		});
	});

	describe("trackChargePower", () => {
		const fresh: ChargePowerTrack = { learned: {}, lastStep: null };
		const reading = (overrides: Partial<Parameters<typeof trackChargePower>[1]> = {}): Parameters<typeof trackChargePower>[1] => ({
			carState: 2,
			released: true,
			phases: 3,
			phasesInUse: 3,
			amps: 8,
			powerW: 4100,
			measuredAmp: 7.9,
			...overrides,
		});

		it("learns a step once the charger reported it in two reads in a row", () => {
			const first = trackChargePower(fresh, reading());
			assert.deepEqual(first, { learned: {}, lastStep: "3/8" });
			assert.deepEqual(trackChargePower(first, reading()), { learned: { 3: { 8: 4100 } }, lastStep: "3/8" });
		});

		it("does not learn the first read after a current change", () => {
			const track = trackChargePower({ learned: {}, lastStep: "3/8" }, reading({ amps: 9, powerW: 4800 }));
			assert.deepEqual(track, { learned: {}, lastStep: "3/9" });
		});

		it("forgets the vehicle when it is unplugged", () => {
			assert.deepEqual(trackChargePower({ learned: zoe, lastStep: "3/9" }, reading({ carState: 1 })), fresh);
		});

		it("does not learn without a running charge or on a phase count still being switched", () => {
			const before: ChargePowerTrack = { learned: zoe, lastStep: "3/8" };
			for (const overrides of [
				{ released: false },
				{ carState: 3 },
				{ carState: 4 },
				{ carState: 0 },
				{ phasesInUse: 1 },
				{ phases: 0, phasesInUse: 0 },
			]) {
				assert.deepEqual(trackChargePower(before, reading(overrides)), { learned: zoe, lastStep: null }, JSON.stringify(overrides));
			}
		});
	});

	describe("admin config", () => {
		const items = readJson("admin", "jsonConfig.json").items._ChargeManagerTab.items;

		it("is off by default", () => {
			assert.equal(items.learnChargePower.type, "checkbox");
			assert.equal(items.learnChargePower.default, false);
			assert.equal(readJson("io-package.json").native.learnChargePower, false);
		});

		it("has its texts in every language", () => {
			for (const file of readdirSync(join(rootDir, "admin", "i18n"))) {
				const texts = readJson("admin", "i18n", file);
				for (const key of [items.learnChargePower.label, items.learnChargePower.help]) {
					assert.ok(typeof texts[key] === "string" && texts[key].length > 0, `${file}: ${key}`);
				}
			}
		});
	});

	describe("main.ts wiring", () => {
		const source = readFileSync(join(__dirname, "main.ts"), "utf8");

		it("learns and uses the power only when enabled", () => {
			assert.ok(source.includes("if (this.config.learnChargePower) {"), "switch");
			assert.ok(source.includes("learnedPower: this.config.learnChargePower ? info.ChargePowerTrack.learned : null"), "participant");
		});

		it("checks the taper against the unrounded phase current", () => {
			assert.ok(source.includes("measuredAmp: info.MeasuredMaxPhaseCurrent,"), "reading");
			assert.ok(source.includes("this.wallboxInfoList[iWB].MeasuredMaxPhaseCurrent = measuredMaxPhaseCurrent;"), "source");
		});

		it("starts every ChargeManager run with an empty table", () => {
			const takeover = source.slice(source.indexOf("if (!this.wallboxInfoList[iWB].ChargeManagerRunning) {"), source.indexOf("const batteryDecision"));
			assert.ok(takeover.includes("ChargePowerTrack = { learned: {}, lastStep: null }"), takeover);
		});
	});
});
