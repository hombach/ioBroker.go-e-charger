"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ProjectUtils = exports.KNOWN_OBJECTS_TTL_MS = void 0;
exports.KNOWN_OBJECTS_TTL_MS = 3_600_000;
const knownObjects = new WeakMap();
class ProjectUtils {
    adapter;
    constructor(adapter) {
        this.adapter = adapter;
    }
    cacheEntry() {
        let entry = knownObjects.get(this.adapter);
        if (!entry || Date.now() - entry.since > exports.KNOWN_OBJECTS_TTL_MS) {
            entry = { ids: new Set(), values: new Map(), since: Date.now() };
            knownObjects.set(this.adapter, entry);
        }
        return entry;
    }
    knownObjectIds() {
        return this.cacheEntry().ids;
    }
    async ensureObject(id, obj, forceMode = false) {
        const ids = this.knownObjectIds();
        if (forceMode) {
            await this.adapter.extendObject(id, obj);
        }
        else if (!ids.has(id)) {
            await this.adapter.setObjectNotExistsAsync(id, obj);
        }
        ids.add(id);
    }
    async writeOrConfirm(stateName, value, writeable, dontUpdate, type) {
        if (!dontUpdate) {
            await this.writeValue(stateName, value, writeable);
            return;
        }
        const existing = await this.adapter.getStateAsync(stateName);
        const val = existing?.val;
        const valid = val !== null && val !== undefined && typeof val === type && !(type === "number" && Number.isNaN(val));
        if (!existing || !valid) {
            await this.writeValue(stateName, value, writeable);
        }
        else if (!existing.ack) {
            await this.writeValue(stateName, val, writeable);
        }
    }
    async writeValue(id, value, writeable) {
        const values = this.cacheEntry().values;
        if (!writeable && values.has(id) && Object.is(values.get(id), value)) {
            return;
        }
        await this.adapter.setState(id, { val: value, ack: true });
        if (writeable) {
            values.delete(id);
        }
        else {
            values.set(id, value);
        }
    }
    forgetValue(idOrPrefix) {
        const values = this.cacheEntry().values;
        if (idOrPrefix.endsWith(".")) {
            for (const id of [...values.keys()]) {
                if (id.startsWith(idOrPrefix)) {
                    values.delete(id);
                }
            }
        }
        else {
            values.delete(idOrPrefix);
        }
    }
    sanitizeIdSegment(text) {
        return text.replace(this.adapter.FORBIDDEN_CHARS, "_").trim();
    }
    async getStateValue(stateName) {
        try {
            const stateObject = await this.getState(stateName);
            return stateObject?.val ?? null;
        }
        catch (error) {
            this.adapter.log.error(`[getStateValue](${stateName}): ${error}`);
            return null;
        }
    }
    async getState(stateName) {
        try {
            if (await this.verifyStateAvailable(stateName)) {
                const stateValueObject = await this.adapter.getStateAsync(stateName);
                if (!this.isLikeEmpty(stateValueObject)) {
                    return stateValueObject;
                }
                throw new Error(`Unable to retrieve info from state '${stateName}'.`);
            }
        }
        catch (error) {
            this.adapter.log.error(`[asyncGetState](${stateName}): ${error}`);
            return null;
        }
    }
    async verifyStateAvailable(stateName) {
        const ids = this.knownObjectIds();
        if (ids.has(stateName)) {
            return true;
        }
        const stateObject = await this.adapter.getObjectAsync(stateName);
        if (!stateObject) {
            this.adapter.log.debug(`[verifyStateAvailable](${stateName}): State does not exist.`);
            return false;
        }
        ids.add(stateName);
        return true;
    }
    async asyncGetForeignStateVal(stateName) {
        try {
            const stateObject = await this.asyncGetForeignState(stateName);
            if (stateObject == null) {
                return null;
            }
            return stateObject.val;
        }
        catch (error) {
            this.adapter.log.error(`[asyncGetForeignStateValue](${stateName}): ${error}`);
            return null;
        }
    }
    async asyncGetForeignState(stateName) {
        try {
            const stateObject = await this.adapter.getForeignObjectAsync(stateName);
            if (!stateObject) {
                throw new Error(`State '${stateName}' does not exist.`);
            }
            else {
                const stateValueObject = await this.adapter.getForeignStateAsync(stateName);
                if (!this.isLikeEmpty(stateValueObject)) {
                    return stateValueObject ?? null;
                }
                throw new Error(`Unable to retrieve info from state '${stateName}'.`);
            }
        }
        catch (error) {
            this.adapter.log.error(`[asyncGetForeignState](${stateName}): ${error}`);
            return null;
        }
    }
    isLikeEmpty(inputVar) {
        if (inputVar === undefined || inputVar === null) {
            return true;
        }
        switch (typeof inputVar) {
            case "string":
                return isEmptyText(inputVar);
            case "object":
                if (Array.isArray(inputVar)) {
                    return inputVar.every(item => this.isLikeEmpty(item));
                }
                for (const key in inputVar) {
                    if (Object.prototype.hasOwnProperty.call(inputVar, key) && !isEmptyText(key)) {
                        return false;
                    }
                }
                return true;
            default:
                return false;
        }
    }
    async checkAndSetValue(stateName, value, description = "-", role = "text", writeable = false, dontUpdate = false, forceMode = false) {
        if (value?.trim()?.length) {
            const commonObj = {
                name: stateName.split(".").pop() ?? stateName,
                type: "string",
                role: role,
                desc: description,
                read: true,
                write: writeable,
            };
            await this.ensureObject(stateName, { type: "state", common: commonObj, native: {} }, forceMode);
            await this.writeOrConfirm(stateName, value, writeable, dontUpdate, "string");
        }
    }
    async checkAndSetValueNumber(stateName, value, description = "-", unit, role = "value", writeable = false, dontUpdate = false, forceMode = false, min, max, step) {
        if (value !== undefined) {
            const commonObj = {
                name: stateName.split(".").pop() ?? stateName,
                type: "number",
                role: role,
                desc: description,
                read: true,
                write: writeable,
                ...(unit != null ? { unit } : {}),
                ...(min != null ? { min } : {}),
                ...(max != null ? { max } : {}),
                ...(step != null ? { step } : {}),
            };
            await this.ensureObject(stateName, { type: "state", common: commonObj, native: {} }, forceMode);
            await this.writeOrConfirm(stateName, value, writeable, dontUpdate, "number");
        }
    }
    async checkAndSetValueBoolean(stateName, value, description = "-", role = "indicator", writeable = false, dontUpdate = false, forceMode = false) {
        if (value !== undefined && value !== null) {
            const commonObj = {
                name: stateName.split(".").pop() ?? stateName,
                type: "boolean",
                role: role,
                desc: description,
                read: true,
                write: writeable,
            };
            await this.ensureObject(stateName, { type: "state", common: commonObj, native: {} }, forceMode);
            await this.writeOrConfirm(stateName, value, writeable, dontUpdate, "boolean");
        }
    }
    async checkAndSetFolder(folderObjectName, name, icon = "", forceMode = false) {
        const commonObj = {
            type: "meta.folder",
            name: name ?? folderObjectName.split(".").pop() ?? folderObjectName,
            desc: "",
        };
        if (icon) {
            commonObj.icon = icon;
        }
        await (forceMode
            ? this.adapter.extendObject(folderObjectName, {
                type: "folder",
                common: commonObj,
                native: {},
            })
            : this.adapter.setObjectNotExistsAsync(folderObjectName, {
                type: "folder",
                common: commonObj,
                native: {},
            }));
    }
    async checkAndSetDevice(deviceObjectName, name, onlineId = "", icon = "", forceMode = false) {
        const commonObj = {
            name: name ?? deviceObjectName.split(".").pop() ?? deviceObjectName,
            desc: "",
        };
        if (onlineId) {
            commonObj.statusStates = {
                onlineId,
            };
        }
        if (icon) {
            commonObj.icon = icon;
        }
        await (forceMode
            ? this.adapter.extendObject(deviceObjectName, {
                type: "device",
                common: commonObj,
                native: {},
            })
            : this.adapter.setObjectNotExistsAsync(deviceObjectName, {
                type: "device",
                common: commonObj,
                native: {},
            }));
    }
    async checkAndSetChannel(channelObjectName, name, icon = "", forceMode = false) {
        const commonObj = {
            name: name ?? channelObjectName.split(".").pop() ?? channelObjectName,
            desc: "",
        };
        if (icon) {
            commonObj.icon = icon;
        }
        await (forceMode
            ? this.adapter.extendObject(channelObjectName, {
                type: "channel",
                common: commonObj,
                native: {},
            })
            : this.adapter.setObjectNotExistsAsync(channelObjectName, {
                type: "channel",
                common: commonObj,
                native: {},
            }));
    }
    generateErrorMessage(error, context) {
        let errorMessages = "";
        const err = (error ?? {});
        if (err.errors && Array.isArray(err.errors)) {
            for (const e of err.errors) {
                if (errorMessages) {
                    errorMessages += ", ";
                }
                errorMessages += e.message;
            }
        }
        else if (err.message) {
            errorMessages = err.message;
        }
        else {
            errorMessages = "Unknown error";
        }
        return `Error (${err.statusMessage || err.statusText || "Unknown Status"}) occurred during: -${context}- : ${errorMessages}`;
    }
}
exports.ProjectUtils = ProjectUtils;
function isEmptyText(text) {
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (!(c === '"' || c === "'" || c === "[" || c === "]" || c === "{" || c === "}" || c.trim() === "")) {
            return false;
        }
    }
    return true;
}
//# sourceMappingURL=projectUtils.js.map