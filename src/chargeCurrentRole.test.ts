import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("Wallbox_<n>.Power.ChargeCurrent role", () => {
	const mainSource = readFileSync(join(__dirname, "main.ts"), "utf8");
	const powerWrites = [...mainSource.matchAll(/checkAndSetValueNumber\(\s*`\$\{basePath\}\.Power\.ChargeCurrent`,[\s\S]*?\);/g)].map(match => match[0]);
	const settingsWrites = [...mainSource.matchAll(/checkAndSetValueNumber\(\s*`Wallbox_\$\{iWB\}\.Settings\.ChargeCurrent`,[\s\S]*?\);/g)].map(
		match => match[0],
	);

	it("creates the read-only Power.ChargeCurrent with the read-only role value.current at every creation site", () => {
		assert.equal(powerWrites.length, 2, "status read and current write both publish Power.ChargeCurrent");
		for (const call of powerWrites) {
			assert.ok(call.includes('"value.current"'), call);
			assert.ok(!call.includes('"level.current"'), call);
		}
	});

	it("keeps the writable Settings.ChargeCurrent as level.current", () => {
		assert.equal(settingsWrites.length, 2, "startup and limit refresh both define Settings.ChargeCurrent");
		for (const call of settingsWrites) {
			assert.ok(call.includes('"level.current"'), call);
		}
	});

	it("corrects the role of an existing Power.ChargeCurrent once at startup without creating it", () => {
		const startup = mainSource.slice(
			mainSource.indexOf("checkAndSetChannel(`Wallbox_${iWB}.Power`"),
			mainSource.indexOf("checkAndSetChannel(`Wallbox_${iWB}.Settings`"),
		);
		assert.ok(startup.includes("const powerChargeCurrent = await this.getObjectAsync(powerChargeCurrentId);"));
		assert.ok(startup.includes('powerChargeCurrent.common.role !== "value.current"'));
		assert.ok(startup.includes('await this.extendObject(powerChargeCurrentId, { common: { role: "value.current" } });'));
		assert.ok(startup.includes("if (powerChargeCurrent?.common &&"), "only an existing state is updated");
	});
});
