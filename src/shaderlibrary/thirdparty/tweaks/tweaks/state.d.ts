export type StateTarget = {
    __path__: string;
    data: Object;
} | "localStorage";
export type StateProp = {
    type: string;
    value: any;
    /**
     * - Runtime only, set by hydrateTweaks()
     */
    saved?: any;
    default?: any;
    /**
     * - Runtime only, set by hydrateTweaks() or register()
     */
    labelKey?: string | undefined;
    /**
     * - Runtime only, folder prefix for nested keys ('' = no folder)
     */
    folder?: string | undefined;
    /**
     * - Runtime only, tracks if registered this frame
     */
    used?: boolean | undefined;
    /**
     * - Runtime only, registration order for GUI sorting
     */
    order?: number | undefined;
    /**
     * - Runtime only, set by register()
     */
    n1?: number | undefined;
    /**
     * - Runtime only, set by register()
     */
    n2?: number | undefined;
    /**
     * - Runtime only, set by register()
     */
    n3?: number | undefined;
    /**
     * - Runtime only, set by register()
     */
    n4?: number | undefined;
    /**
     * - Runtime only, set by register()
     */
    n5?: number | undefined;
    /**
     * - Runtime only, set by register()
     */
    n6?: number | undefined;
    /**
     * - Runtime only, set by register()
     */
    n7?: number | undefined;
    /**
     * - Runtime only, string slot for custom types
     */
    s1?: string | undefined;
    /**
     * - Runtime only, select options for GUI rendering
     */
    list?: any[] | Record<string, any> | undefined;
};
export type TweakRegister = {
    type: string;
    defaultValue: any;
    n1?: number | undefined;
    n2?: number | undefined;
    n3?: number | undefined;
    n4?: number | undefined;
    n5?: number | undefined;
    n6?: number | undefined;
    n7?: number | undefined;
    list?: any[] | Record<string, any> | undefined;
};
export type StateFile = {
    __path__: string;
    data?: Record<string, Record<string, StateProp>> | undefined;
};
/** @type {Map<string, (prop: StateProp, labelKey: string) => boolean>} */
export const typeRegistry: Map<string, (prop: StateProp, labelKey: string) => boolean>;
/** @type {Record<string, Record<string, StateProp>>} */
export let syncedTweaks: Record<string, Record<string, StateProp>>;
/** @type {Record<string, string[]>} */
export const sortedKeys: Record<string, string[]>;
/** @type {Record<number, Record<string, Ref>>} */
export let localState: Record<number, Record<string, Ref>>;
export function saveLocal(): void;
export function saveTweaks(): void;
export function flushState(): void;
/**
 * @param {StateTarget} stateObj
 */
export function syncTweaks(stateObj: StateTarget): void;
/** @return {number} */
export function nextOrder(): number;
import type { Ref } from './gui.js';
