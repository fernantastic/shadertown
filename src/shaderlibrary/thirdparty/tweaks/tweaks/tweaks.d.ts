/**
 * @param {string} name
 * @param {Record<string, TweakRegister | Record<string, TweakRegister>>} [schema]
 */
export function createTweaks(name: string, schema?: Record<string, TweakRegister | Record<string, TweakRegister>>): TweakGroup;
/**
 * @param {string} typeName
 * @param {any} typeDefault
 * @return {(...args: any[]) => TweakRegister}
 */
export function registerType(typeName: string, typeDefault: any): (...args: any[]) => TweakRegister;
/**
 * @param {string} typeName
 * @param {(prop: StateProp, labelKey: string) => boolean} constructorFn
 */
export function registerTypeGUI(typeName: string, constructorFn: (prop: StateProp, labelKey: string) => boolean): void;
/**
 * @param {Array<any>|Record<string, any>} options
 * @param {any} [defaultValue]
 * @return {TweakRegister}
 */
export function Select(options: Array<any> | Record<string, any>, defaultValue?: any): TweakRegister;
export const Float: (...args: any[]) => TweakRegister;
export const Int: (...args: any[]) => TweakRegister;
export const Num: (...args: any[]) => TweakRegister;
export const Str: (...args: any[]) => TweakRegister;
export const Bool: (...args: any[]) => TweakRegister;
export const Color: (...args: any[]) => TweakRegister;
/**
 * - Built-in type methods, added dynamically by registerType
 */
export type TweakGroupMethods = {
    Float: (key: string, defaultValue?: number, min?: number, max?: number, step?: number) => number;
    Int: (key: string, defaultValue?: number, min?: number, max?: number) => number;
    Str: (key: string, defaultValue?: string) => string;
    Bool: (key: string, defaultValue?: boolean) => boolean;
    Color: (key: string, defaultValue?: number[]) => number[];
};
export type TweakGroup = TweakGroupBase & TweakGroupMethods & {
    [key: string]: any;
};
export type TweakRegister = import("./state.js").TweakRegister;
export type StateProp = import("./state.js").StateProp;
export type StateTarget = import("./state.js").StateTarget;
export type Ref = import("./gui.js").Ref;
import { syncTweaks } from './state.js';
import { saveTweaks } from './state.js';
declare class TweakGroupBase {
    /**
     * @param {string} stateName
     * @param {Record<string, StateProp>} nameSpace
     * @param {string[]} keys
     */
    constructor(stateName: string, nameSpace: Record<string, StateProp>, keys: string[]);
    stateName: string;
    nameSpace: Record<string, import("./state.js").StateProp>;
    keys: string[];
    dirty: boolean;
    isTweakGroup: boolean;
    changed: boolean;
    /** Register a pre-built type descriptor, e.g. group.add('x', Float(0, 0, 100))
     * @param {string} key
     * @param {TweakRegister} params
     */
    add(key: string, params: TweakRegister): any;
    /** @param {string} [filter] */
    hasKeys(filter?: string): boolean;
    /** @param {string} [filter] */
    hasUnsaved(filter?: string): boolean;
}
export { syncTweaks, saveTweaks };
