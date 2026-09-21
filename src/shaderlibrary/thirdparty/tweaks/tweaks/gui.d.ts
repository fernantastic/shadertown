export namespace GUI {
    export { Ref };
    export { SetParent };
    export { PushParent };
    export { AppendParent };
    export { PopParent };
    export { PushId };
    export { PopId };
    export { SetPosition };
    export { SetPositionPercent };
    export { SetDimension };
    export { SetDimensionPercent };
    export { AnchorName };
    export { AnchorPosition };
    export { BeginWindow };
    export { EndWindow };
    export { BeginPopupWindow };
    export { EndPopupWindow };
    export { WindowBar };
    export { BeginPanel };
    export { EndPanel };
    export { BeginGroup };
    export { EndGroup };
    export { BeginLazyItem };
    export { EndLazyItem };
    export { BeginFolder };
    export { EndFolder };
    export { BeginFolderHeader };
    export { EndFolderHeader };
    export { BeginTabs };
    export { EndTabs };
    export { BeginToggleGroup };
    export { EndToggleGroup };
    export { VSpace };
    export { HSpace };
    export { VGap };
    export { HGap };
    export { Tab };
    export { Header };
    export { Label };
    export { Icon };
    export { Html };
    export { TextInput };
    export { Text };
    export { DisplayTextInput };
    export { DisplayText };
    export { NumberInput };
    export { Number };
    export { MeasureInput };
    export { Measure };
    export { VectorInput };
    export { Vector };
    export { SliderInput };
    export { Slider };
    export { Point2DArea };
    export { Point2DInput };
    export { Point2D };
    export { ScrubberInput };
    export { Scrubber };
    export { SelectInput };
    export { Select };
    export { PlotLineCanvas };
    export { PlotLine };
    export { MonitorCanvas };
    export { Monitor };
    export { FunctionPreview };
    export { Function };
    export { WatchToggle };
    export { ButtonInput };
    export { Button };
    export { ToggleButtonInput };
    export { ToggleButton };
    export { CheckboxInput };
    export { Checkbox };
    export { ColorInput };
    export { Color };
    export { Tweaks };
    export { TweaksStatusBar };
    export { TweaksFolder };
    export { EndTweaksFolder };
    export { BeginScrollSection };
    export { EndScrollSection };
    export { PanelActions };
    export { setPanelActions };
    export { bindUnloadHandler };
    export { setOnUserEdit };
    export { setOnLockToggle };
    export { IsKeyDown };
    export { IsKeyPressed };
    export { WantCaptureKeyboard };
    export { widgetsMap };
    export { colors };
    export { render };
    export { beginRender };
    export { endRender };
    export { requestRender };
}
export type Target = {
    [key: string | number]: any;
};
export type Ref = ((newValue?: any) => any) & {
    value: any;
    _isRef: true;
    toJSON: () => any;
};
export type LabelKey = number | string;
export type AnchorStyle = CSSStyleDeclaration & {
    anchorName: string;
    positionAnchor: string;
    positionArea: string;
};
/**
 * @param {LabelKey} key
 * @param {any} [initialValue]
 * @return {Ref}
 */
declare function Ref(key: LabelKey, initialValue?: any): Ref;
/**
 * @param {string} id
 * @return {boolean}
 */
declare function SetParent(id: string): boolean;
/**
 * @param {Widget} [parentWidget]
 */
declare function PushParent(parentWidget?: Widget): void;
/**
 * @param {Widget} [parentWidget]
 */
declare function AppendParent(parentWidget?: Widget): void;
/**
 * @param {LabelKey} [labelKey] Only used to keep track of the closed parent
 */
declare function PopParent(labelKey?: LabelKey): void;
/** @param {number|string} id */
declare function PushId(id: number | string): void;
/** @param {number|string} [id] */
declare function PopId(id?: number | string): void;
/**
 * Sets position (px) on the previous widget. Only writes when values change.
 * @param {number} [left]
 * @param {number} [top]
 * @param {number} [right]
 * @param {number} [bottom]
 */
declare function SetPosition(left?: number, top?: number, right?: number, bottom?: number): void;
/**
 * Sets position (%) on the previous widget. Only writes when values change.
 * @param {number} [left]
 * @param {number} [top]
 * @param {number} [right]
 * @param {number} [bottom]
 */
declare function SetPositionPercent(left?: number, top?: number, right?: number, bottom?: number): void;
/**
 * Sets dimension (px) on the previous widget. Only writes when values change.
 * @param {number} [width]
 * @param {number} [height]
 */
declare function SetDimension(width?: number, height?: number): void;
/**
 * Sets dimension (%) on the previous widget. Only writes when values change.
 * @param {number} [width]
 * @param {number} [height]
 */
declare function SetDimensionPercent(width?: number, height?: number): void;
/**
 * @param {string} [name]
 * @return {string}
 */
declare function AnchorName(name?: string): string;
/**
 * @param {string} name
 * @param {string} area
 * @param {string} [align]
 */
declare function AnchorPosition(name: string, area: string, align?: string): void;
/**
 * @param {string} title
 * @param {boolean} [fitContent]
 * @param {undefined|boolean|Ref} [visible]
 * @param {undefined|number|Ref} [x]
 * @param {undefined|number|Ref} [y]
 * @param {undefined|number|Ref} [width]
 * @param {undefined|number|Ref} [height]
 * @return {boolean}
 */
declare function BeginWindow(title: string, fitContent?: boolean, visible?: undefined | boolean | Ref, x?: undefined | number | Ref, y?: undefined | number | Ref, width?: undefined | number | Ref, height?: undefined | number | Ref): boolean;
declare function EndWindow(): void;
/**
 * Begins rendering into a popup window.
 * Works like BeginWindow but renders into a separate browser popup.
 * The popup persists across main page reloads via a named window.
 * @param {string} title - Window title with modifiers (must include a #id)
 * @param {Ref} [visible] - Ref controlled by the caller; set to false externally when popup closes
 * @param {undefined|number|Ref} [x] - Screen x position; remembered across open/close cycles
 * @param {undefined|number|Ref} [y] - Screen y position; remembered across open/close cycles
 * @param {undefined|number|Ref} [width]
 * @param {undefined|number|Ref} [height]
 * @return {boolean}
 */
declare function BeginPopupWindow(title: string, visible?: Ref, x?: undefined | number | Ref, y?: undefined | number | Ref, width?: undefined | number | Ref, height?: undefined | number | Ref): boolean;
declare function EndPopupWindow(): void;
/**
 * @param {string} title
 */
declare function WindowBar(title: string): void;
/**
 * @param {string} title
 * @param {boolean} fitContent
 * @param {undefined|boolean|Ref} [visible]
 * @param {undefined|number|Ref} [x]
 * @param {undefined|number|Ref} [y]
 * @param {undefined|number|Ref} [width]
 * @param {undefined|number|Ref} [height]
 * @return {boolean}
 */
declare function BeginPanel(title?: string, fitContent?: boolean, visible?: undefined | boolean | Ref, x?: undefined | number | Ref, y?: undefined | number | Ref, width?: undefined | number | Ref, height?: undefined | number | Ref): boolean;
/**
 * @param {LabelKey} [id] Only used to keep track of the closed parent
 */
declare function EndPanel(id?: LabelKey): void;
/**
 * @param {LabelKey} id
 * @param {string} [elType]
 * @param {Target} [target]
 * @return {boolean}
 */
declare function BeginGroup(id: LabelKey, elType?: string, target?: Target): boolean;
/**
 * @param {LabelKey} [id] Only used to keep track of the closed parent
 */
declare function EndGroup(id?: LabelKey): void;
/**
 * @param {LabelKey} id
 * @param {string} [elType]
 * @return {boolean}
 */
declare function BeginLazyItem(id: LabelKey, elType?: string): boolean;
/**
 * @param {LabelKey} [id] Only used to keep track of the closed parent
 */
declare function EndLazyItem(id?: LabelKey): void;
/**
 * @param {string} label
 * @param {undefined|boolean|Ref} [expanded]
 * @return {boolean}
 */
declare function BeginFolder(label: string, expanded?: undefined | boolean | Ref): boolean;
/**
 * @param {LabelKey} [id] Only used to keep track of the closed parent
 */
declare function EndFolder(id?: LabelKey): void;
/**
 * @param {string} label
 * @param {boolean|Ref} [expanded]
 * @return {boolean}
 */
declare function BeginFolderHeader(label: string, expanded?: boolean | Ref): boolean;
declare function EndFolderHeader(): void;
/**
 * @param {string} label
 * @param {string|Ref} [selected]
 * @return {boolean}
 */
declare function BeginTabs(label: string, selected?: string | Ref): boolean;
/**
 * @param {string} [id] Only used to keep track of the closed parent
 */
declare function EndTabs(id?: string): void;
/**
 * @param {string} label
 * @param {string|Ref} [selected]
 * @return {boolean}
 */
declare function BeginToggleGroup(label: string, selected?: string | Ref): boolean;
/**
 * @param {LabelKey} [id]
 */
declare function EndToggleGroup(id?: LabelKey): void;
/** @param {string} [labelKey] */
declare function VSpace(labelKey?: string): boolean;
/** @param {string} [labelKey] */
declare function HSpace(labelKey?: string): boolean;
/** @param {string} [labelKey] */
/** @param {number|string} [size] */
declare function VGap(size?: number | string): boolean;
/** @param {number|string} [size] */
declare function HGap(size?: number | string): boolean;
/**
 * @param {string} label
 * @return {boolean}
 */
declare function Tab(label: string): boolean;
/**
 * @param {string} label
 * @param {undefined|boolean|Ref} [expanded]
 * @param {Widget} [folderWidget]
 * @param {boolean} [keepOpen]
 * @return {boolean}
 */
declare function Header(label: string, expanded?: undefined | boolean | Ref, folderWidget?: Widget, keepOpen?: boolean): boolean;
/**
 * @param {LabelKey} labelKey
 */
declare function Label(labelKey: LabelKey): boolean;
/** @param {LabelKey} label */
declare function Icon(label: LabelKey): void;
/**
 * @param {string} elType
 * @param {string|number} html
 */
declare function Html(elType: string, html: string | number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @return {boolean}
 */
declare function TextInput(target: Target, labelKey: LabelKey): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @return {boolean}
 */
declare function Text(target: Target, labelKey: LabelKey): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @return {boolean}
 */
declare function DisplayTextInput(target: Target, labelKey: LabelKey): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @return {boolean}
 */
declare function DisplayText(target: Target, labelKey: LabelKey): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [min]
 * @param {number} [max]
 * @param {number} [step]
 * @return {boolean}
 */
declare function NumberInput(target: Target, labelKey: LabelKey, min?: number, max?: number, step?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [min]
 * @param {number} [max]
 * @param {number} [step]
 * @return {boolean}
 */
declare function Number(target: Target, labelKey: LabelKey, min?: number, max?: number, step?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [min]
 * @param {number} [max]
 * @param {number} [step]
 * @return {boolean}
 */
declare function MeasureInput(target: Target, labelKey: LabelKey, min?: number, max?: number, step?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [min]
 * @param {number} [max]
 * @param {number} [step]
 * @return {boolean}
 */
declare function Measure(target: Target, labelKey: LabelKey, min?: number, max?: number, step?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [min]
 * @param {number} [max]
 * @param {number} [step]
 * @return {boolean}
 */
declare function VectorInput(target: Target, labelKey: LabelKey, min?: number, max?: number, step?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [min]
 * @param {number} [max]
 * @param {number} [step]
 * @return {boolean}
 */
declare function Vector(target: Target, labelKey: LabelKey, min?: number, max?: number, step?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [min]
 * @param {number} [max]
 * @param {number} [step]
 * @return {boolean}
 */
declare function SliderInput(target: Target, labelKey: LabelKey, min?: number, max?: number, step?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [min]
 * @param {number} [max]
 * @param {number} [step]
 * @return {boolean}
 */
declare function Slider(target: Target, labelKey: LabelKey, min?: number, max?: number, step?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [minX]
 * @param {number} [maxX]
 * @param {number} [minY]
 * @param {number} [maxY]
 * @param {number} [step]
 * @param {number} [paddingX]
 * @param {number} [paddingY]
 * @param {number} [height]
 * @return {boolean}
 */
declare function Point2DArea(target: Target, labelKey: LabelKey, minX?: number, maxX?: number, minY?: number, maxY?: number, step?: number, paddingX?: number, paddingY?: number, height?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [step]
 * @param {number} [paddingX]
 * @param {number} [paddingY]
 * @return {boolean}
 */
declare function Point2DInput(target: Target, labelKey: LabelKey, step?: number, paddingX?: number, paddingY?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [minX]
 * @param {number} [maxX]
 * @param {number} [minY]
 * @param {number} [maxY]
 * @param {number} [step]
 * @param {number} [paddingX]
 * @param {number} [paddingY]
 * @param {number} [height]
 * @return {boolean}
 */
declare function Point2D(target: Target, labelKey: LabelKey, minX?: number, maxX?: number, minY?: number, maxY?: number, step?: number, paddingX?: number, paddingY?: number, height?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number|Ref} rangeStart
 * @param {number|Ref} rangeEnd
 * @param {number} [min]
 * @param {number} [max]
 * @param {number} [step]
 * @param {undefined|boolean|Ref} [clamped]
 * @return {number}
 */
declare function ScrubberInput(target: Target, labelKey: LabelKey, rangeStart: number | Ref, rangeEnd: number | Ref, min?: number, max?: number, step?: number, clamped?: undefined | boolean | Ref): number;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number|Ref} rangeStart
 * @param {number|Ref} rangeEnd
 * @param {number} [min]
 * @param {number} [max]
 * @param {number} [step]
 * @param {undefined|boolean|Ref} [clamped]
 * @return {boolean|number}
 */
declare function Scrubber(target: Target, labelKey: LabelKey, rangeStart: number | Ref, rangeEnd: number | Ref, min?: number, max?: number, step?: number, clamped?: undefined | boolean | Ref): boolean | number;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {Target} list
 * @return {boolean}
 */
declare function SelectInput(target: Target, labelKey: LabelKey, list: Target): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {Target} list
 * @return {boolean}
 */
declare function Select(target: Target, labelKey: LabelKey, list: Target): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [minX]
 * @param {number} [maxX]
 * @param {number} [minY]
 * @param {number} [maxY]
 * @param {number} [height]
 * @param {number} [lineWidth]
 * @return {boolean}
 */
declare function PlotLineCanvas(target: Target, labelKey: LabelKey, minX?: number, maxX?: number, minY?: number, maxY?: number, height?: number, lineWidth?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [minX]
 * @param {number} [maxX]
 * @param {number} [minY]
 * @param {number} [maxY]
 * @param {number} [height]
 * @param {number} [lineWidth]
 * @return {boolean}
 */
declare function PlotLine(target: Target, labelKey: LabelKey, minX?: number, maxX?: number, minY?: number, maxY?: number, height?: number, lineWidth?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [min]
 * @param {number} [max]
 * @param {number} [step]
 * @param {number[]} [storeArray]
 * @param {number} [height]
 * @param {number} [interval]
 * @return {boolean}
 */
declare function MonitorCanvas(target: Target, labelKey: LabelKey, min?: number, max?: number, step?: number, storeArray?: number[], height?: number, interval?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [min]
 * @param {number} [max]
 * @param {number} [step]
 * @param {number[]} [storeArray]
 * @param {number} [height]
 * @param {number} [interval]
 * @return {boolean}
 */
declare function Monitor(target: Target, labelKey: LabelKey, min?: number, max?: number, step?: number, storeArray?: number[], height?: number, interval?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [previewW]
 * @param {number} [previewH]
 * @return {boolean}
 */
declare function FunctionPreview(target: Target, labelKey: LabelKey, previewW?: number, previewH?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @param {number} [previewW]
 * @param {number} [previewH]
 * @return {boolean}
 */
declare function Function(target: Target, labelKey: LabelKey, previewW?: number, previewH?: number): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @return {boolean}
 */
declare function WatchToggle(target: Target, labelKey: LabelKey): boolean;
/**
 * @param {string} label
 * @return {boolean}
 */
declare function ButtonInput(label: string): boolean;
/**
 * @param {string} label
 * @return {boolean}
 */
declare function Button(label: string): boolean;
/**
 * @param {string} label
 * @param {undefined|boolean|Ref} [toggled]
 * @return {boolean}
 */
declare function ToggleButtonInput(label: string, toggled?: undefined | boolean | Ref): boolean;
/**
 * @param {string} label
 * @param {undefined|boolean|Ref} [toggled]
 * @return {boolean}
 */
declare function ToggleButton(label: string, toggled?: undefined | boolean | Ref): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @return {boolean}
 */
declare function CheckboxInput(target: Target, labelKey: LabelKey): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @return {boolean}
 */
declare function Checkbox(target: Target, labelKey: LabelKey): boolean;
/**
 * Show a color picker for RGB values
 * Color values other than RGB will be converted to RGB
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @return {boolean}
 */
declare function ColorInput(target: Target, labelKey: LabelKey): boolean;
/**
 * @param {Target} target
 * @param {LabelKey} labelKey
 * @return {boolean}
 */
declare function Color(target: Target, labelKey: LabelKey): boolean;
/**
 * @param {TweakGroup} tweakGroup
 * @param {string} [folderFilter]
 * @return {boolean}
 */
declare function Tweaks(tweakGroup: TweakGroup, folderFilter?: string): boolean;
/**
 * @param {import('./tweaks.js').TweakGroup} tweakGroup
 * @return {boolean}
 */
declare function TweaksStatusBar(tweakGroup: import("./tweaks.js").TweakGroup): boolean;
/**
 * @param {string} label
 * @param {boolean|Ref} [expanded]
 */
declare function TweaksFolder(label: string, expanded?: boolean | Ref): void;
declare function EndTweaksFolder(): void;
declare function BeginScrollSection(id?: string): boolean;
declare function EndScrollSection(): void;
declare function PanelActions(id?: string): void;
declare function setPanelActions(actions: Partial<{
    save: (() => void) | null;
    baseValues: (() => Map<string, any>) | null;
    extraUnsaved: (() => number) | null;
    revert: (() => void) | null;
}>): void;
declare function bindUnloadHandler(): void;
declare function setOnUserEdit(fn: ((target: any, key: string) => void) | null): void;
declare function setOnLockToggle(fn: ((key: string) => void) | null): void;
/** @param {string} code */
declare function IsKeyDown(code: string): boolean;
/** @param {string} code @param {boolean} [preventDefault] */
declare function IsKeyPressed(code: string, preventDefault?: boolean): boolean;
/** @return {boolean} True when a GUI widget is capturing keyboard input (e.g., text field focused) */
declare function WantCaptureKeyboard(): boolean;
/** @type {Map<string, Widget>} */
declare const widgetsMap: Map<string, Widget>;
import { colors } from './styles.js';
/** @param {() => void} constructor */
declare function render(constructor: () => void): void;
declare function beginRender(): void;
declare function endRender(): void;
declare function requestRender(): void;
declare class Widget {
    /**
     * @param {number} uid
     * @param {number} parentUid
     * @param {string} type
     * @param {LabelKey} labelKey
     * @param {Target} target
     * @param {string} elType
     */
    constructor(uid: number, parentUid: number, type: string, labelKey: LabelKey, target: Target, elType: string);
    /** @type {number} */
    uid: number;
    /** @type {string} */
    type: string;
    /** @type {string} */
    elType: string;
    /** @type {LabelKey} */
    labelKey: LabelKey;
    /** @type {number} */
    parentUid: number;
    /** @type {number|string} */
    globalId: number | string;
    /** @type {Target} */
    target: Target;
    /** @type {LabelKey} */
    key: LabelKey;
    /** @type {string|null} */
    label: string | null;
    /** @type {HTMLElement} */
    $root: HTMLElement;
    /** @type {HTMLElement|SVGElement} */
    $input: HTMLElement | SVGElement;
    /** @type {HTMLElement} */
    $content: HTMLElement;
    /** @type {any} */
    value: any;
    /** @type {number} */
    n1: number;
    /** @type {number} */
    n2: number;
    /** @type {number} */
    n3: number;
    /** @type {number} */
    n4: number;
    /** @type {number} */
    n5: number;
    /** @type {number} */
    n6: number;
    /** @type {number} */
    n7: number;
    /** @type {boolean} */
    init: boolean;
    /** @type {boolean} */
    used: boolean;
    /** @type {boolean} */
    removed: boolean;
    /** @type {boolean} */
    active: boolean;
    /** @type {number} Cached tweak row state: bit 0 = unsaved, bit 1 = modified, bit 2 = revert button added */
    tweakState: number;
    /** @type {HTMLElement|null} */
    anchorParent: HTMLElement | null;
    /** @type {number} */
    zIndex: number;
    /** @type {number} */
    left: number;
    /** @type {number} */
    top: number;
    /** @type {number} */
    right: number;
    /** @type {number} */
    bottom: number;
    /** @type {number} */
    width: number;
    /** @type {number} */
    height: number;
    /** @type {Widget|null} */
    dirtyNext: Widget | null;
    /** @type {number} Bitmask: 1 = position dirty (px), 2 = position dirty (%), 4 = dimension dirty (px), 8 = dimension dirty (%) */
    dirtyFlags: number;
    /** @type {Widget|null} */
    prev: Widget | null;
    /** @type {Widget|null} */
    next: Widget | null;
}
import type { TweakGroup } from './tweaks.js';
export {};
