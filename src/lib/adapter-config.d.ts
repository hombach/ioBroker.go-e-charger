// This file extends the AdapterConfig type from "@types/iobroker"

// Augment the globally declared type ioBroker.AdapterConfig
declare global {
	namespace ioBroker {
		interface AdapterConfig {
			cycleTime: number;
			stateHomeBatSoc: string;
			stateHomeSolarPower: string;
			stateHomePowerConsumption: string;
			solarPowerNegate: boolean;
			homePowerConsumptionNegate: boolean;
			subtractSelfConsumption: boolean;
			gridMode: "pvAndConsumption" | "gridMeter";
			stateGridPower: string;
			gridPowerNegate: boolean;
			gridPowerAckOnly: boolean;
			gridPowerMaxAgeSeconds: number;
			supplyLimitEnabled: boolean;
			supplyLimitImportThreshold: number;
			supplyLimitImportMinutes: number;
			supplyLimitRelaxRate: number;
			chargeManagerReservePower: number;
			chargeManagerMaxBatteryBonus: number;
			chargeManagerMinCurrent: number;
			learnChargePower: boolean;
			maxChargeCurrent: number;
			maxAmpTotal: number;
			batteryMode: "disabled" | "minimumSoc" | "priority";
			batterySocHysteresis: number;
			batterySocMaxAgeSeconds: number;
			wallBoxList: [
				{
					chargerName: string;
					ipAddress: string;
					readOnlyMode: boolean;
					maxAmp: number;
					minAmp: number;
					autoPhaseSwitch: boolean;
					stopWhenCarIdle?: boolean;
					startTransactionWithoutRfid?: boolean;
				},
			];
		}
	}
}

// this is required so the above AdapterConfig is found by TypeScript / type checking
export {};
