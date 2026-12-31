"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PHASE_SWITCH_MODE_CHARGER_AUTO = exports.API_V1_STATUS_KEYS = exports.MODEL_STATUS_ACCESS_CONTROL_WAIT = exports.API_DETECT_RETRY_CYCLES = exports.API_V2_FILTER_KEYS = exports.API_V2_STATUS_KEYS = exports.API_V2_ONLY_FILTER_KEYS = exports.RFID_V2_CARD_SLOT_KEYS = exports.API_V2_ONLY_STATUS_KEYS = exports.API_V2_PROBE_KEYS = exports.RFID_V2_FILTER_KEYS = exports.RFID_CARD_SLOTS = exports.LIVE_WALLBOX_STATES = exports.DEMAND_HEADROOM = exports.RECLAIM_DELAY_CYCLES = exports.DEMAND_DEADBAND = exports.MAX_AMP_TOTAL = exports.RELEASE_RETRY_INTERVAL = exports.RELEASE_RETRY_LIMIT = exports.CAR_STATE_FINISHED = exports.PHASE_MODE_AUTO = exports.FORCE_STATE_ON = exports.FORCE_STATE_OFF = exports.FORCE_STATE_NEUTRAL = exports.LEARN_CHARGE_POWER_NEAR_A = exports.LEARN_CHARGE_POWER_TAPER_SHARE = exports.LEARN_CHARGE_POWER_WEIGHT = exports.IDLE_CHARGE_POWER = exports.IDLE_RELEASE_DELAY_MS = exports.DEFAULT_PHASE_TOGGLE_WAIT_MS = exports.SUPPLY_LIMIT_IMPORT_CYCLES = exports.SUPPLY_LIMIT_RANGES = exports.DEFAULT_SUPPLY_LIMIT_RELAX_RATE = exports.DEFAULT_SUPPLY_LIMIT_IMPORT_MINUTES = exports.DEFAULT_SUPPLY_LIMIT_IMPORT_THRESHOLD = exports.CURRENT_DEADBAND = exports.PHASE_SWITCH_HYSTERESIS = exports.PHASE_SWITCH_DOWN_DELAY_MS = exports.PHASE_SWITCH_UP_DELAY_MS = exports.PHASE_SWITCH_DELAY_CYCLES = exports.PHASE_VOLTAGE = exports.DEFAULT_MAXIMUM_BATTERY_BONUS = exports.DEFAULT_RESERVE_POWER = exports.SHUTDOWN_DELAY_CYCLES = exports.START_CHARGE_CURRENT = exports.MAX_CHARGE_CURRENT = exports.MIN_CHARGE_CURRENT = void 0;
exports.resolveWallboxCurrentLimits = resolveWallboxCurrentLimits;
exports.evaluateBatteryAvailability = evaluateBatteryAvailability;
exports.calculateAvailableSurplusPower = calculateAvailableSurplusPower;
exports.isSupplyLimited = isSupplyLimited;
exports.calculateOptimalChargeCurrent = calculateOptimalChargeCurrent;
exports.resolveStartChargeCurrent = resolveStartChargeCurrent;
exports.describeHold = describeHold;
exports.stepChargeCurrent = stepChargeCurrent;
exports.updateShutdownDelay = updateShutdownDelay;
exports.decideChargeManager = decideChargeManager;
exports.updateSupplyLimit = updateSupplyLimit;
exports.supplyLimitReleasePower = supplyLimitReleasePower;
exports.decideChargeManagerFleet = decideChargeManagerFleet;
exports.decidePhaseSwitch = decidePhaseSwitch;
exports.chargerPauseMs = chargerPauseMs;
exports.phaseSwitchStartsWait = phaseSwitchStartsWait;
exports.decideIdleRelease = decideIdleRelease;
exports.decideChargeNowEnd = decideChargeNowEnd;
exports.chargePowerFromStatusV1 = chargePowerFromStatusV1;
exports.learnChargePower = learnChargePower;
exports.chargePowerAt = chargePowerAt;
exports.trackChargePower = trackChargePower;
exports.withdrawReleaseWithModesOff = withdrawReleaseWithModesOff;
exports.seedChargeManagerState = seedChargeManagerState;
exports.releaseReadback = releaseReadback;
exports.enforceOffState = enforceOffState;
exports.planningPhases = planningPhases;
exports.mayWritePhaseSwitch = mayWritePhaseSwitch;
exports.phaseSwitchDwellCycles = phaseSwitchDwellCycles;
exports.carryCurrentOverPhaseSwitch = carryCurrentOverPhaseSwitch;
exports.decisionAfterPhaseSwitch = decisionAfterPhaseSwitch;
exports.phaseModeToSend = phaseModeToSend;
exports.resolvePhaseModeWrite = resolvePhaseModeWrite;
exports.autoPhaseSupported = autoPhaseSupported;
exports.phaseModeOf = phaseModeOf;
exports.isVehiclePluggedIn = isVehiclePluggedIn;
exports.isVehicleDisconnected = isVehicleDisconnected;
exports.gridFrequencyFromStatus = gridFrequencyFromStatus;
exports.phaseVoltagesFromNrg = phaseVoltagesFromNrg;
exports.updateReleaseRejects = updateReleaseRejects;
exports.holdRejectedRelease = holdRejectedRelease;
exports.dropUnchangedChargerCommands = dropUnchangedChargerCommands;
exports.requestedAllowAfter = requestedAllowAfter;
exports.buildChargerCommands = buildChargerCommands;
exports.validateMaxAmpTotal = validateMaxAmpTotal;
exports.limitTotalCurrent = limitTotalCurrent;
exports.effectiveCurrentDemand = effectiveCurrentDemand;
exports.parseWallboxIndex = parseWallboxIndex;
exports.isConnectionError = isConnectionError;
exports.connectionTransition = connectionTransition;
exports.wallboxLabel = wallboxLabel;
exports.resolveGridInputMode = resolveGridInputMode;
exports.acceptGridMeterState = acceptGridMeterState;
exports.evaluateGridMeterReading = evaluateGridMeterReading;
exports.surplusInputsFromGridMeter = surplusInputsFromGridMeter;
exports.negatePowerValue = negatePowerValue;
exports.parseRfidCardsV1 = parseRfidCardsV1;
exports.parseRfidCardsV2 = parseRfidCardsV2;
exports.rfidCardsFromV1 = rfidCardsFromV1;
exports.apiV2StatusUrl = apiV2StatusUrl;
exports.apiV2OnlyStatusUrl = apiV2OnlyStatusUrl;
exports.shouldFallbackApiV2ToV1 = shouldFallbackApiV2ToV1;
exports.retryApiV2Unfiltered = retryApiV2Unfiltered;
exports.normalizeStatusV2 = normalizeStatusV2;
exports.phaseFlagsFromV2 = phaseFlagsFromV2;
exports.nrgV1FromV2 = nrgV1FromV2;
exports.statusV1FromV2 = statusV1FromV2;
exports.apiV2WriteFor = apiV2WriteFor;
exports.apiV2WriteRejection = apiV2WriteRejection;
exports.httpStatusOf = httpStatusOf;
exports.describeApiHttpError = describeApiHttpError;
exports.waitsForAuthorization = waitsForAuthorization;
exports.apiV2AuthorizeWrite = apiV2AuthorizeWrite;
exports.apiV2ErrorRejection = apiV2ErrorRejection;
exports.isStatusV1Answer = isStatusV1Answer;
exports.phasesInUse = phasesInUse;
exports.activePhasesFromFlags = activePhasesFromFlags;
exports.enabledPhasesState = enabledPhasesState;
exports.phaseAutoOverrideNotice = phaseAutoOverrideNotice;
const datapoints_1 = require("./datapoints");
exports.MIN_CHARGE_CURRENT = 6;
exports.MAX_CHARGE_CURRENT = 32;
exports.START_CHARGE_CURRENT = 10;
exports.SHUTDOWN_DELAY_CYCLES = 12;
exports.DEFAULT_RESERVE_POWER = 100;
exports.DEFAULT_MAXIMUM_BATTERY_BONUS = 2000;
exports.PHASE_VOLTAGE = 230;
exports.PHASE_SWITCH_DELAY_CYCLES = 12;
exports.PHASE_SWITCH_UP_DELAY_MS = 60 * 1000;
exports.PHASE_SWITCH_DOWN_DELAY_MS = 3 * 60 * 1000;
exports.PHASE_SWITCH_HYSTERESIS = 1.25;
function resolveWallboxCurrentLimits(input) {
    const isUsable = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
    const installationMax = Number.isFinite(input.installationMaxCurrent) && input.installationMaxCurrent > 0 ? Math.floor(input.installationMaxCurrent) : exports.MAX_CHARGE_CURRENT;
    const maxCandidates = [installationMax];
    if (isUsable(input.configuredMaxCurrent)) {
        maxCandidates.push(Math.floor(input.configuredMaxCurrent));
    }
    if (isUsable(input.hardwareMaxCurrent)) {
        maxCandidates.push(Math.floor(input.hardwareMaxCurrent));
    }
    const maxCurrent = Math.min(exports.MAX_CHARGE_CURRENT, Math.max(exports.MIN_CHARGE_CURRENT, Math.min(...maxCandidates)));
    const minCandidates = [exports.MIN_CHARGE_CURRENT];
    if (isUsable(input.configuredMinCurrent)) {
        minCandidates.push(Math.floor(input.configuredMinCurrent));
    }
    if (isUsable(input.hardwareMinCurrent)) {
        minCandidates.push(Math.floor(input.hardwareMinCurrent));
    }
    const minCurrent = Math.min(maxCurrent, Math.max(...minCandidates));
    return { minCurrent, maxCurrent };
}
function evaluateBatteryAvailability(input) {
    if (input.mode === "disabled") {
        return { ready: true, reason: "disabled", batterySoc: null };
    }
    if (typeof input.batterySoc !== "number" ||
        !Number.isFinite(input.batterySoc) ||
        input.batterySoc < 0 ||
        input.batterySoc > 100 ||
        typeof input.minimumBatterySoc !== "number" ||
        !Number.isFinite(input.minimumBatterySoc) ||
        input.minimumBatterySoc < 0 ||
        input.minimumBatterySoc > 100) {
        return { ready: false, reason: "invalid", batterySoc: null };
    }
    if (input.maximumAgeSeconds > 0 &&
        (input.batterySocAgeMs === null ||
            !Number.isFinite(input.batterySocAgeMs) ||
            input.batterySocAgeMs < 0 ||
            input.batterySocAgeMs > input.maximumAgeSeconds * 1000)) {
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
function calculateAvailableSurplusPower(input) {
    const numericInputs = [input.solarPower, input.houseConsumption, input.chargerPower, input.reservePower, input.maximumBatteryBonus];
    if (!numericInputs.every(value => Number.isFinite(value)) || input.reservePower < 0 || input.maximumBatteryBonus < 0) {
        return null;
    }
    if (input.batteryMode !== "disabled" &&
        (input.batterySoc === null ||
            !Number.isFinite(input.batterySoc) ||
            input.batterySoc < 0 ||
            input.batterySoc > 100 ||
            !Number.isFinite(input.minBatterySoc) ||
            input.minBatterySoc < 0 ||
            input.minBatterySoc > 100)) {
        return null;
    }
    const batteryOffset = input.batteryMode === "priority" && input.batterySoc !== null && input.minBatterySoc < 100
        ? Math.max(0, (input.maximumBatteryBonus / (100 - input.minBatterySoc)) * (input.batterySoc - input.minBatterySoc))
        : 0;
    const surplus = input.solarPower - input.houseConsumption + (input.subtractChargerPower ? input.chargerPower : 0) - input.reservePower + batteryOffset;
    if (typeof input.supplyLimit !== "number" || !Number.isFinite(input.supplyLimit)) {
        return surplus;
    }
    const otherLoad = input.subtractChargerPower ? input.houseConsumption - input.chargerPower : input.houseConsumption;
    return Math.min(surplus, input.supplyLimit - otherLoad - input.reservePower);
}
function isSupplyLimited(input) {
    const limited = calculateAvailableSurplusPower(input);
    const unlimited = calculateAvailableSurplusPower({ ...input, supplyLimit: null });
    return limited !== null && unlimited !== null && limited < unlimited;
}
function calculateOptimalChargeCurrent(input) {
    if (!Number.isFinite(input.phases) ||
        !Number.isFinite(input.maximumChargeCurrent) ||
        (input.phases !== 1 && input.phases !== 3) ||
        !Number.isInteger(input.maximumChargeCurrent) ||
        input.maximumChargeCurrent < exports.MIN_CHARGE_CURRENT ||
        input.maximumChargeCurrent > exports.MAX_CHARGE_CURRENT) {
        return null;
    }
    const availablePower = calculateAvailableSurplusPower(input);
    if (availablePower === null) {
        return null;
    }
    const calculatedCurrent = Math.floor(availablePower / exports.PHASE_VOLTAGE / input.phases);
    if (!input.learnedPower?.[input.phases]) {
        return Math.max(0, Math.min(calculatedCurrent, input.maximumChargeCurrent));
    }
    for (let amps = input.maximumChargeCurrent; amps >= exports.MIN_CHARGE_CURRENT; amps--) {
        if (chargePowerAt(amps, input.phases, input.learnedPower) <= availablePower) {
            return amps;
        }
    }
    return Math.max(0, Math.min(calculatedCurrent, exports.MIN_CHARGE_CURRENT - 1));
}
function resolveStartChargeCurrent(minimum, maximum) {
    return Math.min(Math.max(exports.START_CHARGE_CURRENT, minimum), maximum);
}
function describeHold(optimalCurrent, minimumCurrent, released) {
    if (!Number.isFinite(optimalCurrent) || !Number.isFinite(minimumCurrent) || optimalCurrent < minimumCurrent) {
        return "not-enough";
    }
    return released ? "charging" : "ramping";
}
exports.CURRENT_DEADBAND = 2;
function stepChargeCurrent(current, target, maximum = exports.MAX_CHARGE_CURRENT, minimum = exports.MIN_CHARGE_CURRENT, followDown = false, followUp = false) {
    const safeMaximum = Number.isInteger(maximum) && maximum >= exports.MIN_CHARGE_CURRENT && maximum <= exports.MAX_CHARGE_CURRENT ? maximum : exports.MAX_CHARGE_CURRENT;
    const safeMinimum = Number.isInteger(minimum) && minimum >= exports.MIN_CHARGE_CURRENT && minimum <= safeMaximum ? minimum : exports.MIN_CHARGE_CURRENT;
    const safeCurrent = Number.isFinite(current) ? Math.max(0, Math.min(Math.trunc(current), safeMaximum)) : 0;
    const safeTarget = Number.isFinite(target) ? Math.max(0, Math.min(Math.trunc(target), safeMaximum)) : 0;
    const gap = safeTarget - safeCurrent;
    if (gap === 0) {
        return safeCurrent;
    }
    const start = resolveStartChargeCurrent(safeMinimum, safeMaximum);
    const reachesStart = safeCurrent < start && safeTarget >= start;
    const atRangeEnd = safeTarget <= safeMinimum || safeTarget === safeMaximum || reachesStart;
    if (atRangeEnd || Math.abs(gap) >= exports.CURRENT_DEADBAND || (followDown && gap < 0) || (followUp && gap > 0)) {
        return safeCurrent + Math.sign(gap);
    }
    return safeCurrent;
}
function updateShutdownDelay(current, minimum, previousDelay) {
    if (!Number.isFinite(current) || !Number.isFinite(minimum) || current >= minimum) {
        return 0;
    }
    const safePreviousDelay = Number.isFinite(previousDelay) ? Math.max(0, Math.trunc(previousDelay)) : 0;
    return safePreviousDelay + 1;
}
function decideChargeManager(input) {
    const optimalCurrent = calculateOptimalChargeCurrent(input);
    if (optimalCurrent === null ||
        !Number.isInteger(input.minimumChargeCurrent) ||
        input.minimumChargeCurrent < exports.MIN_CHARGE_CURRENT ||
        input.minimumChargeCurrent > input.maximumChargeCurrent) {
        return {
            action: "disable",
            reason: "invalid-input",
            optimalCurrent: null,
            nextState: { currentAmp: 0, shutdownDelay: 0 },
        };
    }
    const supplyLimited = isSupplyLimited(input);
    const tagged = (decision) => (supplyLimited ? { ...decision, supplyLimited: true } : decision);
    const nextStepMeasured = Number.isFinite(input.learnedPower?.[input.phases]?.[input.state.currentAmp + 1]);
    const currentAmp = stepChargeCurrent(input.state.currentAmp, optimalCurrent, input.maximumChargeCurrent, input.minimumChargeCurrent, supplyLimited, nextStepMeasured);
    const startChargeCurrent = resolveStartChargeCurrent(input.minimumChargeCurrent, input.maximumChargeCurrent);
    const isRampingToRaisedMinimum = input.minimumChargeCurrent > exports.START_CHARGE_CURRENT && optimalCurrent >= input.minimumChargeCurrent && currentAmp < input.minimumChargeCurrent;
    let shutdownDelay = isRampingToRaisedMinimum ? 0 : updateShutdownDelay(currentAmp, input.minimumChargeCurrent, input.state.shutdownDelay);
    if (currentAmp >= (input.released === true ? input.minimumChargeCurrent : startChargeCurrent)) {
        return tagged({
            action: "enable",
            reason: "charging-current",
            optimalCurrent,
            nextState: { currentAmp, shutdownDelay },
        });
    }
    if (currentAmp < input.minimumChargeCurrent) {
        if (shutdownDelay > exports.SHUTDOWN_DELAY_CYCLES) {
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
exports.DEFAULT_SUPPLY_LIMIT_IMPORT_THRESHOLD = 150;
exports.DEFAULT_SUPPLY_LIMIT_IMPORT_MINUTES = 2;
exports.DEFAULT_SUPPLY_LIMIT_RELAX_RATE = 250;
exports.SUPPLY_LIMIT_RANGES = {
    importThreshold: [50, 2000],
    importMinutes: [0, 30],
    relaxRate: [10, 5000],
};
exports.SUPPLY_LIMIT_IMPORT_CYCLES = 2;
function updateSupplyLimit(previous, input) {
    const gridImport = typeof input.gridImport === "number" && Number.isFinite(input.gridImport) ? input.gridImport : null;
    const measured = Number.isFinite(input.houseConsumption) && Number.isFinite(input.chargerPower);
    const totalDraw = input.subtractChargerPower ? input.houseConsumption : input.houseConsumption + input.chargerPower;
    const importing = measured && gridImport !== null && gridImport > input.importThreshold && input.chargerPower > 0;
    const previousCycles = Number.isFinite(previous.importCycles) ? Math.max(0, Math.trunc(previous.importCycles)) : 0;
    const importCycles = importing ? previousCycles + 1 : 0;
    const cycleTimeMs = Number.isFinite(input.cycleTimeMs) && input.cycleTimeMs > 0 ? input.cycleTimeMs : 0;
    const neededCycles = previous.limit === null && cycleTimeMs > 0
        ? Math.max(exports.SUPPLY_LIMIT_IMPORT_CYCLES, Math.ceil((input.importMinutes * 60000) / cycleTimeMs))
        : exports.SUPPLY_LIMIT_IMPORT_CYCLES;
    if (importing && importCycles >= neededCycles) {
        return { state: { limit: Math.max(0, totalDraw - gridImport), importCycles: 0 }, event: previous.limit === null ? "created" : null };
    }
    if (previous.limit === null || importCycles > 0) {
        return { state: { limit: previous.limit, importCycles }, event: null };
    }
    const limit = previous.limit + (input.relaxRate * cycleTimeMs) / 60000;
    const otherLoad = totalDraw - input.chargerPower;
    if (measured && Number.isFinite(input.maximumFleetPower) && limit - otherLoad - input.reservePower >= input.maximumFleetPower) {
        return { state: { limit: null, importCycles: 0 }, event: "released" };
    }
    return { state: { limit, importCycles: 0 }, event: null };
}
function supplyLimitReleasePower(maximumCurrents, maxAmpTotal) {
    const fleetAmp = maximumCurrents.reduce((sum, ampere) => sum + (Number.isFinite(ampere) && ampere > 0 ? ampere : 0), 0);
    const budgetAmp = Number.isFinite(maxAmpTotal) && maxAmpTotal > 0 ? maxAmpTotal : Number.POSITIVE_INFINITY;
    return Math.min(fleetAmp, budgetAmp) * exports.PHASE_VOLTAGE * 3;
}
function decideChargeManagerFleet(shared, participants) {
    let claimedPower = 0;
    return participants.map(participant => {
        const surplus = {
            ...shared,
            solarPower: shared.solarPower - claimedPower,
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
        const availablePower = calculateAvailableSurplusPower(surplus) ?? 0;
        if (participant.claimsPower) {
            const reservedCurrent = Math.max(decision.optimalCurrent ?? 0, decision.nextState.currentAmp);
            claimedPower += chargePowerAt(reservedCurrent, participant.phases, participant.learnedPower);
        }
        return { ...decision, availablePower };
    });
}
function decidePhaseSwitch(input) {
    if ((input.currentPhases !== 0 && input.currentPhases !== 1 && input.currentPhases !== 3) ||
        !Number.isFinite(input.availablePower) ||
        !Number.isFinite(input.minimumChargeCurrent) ||
        !Number.isFinite(input.maximumChargeCurrent)) {
        return { targetPhases: input.currentPhases, switchDelay: 0 };
    }
    const floorCurrent = input.waitingForStart ? resolveStartChargeCurrent(input.minimumChargeCurrent, input.maximumChargeCurrent) : input.minimumChargeCurrent;
    const threePhaseMinPower = floorCurrent * 3 * exports.PHASE_VOLTAGE;
    const upThreshold = Math.max(input.maximumChargeCurrent * exports.PHASE_VOLTAGE, input.waitingForStart ? threePhaseMinPower : threePhaseMinPower * exports.PHASE_SWITCH_HYSTERESIS);
    if (input.currentPhases === 0) {
        return { targetPhases: input.availablePower >= upThreshold ? 3 : 1, switchDelay: 0 };
    }
    if (input.blocked === true) {
        return { targetPhases: input.currentPhases, switchDelay: 0 };
    }
    let targetPhases = input.currentPhases;
    if (input.currentPhases === 1 && input.availablePower >= upThreshold) {
        targetPhases = 3;
    }
    else if (input.currentPhases === 3 && input.availablePower < threePhaseMinPower && input.availablePower >= floorCurrent * exports.PHASE_VOLTAGE) {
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
    return { targetPhases: input.currentPhases, switchDelay };
}
function validDelayCycles(cycles) {
    return cycles !== undefined && Number.isFinite(cycles) && cycles >= 0 ? Math.trunc(cycles) : exports.PHASE_SWITCH_DELAY_CYCLES;
}
exports.DEFAULT_PHASE_TOGGLE_WAIT_MS = 10 * 60 * 1000;
function chargerPauseMs(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}
function phaseSwitchStartsWait(carState) {
    return !(carState === 1 || carState === 3 || carState === 4);
}
exports.IDLE_RELEASE_DELAY_MS = 5 * 60 * 1000;
exports.IDLE_CHARGE_POWER = 100;
function decideIdleRelease(input) {
    if (input.carState === 1 || input.controllerAction === "disable") {
        return { withdraw: false, nextState: { idleDelay: 0, latched: false } };
    }
    if (input.state.latched) {
        return { withdraw: false, nextState: { idleDelay: 0, latched: true } };
    }
    const idle = input.releaseActive &&
        (input.carState === 2 || input.carState === 3 || input.carState === 4) &&
        Number.isFinite(input.chargePower) &&
        input.chargePower < exports.IDLE_CHARGE_POWER;
    if (!idle) {
        return { withdraw: false, nextState: { idleDelay: 0, latched: false } };
    }
    const idleDelay = (Number.isFinite(input.state.idleDelay) ? Math.max(0, Math.trunc(input.state.idleDelay)) : 0) + 1;
    if (idleDelay >= Math.max(1, input.delayCycles)) {
        return { withdraw: true, nextState: { idleDelay: 0, latched: true } };
    }
    return { withdraw: false, nextState: { idleDelay, latched: false } };
}
function decideChargeNowEnd(input) {
    const fresh = { sawVehicle: false, sawCharging: false, idleDelay: 0 };
    if (isVehicleDisconnected(input.carState)) {
        return { end: input.state.sawVehicle ? "unplugged" : null, nextState: fresh };
    }
    if (input.carState !== 2 && input.carState !== 3 && input.carState !== 4) {
        return { end: null, nextState: { ...input.state, idleDelay: 0 } };
    }
    const sawCharging = input.state.sawCharging || (Number.isFinite(input.chargePower) && input.chargePower >= exports.IDLE_CHARGE_POWER);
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
function chargePowerFromStatusV1(nrg) {
    if (!Array.isArray(nrg) || nrg.length < 12) {
        return Number.NaN;
    }
    const raw = nrg[11];
    if (typeof raw !== "number" && (typeof raw !== "string" || raw.trim() === "")) {
        return Number.NaN;
    }
    const power = Number(raw) * 10;
    return Number.isFinite(power) ? power : Number.NaN;
}
exports.LEARN_CHARGE_POWER_WEIGHT = 0.2;
exports.LEARN_CHARGE_POWER_TAPER_SHARE = 0.85;
exports.LEARN_CHARGE_POWER_NEAR_A = 2;
function learnChargePower(learned, sample) {
    const base = learned !== null && typeof learned === "object" ? learned : {};
    const { phases, amps, powerW, measuredAmp } = sample;
    if (sample.steady !== true ||
        (phases !== 1 && phases !== 3) ||
        !Number.isInteger(amps) ||
        amps < exports.MIN_CHARGE_CURRENT ||
        amps > exports.MAX_CHARGE_CURRENT ||
        !Number.isFinite(powerW) ||
        powerW < exports.IDLE_CHARGE_POWER ||
        !Number.isFinite(measuredAmp) ||
        measuredAmp < amps * exports.LEARN_CHARGE_POWER_TAPER_SHARE) {
        return learned ?? base;
    }
    const old = base[phases]?.[amps];
    const power = Number.isFinite(old) ? old + exports.LEARN_CHARGE_POWER_WEIGHT * (powerW - old) : powerW;
    return { ...base, [phases]: { ...base[phases], [amps]: Math.round(power) } };
}
function chargePowerAt(amps, phases, learned) {
    const nominal = amps * exports.PHASE_VOLTAGE * phases;
    const known = learned?.[phases];
    if (!known) {
        return nominal;
    }
    for (let step = amps; step <= amps + exports.LEARN_CHARGE_POWER_NEAR_A; step++) {
        if (step > 0 && Number.isFinite(known[step])) {
            return (known[step] * amps) / step;
        }
    }
    for (let step = amps - 1; step >= amps - exports.LEARN_CHARGE_POWER_NEAR_A; step--) {
        if (step > 0 && Number.isFinite(known[step])) {
            return Math.max(nominal, (known[step] * amps) / step);
        }
    }
    return nominal;
}
function trackChargePower(track, reading) {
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
function withdrawReleaseWithModesOff(chargingAllowed, releasedByAdapter) {
    return releasedByAdapter === true && chargingAllowed === true;
}
function seedChargeManagerState(reportedAllow, reportedAmp, minimum, maximum) {
    if (reportedAllow !== 1 || !Number.isFinite(reportedAmp) || reportedAmp <= 0) {
        return { currentAmp: 0, shutdownDelay: 0 };
    }
    return { currentAmp: Math.min(Math.max(Math.trunc(reportedAmp), minimum), maximum), shutdownDelay: 0 };
}
exports.FORCE_STATE_NEUTRAL = 0;
exports.FORCE_STATE_OFF = 1;
exports.FORCE_STATE_ON = 2;
function releaseReadback(reportedAllow, forceState) {
    return forceState === exports.FORCE_STATE_NEUTRAL ? undefined : reportedAllow;
}
function enforceOffState(forceState, releasedByAdapter) {
    return releasedByAdapter !== true && forceState === exports.FORCE_STATE_NEUTRAL;
}
function planningPhases(pendingPhases, enabledPhases) {
    return pendingPhases === 1 || pendingPhases === 3 ? pendingPhases : enabledPhases;
}
function mayWritePhaseSwitch(forceState, action) {
    return forceState === exports.FORCE_STATE_ON && action !== "disable";
}
function phaseSwitchDwellCycles(delayMs, cycleTimeMs, forceState) {
    return forceState === exports.FORCE_STATE_ON ? Math.ceil(delayMs / cycleTimeMs) : 0;
}
function carryCurrentOverPhaseSwitch(currentAmp, fromPhases, toPhases, minimumChargeCurrent, maximumChargeCurrent, availablePower) {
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
    return Math.max(0, Math.min(samePower, Math.floor(availablePower / exports.PHASE_VOLTAGE / toPhases), maximumChargeCurrent));
}
function decisionAfterPhaseSwitch(decision, carriedAmp, minimumChargeCurrent) {
    if (decision.action === "disable" && decision.reason === "insufficient-surplus" && carriedAmp >= minimumChargeCurrent) {
        return { ...decision, action: "enable", reason: "charging-current", nextState: { currentAmp: carriedAmp, shutdownDelay: 0 } };
    }
    return { ...decision, nextState: { ...decision.nextState, currentAmp: carriedAmp } };
}
function phaseModeToSend(charge3Phase, enabledPhases) {
    if (enabledPhases === (charge3Phase ? 3 : 1)) {
        return null;
    }
    return charge3Phase ? 2 : 1;
}
exports.PHASE_MODE_AUTO = 0;
function resolvePhaseModeWrite(value, autoAllowed, enabledPhases) {
    if (value === 1 || value === 3) {
        return { auto: false, charge3Phase: value === 3 };
    }
    if (value === exports.PHASE_MODE_AUTO && autoAllowed) {
        return { auto: true, managedCharge3Phase: enabledPhases === 3 };
    }
    return null;
}
function autoPhaseSupported(hardwareMin3, online) {
    return hardwareMin3 || online !== true;
}
function phaseModeOf(auto, charge3Phase) {
    return auto ? exports.PHASE_MODE_AUTO : charge3Phase ? 3 : 1;
}
function isVehiclePluggedIn(carState) {
    return carState === 2 || carState === 3 || carState === 4;
}
function isVehicleDisconnected(carState) {
    return carState === 1;
}
function gridFrequencyFromStatus(fhz) {
    return typeof fhz === "number" && Number.isFinite(fhz) && fhz > 0 ? Math.round(fhz * 100) / 100 : null;
}
function phaseVoltagesFromNrg(nrg, pha) {
    const voltage = (index) => {
        const raw = Array.isArray(nrg) ? nrg[index] : undefined;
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
exports.CAR_STATE_FINISHED = 4;
exports.RELEASE_RETRY_LIMIT = 30;
exports.RELEASE_RETRY_INTERVAL = 6;
function updateReleaseRejects(reportedAllow, requestedAllow, previous) {
    if (requestedAllow === null || !Number.isFinite(reportedAllow) || reportedAllow === requestedAllow) {
        return 0;
    }
    return (Number.isFinite(previous) ? Math.max(0, Math.trunc(previous)) : 0) + 1;
}
function holdRejectedRelease(rejects, carState) {
    if (carState !== exports.CAR_STATE_FINISHED || !Number.isFinite(rejects) || rejects < exports.RELEASE_RETRY_LIMIT) {
        return false;
    }
    return (Math.trunc(rejects) - exports.RELEASE_RETRY_LIMIT) % exports.RELEASE_RETRY_INTERVAL !== 0;
}
const COMMAND_READBACK = { alw: "alw", amp: "amp", amx: "amp" };
function dropUnchangedChargerCommands(commands, reported) {
    return commands.filter(command => reported[COMMAND_READBACK[command.parameter]] !== command.value);
}
function requestedAllowAfter(commands, reported, previous) {
    const release = commands.find(command => command.parameter === "alw");
    return release !== undefined && reported.alw === release.value ? release.value : previous;
}
function buildChargerCommands(allow, ampere, firmware) {
    if (!allow) {
        return [{ parameter: "alw", value: 0 }];
    }
    if (!Number.isInteger(ampere) || ampere < exports.MIN_CHARGE_CURRENT || ampere > exports.MAX_CHARGE_CURRENT) {
        return null;
    }
    return [
        { parameter: firmware === "033" ? "amp" : "amx", value: ampere },
        { parameter: "alw", value: 1 },
    ];
}
exports.MAX_AMP_TOTAL = 64;
function validateMaxAmpTotal(value) {
    if (value === undefined || value === null) {
        return { ampere: 0, valid: true };
    }
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > exports.MAX_AMP_TOTAL) {
        return { ampere: 0, valid: false };
    }
    return { ampere: value, valid: true };
}
function limitTotalCurrent(participants, maxAmpTotal) {
    if (!Number.isFinite(maxAmpTotal) || maxAmpTotal <= 0) {
        return participants.map(p => ({ allow: p.requestedAmp > 0, ampere: p.requestedAmp > 0 ? p.requestedAmp : 0 }));
    }
    const budget = Math.floor(maxAmpTotal);
    const allocations = participants.map(() => ({ allow: false, ampere: 0 }));
    const order = participants.map((_, index) => index).sort((a, b) => Number(participants[b].chargeNow) - Number(participants[a].chargeNow));
    let used = 0;
    for (const index of order) {
        const participant = participants[index];
        if (participant.requestedAmp <= 0) {
            continue;
        }
        const min = Math.max(exports.MIN_CHARGE_CURRENT, Math.floor(participant.minAmp));
        const want = Math.min(Math.floor(participant.requestedAmp), budget);
        const remaining = budget - used;
        if (want <= remaining) {
            allocations[index] = { allow: true, ampere: want };
            used += want;
        }
        else if (remaining >= min) {
            allocations[index] = { allow: true, ampere: remaining };
            used += remaining;
        }
    }
    return allocations;
}
exports.DEMAND_DEADBAND = 1;
exports.RECLAIM_DELAY_CYCLES = 3;
exports.DEMAND_HEADROOM = 1;
function effectiveCurrentDemand(input) {
    const { commandedAmp, measuredAmp, wishAmp, minAmp, maxAmp, reclaimDelay } = input;
    if (![commandedAmp, measuredAmp, wishAmp, minAmp, maxAmp, reclaimDelay].every(Number.isFinite)) {
        return { demand: Number.isFinite(wishAmp) ? Math.max(0, Math.floor(wishAmp)) : 0, reclaimDelay: 0 };
    }
    const wish = Math.max(0, Math.min(Math.floor(wishAmp), Math.floor(maxAmp)));
    const measured = Math.floor(measuredAmp);
    const commanded = Math.floor(commandedAmp);
    const floor = Math.max(exports.MIN_CHARGE_CURRENT, Math.floor(minAmp));
    if (measured < exports.MIN_CHARGE_CURRENT) {
        return { demand: wish, reclaimDelay: 0 };
    }
    if (measured >= commanded) {
        return { demand: Math.min(wish, commanded + exports.DEMAND_HEADROOM), reclaimDelay: 0 };
    }
    if (measured >= commanded - exports.DEMAND_DEADBAND) {
        return { demand: Math.min(wish, commanded), reclaimDelay: 0 };
    }
    const nextDelay = reclaimDelay + 1;
    if (nextDelay <= exports.RECLAIM_DELAY_CYCLES) {
        return { demand: Math.min(wish, commanded), reclaimDelay: nextDelay };
    }
    return { demand: Math.min(wish, Math.max(floor, measured + exports.DEMAND_HEADROOM)), reclaimDelay: nextDelay };
}
function parseWallboxIndex(segment, wallboxCount) {
    const match = /^Wallbox_(\d+)$/.exec(segment);
    if (!match) {
        return null;
    }
    const index = Number(match[1]);
    return Number.isSafeInteger(index) && index < wallboxCount ? index : null;
}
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
function isConnectionError(error) {
    if (typeof error !== "object" || error === null) {
        return false;
    }
    const { isAxiosError, code, message } = error;
    if (isAxiosError === true) {
        return true;
    }
    if (typeof code === "string" && CONNECTION_ERROR_CODES.has(code)) {
        return true;
    }
    return typeof message === "string" && [...CONNECTION_ERROR_CODES].some(errorCode => message.includes(errorCode));
}
exports.LIVE_WALLBOX_STATES = [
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
    ...datapoints_1.LIVE_DIAGNOSTIC_STATES,
];
function connectionTransition(wasOnline, reachable) {
    if (reachable) {
        return wasOnline === true ? null : "came-online";
    }
    return wasOnline === false ? null : "went-offline";
}
function wallboxLabel(index, name, ipAddress) {
    const trimmedName = typeof name === "string" ? name.trim() : "";
    const label = trimmedName ? `"${trimmedName}"` : String(index);
    const trimmedIp = typeof ipAddress === "string" ? ipAddress.trim() : "";
    return trimmedIp ? `${label} (${trimmedIp})` : label;
}
function resolveGridInputMode(mode, gridStateId) {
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
function acceptGridMeterState(state, options) {
    if (!state) {
        return { sample: null, reason: "missing" };
    }
    if (options.ackOnly && state.ack !== true) {
        return { sample: null, reason: "not-acknowledged" };
    }
    if (typeof state.val !== "number" || !Number.isFinite(state.val)) {
        return { sample: null, reason: "invalid" };
    }
    const power = options.negate ? 0 - state.val : state.val;
    const ts = typeof state.ts === "number" && Number.isFinite(state.ts) ? state.ts : Date.now();
    return { sample: { power, ts }, reason: "accepted" };
}
function evaluateGridMeterReading(sample, nowMs, maximumAgeSeconds) {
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
function surplusInputsFromGridMeter(gridPower) {
    return {
        solarPower: gridPower === null ? Number.NaN : 0 - gridPower,
        houseConsumption: 0,
        subtractChargerPower: true,
    };
}
function negatePowerValue(value, negate) {
    if (!negate || typeof value !== "number" || !Number.isFinite(value)) {
        return value;
    }
    return 0 - value;
}
exports.RFID_CARD_SLOTS = 10;
const RFID_V1_ID_KEYS = ["rca", "rcr", "rcd", "rc4", "rc5", "rc6", "rc7", "rc8", "rc9", "rc1"];
const RFID_V1_NAME_KEYS = ["rna", "rnm", "rne", "rn4", "rn5", "rn6", "rn7", "rn8", "rn9", "rn1"];
const RFID_V1_ENERGY_KEYS = ["eca", "ecr", "ecd", "ec4", "ec5", "ec6", "ec7", "ec8", "ec9", "ec1"];
exports.RFID_V2_FILTER_KEYS = ["cards", ...Array.from({ length: exports.RFID_CARD_SLOTS }, (_, i) => [`c${i}n`, `c${i}e`, `c${i}i`]).flat()];
function cleanCardName(name) {
    if (typeof name !== "string" && typeof name !== "number") {
        return undefined;
    }
    const trimmed = String(name).trim();
    return trimmed && trimmed !== "n/a" ? trimmed : undefined;
}
function whToKWh(energy) {
    const wh = Number(energy);
    return Number.isFinite(wh) && wh > 0 ? Math.round(wh) / 1000 : 0;
}
function parseRfidCardsV1(status) {
    const cards = [];
    for (let i = 0; i < exports.RFID_CARD_SLOTS; i++) {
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
function parseRfidCardsV2(status) {
    const slots = [];
    const hasPerCardKeys = Array.from({ length: exports.RFID_CARD_SLOTS }, (_, i) => i).some(i => status[`c${i}e`] !== undefined || status[`c${i}n`] !== undefined || status[`c${i}i`] !== undefined);
    if (hasPerCardKeys) {
        for (let i = 0; i < exports.RFID_CARD_SLOTS; i++) {
            slots.push({ name: status[`c${i}n`], energy: status[`c${i}e`], learned: status[`c${i}i`] });
        }
    }
    else if (Array.isArray(status.cards)) {
        for (const card of status.cards.slice(0, exports.RFID_CARD_SLOTS)) {
            const entry = card !== null && typeof card === "object" ? card : {};
            slots.push({ name: entry.name, energy: entry.energy, learned: entry.cardId });
        }
    }
    else {
        return null;
    }
    const cards = [];
    slots.forEach((slot, i) => {
        const energyKWh = whToKWh(slot.energy);
        if (slot.learned !== true && energyKWh <= 0) {
            return;
        }
        cards.push({ cardNumber: i + 1, name: cleanCardName(slot.name), energyKWh });
    });
    return cards;
}
function rfidCardsFromV1(hardwareMin3, rfidFromV2) {
    return !hardwareMin3 || !rfidFromV2;
}
exports.API_V2_PROBE_KEYS = ["fwv", "typ"];
exports.API_V2_ONLY_STATUS_KEYS = [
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
    ...datapoints_1.DIAGNOSTIC_V2_ONLY_KEYS,
];
exports.RFID_V2_CARD_SLOT_KEYS = exports.RFID_V2_FILTER_KEYS.filter(key => key !== "cards");
exports.API_V2_ONLY_FILTER_KEYS = [...exports.API_V2_ONLY_STATUS_KEYS, ...exports.RFID_V2_CARD_SLOT_KEYS];
exports.API_V2_STATUS_KEYS = [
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
exports.API_V2_FILTER_KEYS = [...exports.API_V2_STATUS_KEYS, ...exports.RFID_V2_FILTER_KEYS, ...datapoints_1.DIAGNOSTIC_V2_KEYS];
function apiV2StatusUrl(ipAddress, unfiltered) {
    return unfiltered ? `http://${ipAddress}/api/status` : `http://${ipAddress}/api/status?filter=${exports.API_V2_FILTER_KEYS.join(",")}`;
}
function apiV2OnlyStatusUrl(ipAddress, unfiltered) {
    return unfiltered ? `http://${ipAddress}/api/status` : `http://${ipAddress}/api/status?filter=${exports.API_V2_ONLY_FILTER_KEYS.join(",")}`;
}
function shouldFallbackApiV2ToV1(error) {
    const status = httpStatusOf(error);
    return status === 404 || status === 401 || status === 403;
}
function retryApiV2Unfiltered(error, unfiltered) {
    return !unfiltered && httpStatusOf(error) === 400;
}
exports.API_DETECT_RETRY_CYCLES = 6;
function normalizeStatusV2(status) {
    const normalized = { ...status };
    if ((normalized.ast === undefined || normalized.ast === null) && (status.acs === 0 || status.acs === 1)) {
        normalized.ast = status.acs;
    }
    const currentLimits = status.cll;
    if ((normalized.cbl === undefined || normalized.cbl === null) && typeof currentLimits === "object" && currentLimits !== null) {
        const cableLimit = currentLimits.cableCurrentLimit;
        if (typeof cableLimit === "number" && Number.isFinite(cableLimit)) {
            normalized.cbl = cableLimit;
        }
    }
    return normalized;
}
function phaseFlagsFromV2(pha) {
    if (typeof pha === "number" && Number.isInteger(pha) && pha >= 0) {
        return pha;
    }
    if (!Array.isArray(pha)) {
        return 0;
    }
    return pha.slice(0, 6).reduce((flags, active, index) => (active === true || active === 1 ? flags | (1 << index) : flags), 0);
}
function nrgV1FromV2(nrg) {
    return nrg.map((raw, index) => {
        const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
        if (!Number.isFinite(value)) {
            return Number.NaN;
        }
        if (index >= 4 && index <= 6) {
            return Math.round(value * 10);
        }
        if (index >= 7 && index <= 10) {
            return Math.round(value / 100);
        }
        if (index === 11) {
            return Math.round(value / 10);
        }
        return value;
    });
}
function statusV1FromV2(status) {
    if (!Array.isArray(status.nrg)) {
        throw new Error("API V2 status without nrg array");
    }
    const alw = status.alw === true || status.alw === 1 ? "1" : status.alw === false || status.alw === 0 ? "0" : "";
    const eto = Number(status.eto);
    const optionalNumber = (value) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
    return {
        rbc: Number(status.rbc),
        rbt: Number(status.rbt),
        car: typeof status.car === "number" || typeof status.car === "string" ? String(status.car) : "0",
        amp: Number(status.amp),
        amx: Number(status.amp),
        alw,
        pha: phaseFlagsFromV2(status.pha),
        eto: status.eto === null || status.eto === undefined || !Number.isFinite(eto) ? Number.NaN : eto / 100,
        nrg: nrgV1FromV2(status.nrg),
        fwv: typeof status.fwv === "string" ? status.fwv : typeof status.fwv === "number" ? String(status.fwv) : "",
        ast: optionalNumber(status.ast),
        ama: optionalNumber(status.ama),
        cbl: optionalNumber(status.cbl),
    };
}
function apiV2WriteFor(command) {
    if (command.parameter === "alw") {
        return { key: "frc", value: command.value === 1 ? exports.FORCE_STATE_ON : exports.FORCE_STATE_OFF };
    }
    return { key: "amp", value: command.value };
}
function apiV2WriteRejection(responseData, key) {
    let result = responseData;
    if (typeof responseData === "string") {
        try {
            result = JSON.parse(responseData);
        }
        catch {
            return `invalid answer ${JSON.stringify(responseData.slice(0, 100))}`;
        }
    }
    if (typeof result !== "object" || result === null) {
        return `invalid answer ${JSON.stringify(result)}`;
    }
    const value = result[key];
    return value === true ? null : `answer ${JSON.stringify(value ?? null)}`;
}
function httpStatusOf(error) {
    if (typeof error !== "object" || error === null) {
        return null;
    }
    const status = error.response?.status;
    return typeof status === "number" && Number.isInteger(status) ? status : null;
}
function describeApiHttpError(status, api) {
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
exports.MODEL_STATUS_ACCESS_CONTROL_WAIT = 2;
const CAR_STATES_PLUGGED_IN = [2, 3, 4];
function waitsForAuthorization(modelStatus) {
    return modelStatus === exports.MODEL_STATUS_ACCESS_CONTROL_WAIT;
}
function apiV2AuthorizeWrite(command, input) {
    if (!input.enabled || input.apiMode !== "v2" || command.parameter !== "alw" || command.value !== 1) {
        return null;
    }
    if (input.transaction !== null || !CAR_STATES_PLUGGED_IN.includes(input.carState)) {
        return null;
    }
    return { key: "trx", value: 0 };
}
function apiV2ErrorRejection(error, key) {
    const status = httpStatusOf(error);
    if (status === null) {
        return null;
    }
    const data = error.response?.data;
    let result = data;
    if (typeof data === "string") {
        try {
            result = JSON.parse(data);
        }
        catch {
            return null;
        }
    }
    if (typeof result !== "object" || result === null || !(key in result)) {
        return null;
    }
    const rejection = apiV2WriteRejection(result, key);
    return rejection === null ? null : `HTTP ${status}, ${rejection}`;
}
exports.API_V1_STATUS_KEYS = ["car", "amp", "fwv"];
function isStatusV1Answer(data) {
    let result = data;
    if (typeof data === "string") {
        try {
            result = JSON.parse(data);
        }
        catch {
            return false;
        }
    }
    if (typeof result !== "object" || result === null || Array.isArray(result)) {
        return false;
    }
    return exports.API_V1_STATUS_KEYS.every(key => key in result);
}
exports.PHASE_SWITCH_MODE_CHARGER_AUTO = 0;
function phasesInUse(enabledPhases, phaseSwitchMode, activePhases) {
    if (enabledPhases === 1 || enabledPhases === 3) {
        return enabledPhases;
    }
    return phaseSwitchMode === exports.PHASE_SWITCH_MODE_CHARGER_AUTO && (activePhases === 1 || activePhases === 3) ? activePhases : 0;
}
function activePhasesFromFlags(pha) {
    const flags = Number(pha);
    return Number.isInteger(flags) && flags >= 0 ? [1, 2, 4].filter(bit => (flags & bit) !== 0).length : 0;
}
function enabledPhasesState(psm, activePhases) {
    if (psm === 1) {
        return 1;
    }
    if (psm === 2) {
        return 3;
    }
    return activePhases;
}
function phaseAutoOverrideNotice(psm, alreadyLogged) {
    return psm === exports.PHASE_SWITCH_MODE_CHARGER_AUTO && !alreadyLogged;
}
//# sourceMappingURL=chargeManagerUtils.js.map