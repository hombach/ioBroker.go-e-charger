"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DatapointWriter = exports.MODEL_STATUS_TEXT = exports.LIVE_DIAGNOSTIC_STATES = exports.DIAGNOSTIC_V2_ONLY_KEYS = exports.DIAGNOSTIC_V2_KEYS = exports.MAX_TEMPERATURE_SENSORS = void 0;
exports.numberOf = numberOf;
exports.sessionEnergyKWh = sessionEnergyKWh;
exports.temperatureDatapoints = temperatureDatapoints;
exports.errorDatapoints = errorDatapoints;
exports.modelStatusDatapoints = modelStatusDatapoints;
exports.phaseDatapoints = phaseDatapoints;
exports.diagnosticDatapoints = diagnosticDatapoints;
exports.MAX_TEMPERATURE_SENSORS = 8;
exports.DIAGNOSTIC_V2_KEYS = ["err", "tma", "cus", "rssi", "wst", "sse"];
exports.DIAGNOSTIC_V2_ONLY_KEYS = ["err"];
exports.LIVE_DIAGNOSTIC_STATES = [
    ...[1, 2, 3].flatMap(phase => [`Power.CurrentL${phase}`, `Power.PowerL${phase}`, `Power.PowerFactorL${phase}`]),
    "Power.VoltageN",
    ...Array.from({ length: exports.MAX_TEMPERATURE_SENSORS }, (_, index) => `info.temperature${index + 1}`),
    "info.temperatureController",
    "info.errorCode",
    "info.errorCodeString",
    "info.modelStatus",
    "info.modelStatusString",
    "info.wifiState",
    "info.wifiSignal",
    "info.cableLockState",
];
const ERROR_TEXT_V2 = {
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
const ERROR_TEXT_V1 = {
    0: "No error",
    1: "RCCB (residual current device)",
    3: "Phase disturbance",
    8: "No ground (earthing detection)",
};
exports.MODEL_STATUS_TEXT = {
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
const WIFI_STATE_TEXT = {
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
const CABLE_LOCK_TEXT = {
    0: "Unknown",
    1: "Unlocked",
    2: "Unlock failed",
    3: "Locked",
    4: "Lock failed",
    5: "Lock/unlock power-out",
};
function statesOf(texts) {
    return Object.fromEntries(Object.entries(texts));
}
function numberOf(raw) {
    const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}
const round = (value, decimals) => {
    const factor = 10 ** decimals;
    return Math.round(value * factor) / factor;
};
function sessionEnergyKWh(status, api) {
    const raw = numberOf(api === "v1" ? status.dws : status.wh);
    if (raw === null || raw < 0) {
        return null;
    }
    return round(raw / (api === "v1" ? 360000 : 1000), 3);
}
function temperatureDatapoints(tma) {
    if (!Array.isArray(tma)) {
        return [];
    }
    const points = [];
    tma.slice(0, exports.MAX_TEMPERATURE_SENSORS).forEach((raw, index) => {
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
function errorDatapoints(err, api) {
    const code = (value) => ({
        id: "info.errorCode",
        type: "number",
        role: "value",
        desc: "Error code of the charger, 0 = no error (API V2 codes; chargers with API V1 only: 1 = RCCB, 3 = phase, 8 = no ground, other = internal)",
        value,
    });
    const text = (value) => ({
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
function modelStatusDatapoints(modelStatus) {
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
            states: statesOf(exports.MODEL_STATUS_TEXT),
            value: number,
        },
        {
            id: "info.modelStatusString",
            type: "string",
            role: "text",
            desc: "Charger's own reason why it charges or not (modelStatus) as text",
            value: exports.MODEL_STATUS_TEXT[number] ?? `Unknown model status (${number})`,
        },
    ];
}
function phaseDatapoints(nrg, phaseFlags, api) {
    if (!Array.isArray(nrg)) {
        return [];
    }
    const at = (index) => numberOf(nrg[index]);
    const l1Voltage = at(0);
    const neutralVoltage = at(3);
    const swapped = Number.isInteger(phaseFlags) && Math.floor(phaseFlags / 8) === 1 && l1Voltage !== null && neutralVoltage !== null && neutralVoltage > l1Voltage;
    const points = [];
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
function diagnosticDatapoints(status, options) {
    const points = [...temperatureDatapoints(status.tma)];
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
class DatapointWriter {
    target;
    objectsReady = new Set();
    lastValues = new Map();
    constructor(target) {
        this.target = target;
    }
    async write(basePath, datapoints) {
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
    forget(id) {
        this.lastValues.delete(id);
    }
}
exports.DatapointWriter = DatapointWriter;
//# sourceMappingURL=datapoints.js.map