import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	API_V2_FILTER_KEYS,
	API_V2_ONLY_FILTER_KEYS,
	API_V2_STATUS_KEYS,
	RFID_V2_FILTER_KEYS,
	apiV2OnlyStatusUrl,
	apiV2StatusUrl,
	normalizeStatusV2,
	parseRfidCardsV2,
	phaseFlagsFromV2,
	retryApiV2Unfiltered,
	shouldFallbackApiV2ToV1,
	statusV1FromV2,
} from "./lib/chargeManagerUtils";
import { DIAGNOSTIC_V2_KEYS, diagnosticDatapoints } from "./lib/datapoints";

describe("single API V2 polling on gen 3+ wallboxes", () => {
	// Realistic go-e Gemini / HOMEfix V3 API V2 response (firmware 56.x - 59.x with `cards`)
	const gen3StatusFw59: Record<string, unknown> = {
		alw: true,
		frc: 2,
		modelStatus: 3,
		mptwt: 300000,
		acu: 16,
		eto: 1234560, // Wh -> 12345.6 * 0.1 kWh -> 1234.56 kWh
		amp: 11,
		rbc: 14,
		rbt: 7200000, // 2 h
		car: 2,
		pha: [true, true, true, true, true, true],
		fwv: "59.4",
		nrg: [231.4, 230.8, 232.1, 1.2, 10.8, 10.9, 10.7, 2499.1, 2515.7, 2483.5, 0, 7498.3, 99, 99, 99, 0],
		psm: 2,
		typ: "go-eCharger_V3",
		fhz: 50.01,
		trx: 1,
		ast: 1,
		ama: 16,
		cbl: 20,
		mca: 6,
		err: 0,
		tma: [32.4, 34.1],
		cus: 3,
		rssi: -62,
		wst: 3,
		sse: "123456",
		cards: [
			{ name: "Family", energy: 45200, cardId: true },
			{ name: "Guest", energy: 0, cardId: false },
		],
	};

	// Realistic go-e Gemini firmware 60.x API V2 response (`c<i>n/e/i`, `acs`, `cll` instead of `ast`/`cbl`/`cards`)
	const gen3StatusFw60: Record<string, unknown> = {
		alw: false,
		frc: 1,
		modelStatus: 4,
		mptwt: 600000,
		eto: 500000,
		amp: 6,
		rbc: 3,
		rbt: 3600000,
		car: 3,
		pha: [false, false, false, true, true, true],
		fwv: "60.6",
		nrg: [230.0, 230.0, 230.0, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
		psm: 1,
		typ: "go-eCharger_V4",
		fhz: 50.0,
		trx: null,
		acs: 1,
		ama: 16,
		cll: { cableCurrentLimit: 32 },
		mca: 6,
		err: 0,
		tma: [28.0],
		cus: 1,
		rssi: -55,
		wst: 3,
		sse: "654321",
		c0n: "Main",
		c0e: 12500,
		c0i: true,
	};

	describe("API V2 status filter and URL", () => {
		it("includes every V1-equivalent, V2-extra, RFID, and diagnostic key with no duplicates", () => {
			for (const key of [
				"alw",
				"frc",
				"modelStatus",
				"mptwt",
				"acu",
				"eto",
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
			]) {
				assert.ok(API_V2_STATUS_KEYS.includes(key), `missing status key: ${key}`);
			}
			for (const key of DIAGNOSTIC_V2_KEYS) {
				assert.ok(API_V2_FILTER_KEYS.includes(key), `missing diagnostic key: ${key}`);
			}
			for (const key of ["wst", "sse", "err", "tma", "cus", "rssi"]) {
				assert.ok(DIAGNOSTIC_V2_KEYS.includes(key), `missing diagnostic key in DIAGNOSTIC_V2_KEYS: ${key}`);
			}
			for (const key of RFID_V2_FILTER_KEYS) {
				assert.ok(API_V2_FILTER_KEYS.includes(key), `missing RFID key: ${key}`);
			}
			assert.equal(new Set(API_V2_FILTER_KEYS).size, API_V2_FILTER_KEYS.length, "no duplicate filter keys");
		});

		it("builds filtered and unfiltered API V2 URLs cleanly", () => {
			const filtered = apiV2StatusUrl("192.0.2.10", false);
			assert.equal(filtered, `http://192.0.2.10/api/status?filter=${API_V2_FILTER_KEYS.join(",")}`);
			assert.equal(apiV2StatusUrl("192.0.2.10", true), "http://192.0.2.10/api/status");
			// CORE/PRO API V2 only URL remains separate and omits ast/cbl/cards/wst/sse
			assert.notEqual(apiV2OnlyStatusUrl("192.0.2.10", false), filtered);
			assert.ok(!API_V2_ONLY_FILTER_KEYS.includes("wst"));
			assert.ok(!API_V2_ONLY_FILTER_KEYS.includes("sse"));
		});
	});

	describe("statusV1FromV2 + normalizeStatusV2 + diagnosticDatapoints completeness", () => {
		it("derives the complete V1 view, RFID cards, and diagnostics from a single fw 59.x V2 payload", () => {
			const normalized = normalizeStatusV2(gen3StatusFw59);
			const v1 = statusV1FromV2(normalized);

			assert.equal(v1.rbc, 14);
			assert.equal(v1.rbt, 7200000);
			assert.equal(v1.car, "2");
			assert.equal(v1.amp, 11);
			assert.equal(v1.amx, 11);
			assert.equal(v1.alw, "1");
			assert.equal(v1.pha, 0b111111);
			assert.equal(v1.eto, 12345.6);
			assert.equal(v1.fwv, "59.4");
			assert.equal(v1.ast, 1);
			assert.equal(v1.ama, 16);
			assert.equal(v1.cbl, 20);
			// nrg converted to V1 units: currents in 0.1 A, phase powers in 0.1 kW, total power in 0.01 kW
			assert.equal(v1.nrg[4], 108);
			assert.equal(v1.nrg[11], 750);

			// RFID cards parsed from V2 `cards`
			const cards = parseRfidCardsV2(normalized);
			assert.deepEqual(cards, [{ cardNumber: 1, name: "Family", energyKWh: 45.2 }]);

			// Diagnostic datapoints from V2 (phaseDetails: true, includeError: true) cover all V1+V2 diagnostics including wst & sse
			const v2Diagnostics = diagnosticDatapoints(normalized, {
				api: "v2",
				phaseFlags: phaseFlagsFromV2(normalized.pha),
				phaseDetails: true,
				includeError: true,
			});
			const byId = new Map(v2Diagnostics.map(d => [d.id, d.value]));
			assert.equal(byId.get("info.temperature1"), 32.4);
			assert.equal(byId.get("info.temperature2"), 34.1);
			assert.equal(byId.get("info.errorCode"), 0);
			assert.equal(byId.get("info.modelStatus"), 3);
			assert.equal(byId.get("Power.VoltageN"), 1.2);
			assert.equal(byId.get("Power.CurrentL1"), 10.8);
			assert.equal(byId.get("Power.PowerL1"), 2499);
			assert.equal(byId.get("info.cableCurrentLimit"), 20);
			assert.equal(byId.get("info.cableLockState"), 3);
			assert.equal(byId.get("info.wifiState"), 3);
			assert.equal(byId.get("info.wifiSignal"), -62);
			assert.equal(byId.get("info.serialNumber"), "123456");

			// V1 diagnostics pass on converted statusV1FromV2 has phaseDetails: false & includeError: false (no duplicate/bogus writes)
			const v1Diagnostics = diagnosticDatapoints(v1 as unknown as Record<string, unknown>, {
				api: "v1",
				phaseFlags: v1.pha,
				phaseDetails: false,
				includeError: false,
			});
			assert.ok(!v1Diagnostics.some(d => d.id.startsWith("Power.CurrentL")), "no duplicate phase currents from V1 pass");
			assert.ok(!v1Diagnostics.some(d => d.id === "info.errorCode"), "no V1 error code on gen 3+");
		});

		it("handles fw 60.x acs/cll/c<i>n fallbacks through normalizeStatusV2", () => {
			const normalized = normalizeStatusV2(gen3StatusFw60);
			const v1 = statusV1FromV2(normalized);

			assert.equal(v1.alw, "0");
			assert.equal(v1.car, "3");
			assert.equal(v1.ast, 1, "ast derived from acs");
			assert.equal(v1.cbl, 32, "cbl derived from cll.cableCurrentLimit");
			assert.equal(v1.pha, 0b111000);
			assert.deepEqual(parseRfidCardsV2(normalized), [{ cardNumber: 1, name: "Main", energyKWh: 12.5 }]);

			const diag = diagnosticDatapoints(normalized, {
				api: "v2",
				phaseFlags: phaseFlagsFromV2(normalized.pha),
				phaseDetails: true,
				includeError: true,
			});
			const byId = new Map(diag.map(d => [d.id, d.value]));
			assert.equal(byId.get("info.cableCurrentLimit"), 32);
			assert.equal(byId.get("info.wifiState"), 3);
			assert.equal(byId.get("info.serialNumber"), "654321");
		});
	});

	describe("fallback and retry rules", () => {
		const httpError = (status?: number): unknown =>
			Object.assign(new Error("Request failed"), { isAxiosError: true, response: status ? { status, data: "" } : undefined });

		it("falls back from API V2 to API V1 only on HTTP 404, 401, or 403", () => {
			assert.equal(shouldFallbackApiV2ToV1(httpError(404)), true, "HTTP API v2 disabled in app");
			assert.equal(shouldFallbackApiV2ToV1(httpError(401)), true, "HTTP API v2 requires auth");
			assert.equal(shouldFallbackApiV2ToV1(httpError(403)), true, "HTTP API v2 forbidden");
			assert.equal(shouldFallbackApiV2ToV1(httpError(400)), false, "HTTP 400 is retried unfiltered");
			assert.equal(shouldFallbackApiV2ToV1(httpError(500)), false, "server error");
			assert.equal(shouldFallbackApiV2ToV1(httpError()), false, "network timeout / EHOSTUNREACH does not double-poll V1");
			assert.equal(shouldFallbackApiV2ToV1(new SyntaxError("Unexpected token")), false, "parse error");
		});

		it("retries filtered HTTP 400 once without filter", () => {
			assert.equal(retryApiV2Unfiltered(httpError(400), false), true);
			assert.equal(retryApiV2Unfiltered(httpError(400), true), false);
		});
	});

	describe("main.ts single-V2 polling wiring", () => {
		const mainSource = readFileSync(join(__dirname, "main.ts"), "utf8");

		it("sets HardwareMin3 when detectApiMode finds both API V1 and API V2", () => {
			const detect = mainSource.slice(mainSource.indexOf("private async detectApiMode"), mainSource.indexOf("async Read_ChargerAPIV2Only"));
			assert.ok(detect.includes("info.HardwareMin3 = true;"), "detectApiMode marks gen 3+ when V2 + V1 both respond");
		});

		it("uses Read_ChargerAPIV2Primary without calling Read_ChargerAPIV1 when HardwareMin3 is true", () => {
			const readChargerFn = mainSource.slice(mainSource.indexOf("private async readCharger"), mainSource.indexOf("async Switch_3Phases"));
			assert.ok(readChargerFn.includes("if (info.HardwareMin3) {"), "branches on HardwareMin3 before V1");
			assert.ok(readChargerFn.includes("await this.Read_ChargerAPIV2Primary(iWB)"), "polls V2 once as primary");
			assert.ok(
				/if \(!v2Ok && !info\.HardwareMin3\) \{\s*await this\.Read_ChargerAPIV1\(iWB\);\s*\}\s*return;/.test(readChargerFn),
				"falls back to V1 only when HardwareMin3 was cleared, then returns without double polling",
			);
			// Gen 1/2 / V2-disabled path: calls V1 only when already online, probes V2 only on wasOnline === false
			assert.ok(readChargerFn.includes("if (wasOnline === false) {"), "probes V2 only when recovering from offline");
		});

		it("Read_ChargerAPIV2Primary parses both V1-shaped and V2 status from one response and handles fallback", () => {
			const primaryFn = mainSource.slice(mainSource.indexOf("async Read_ChargerAPIV2Primary"), mainSource.indexOf("private async readCharger"));
			assert.ok(primaryFn.includes("apiV2StatusUrl(ipAddress, info.ApiV2Unfiltered)"), "uses apiV2StatusUrl");
			assert.ok(primaryFn.includes("retryApiV2Unfiltered(error, info.ApiV2Unfiltered)"), "retries HTTP 400 unfiltered");
			assert.ok(primaryFn.includes("await this.ParseStatusAPIV1(statusV1FromV2(status), iWB)"), "feeds V1 parser from V2 status");
			assert.ok(primaryFn.includes("await this.ParseStatusAPIV2("), "feeds V2 parser from same response");
			assert.ok(primaryFn.includes("if (shouldFallbackApiV2ToV1(error))"), "checks V1 fallback condition");
			assert.ok(primaryFn.includes("info.HardwareMin3 = false;"), "clears HardwareMin3 on V1 fallback");
		});
	});
});
