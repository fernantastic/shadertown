# Shader Constants

[View common.frag](/docs#common) for the shared shader source.

## Mathematical and numeric constants

| Constant | Value | Meaning |
| --- | --- | --- |
| `PI` | `3.141592653589793` | Pi; a half turn in radians |
| `TAU` | `6.28318530718` | Two times pi; a full turn in radians |
| `SURF_DIST` | `0.001` | Surface-distance threshold available for raymarching and distance comparisons |
| `EPSILON` | `0.0001` | Small tolerance available for numerical comparisons and sampling |

## Rendering feature defines

| Define | Value when enabled | Availability |
| --- | --- | --- |
| `USE_SECOND_PASS` | `1` | Defined when the two-pass renderer is enabled; available in both its first and second pass |
| `USE_FRAME_FEEDBACK` | `1` | Defined when frame feedback is enabled in the standard renderer |

```glsl
#ifdef USE_FRAME_FEEDBACK
vec4 previous = texture(u_previous_frame, gl_FragCoord.xy / u_resolution);
#endif
```

## Keyboard

| Constant | Key | Browser code |
| --- | --- | --- |
| `KEY_ANY` | Aggregate of every tracked key | All codes above |
| `KEY_A` | A position on a US keyboard | `KeyA` |
| `KEY_B` | B position on a US keyboard | `KeyB` |
| `KEY_C` | C position on a US keyboard | `KeyC` |
| `KEY_D` | D position on a US keyboard | `KeyD` |
| `KEY_E` | E position on a US keyboard | `KeyE` |
| `KEY_F` | F position on a US keyboard | `KeyF` |
| `KEY_G` | G position on a US keyboard | `KeyG` |
| `KEY_H` | H position on a US keyboard | `KeyH` |
| `KEY_I` | I position on a US keyboard | `KeyI` |
| `KEY_J` | J position on a US keyboard | `KeyJ` |
| `KEY_K` | K position on a US keyboard | `KeyK` |
| `KEY_L` | L position on a US keyboard | `KeyL` |
| `KEY_M` | M position on a US keyboard | `KeyM` |
| `KEY_N` | N position on a US keyboard | `KeyN` |
| `KEY_O` | O position on a US keyboard | `KeyO` |
| `KEY_P` | P position on a US keyboard | `KeyP` |
| `KEY_Q` | Q position on a US keyboard | `KeyQ` |
| `KEY_R` | R position on a US keyboard | `KeyR` |
| `KEY_S` | S position on a US keyboard | `KeyS` |
| `KEY_T` | T position on a US keyboard | `KeyT` |
| `KEY_U` | U position on a US keyboard | `KeyU` |
| `KEY_V` | V position on a US keyboard | `KeyV` |
| `KEY_W` | W position on a US keyboard | `KeyW` |
| `KEY_X` | X position on a US keyboard | `KeyX` |
| `KEY_Y` | Y position on a US keyboard | `KeyY` |
| `KEY_Z` | Z position on a US keyboard | `KeyZ` |
| `KEY_0` | 0 on the top number row | `Digit0` |
| `KEY_1` | 1 on the top number row | `Digit1` |
| `KEY_2` | 2 on the top number row | `Digit2` |
| `KEY_3` | 3 on the top number row | `Digit3` |
| `KEY_4` | 4 on the top number row | `Digit4` |
| `KEY_5` | 5 on the top number row | `Digit5` |
| `KEY_6` | 6 on the top number row | `Digit6` |
| `KEY_7` | 7 on the top number row | `Digit7` |
| `KEY_8` | 8 on the top number row | `Digit8` |
| `KEY_9` | 9 on the top number row | `Digit9` |
| `KEY_SPACE` | Space bar | `Space` |
| `KEY_ENTER` | Main Enter / Return | `Enter` |
| `KEY_ESCAPE` | Escape | `Escape` |
| `KEY_TAB` | Tab | `Tab` |
| `KEY_BACKSPACE` | Backspace (Delete on Mac) | `Backspace` |
| `KEY_DELETE` | Forward Delete | `Delete` |
| `KEY_INSERT` | Insert | `Insert` |
| `KEY_HOME` | Home | `Home` |
| `KEY_END` | End | `End` |
| `KEY_PAGE_UP` | Page Up | `PageUp` |
| `KEY_PAGE_DOWN` | Page Down | `PageDown` |
| `KEY_ARROW_LEFT` | Left arrow | `ArrowLeft` |
| `KEY_ARROW_RIGHT` | Right arrow | `ArrowRight` |
| `KEY_ARROW_UP` | Up arrow | `ArrowUp` |
| `KEY_ARROW_DOWN` | Down arrow | `ArrowDown` |
| `KEY_SHIFT_LEFT` | Left Shift | `ShiftLeft` |
| `KEY_SHIFT_RIGHT` | Right Shift | `ShiftRight` |
| `KEY_CONTROL_LEFT` | Left Control | `ControlLeft` |
| `KEY_CONTROL_RIGHT` | Right Control | `ControlRight` |
| `KEY_ALT_LEFT` | Left Alt / Option | `AltLeft` |
| `KEY_ALT_RIGHT` | Right Alt / Option / AltGr | `AltRight` |
| `KEY_META_LEFT` | Left Windows / Command | `MetaLeft` |
| `KEY_META_RIGHT` | Right Windows / Command | `MetaRight` |
| `KEY_BACKQUOTE` | Backquote / tilde position (above Tab on a US keyboard) | `Backquote` |
| `KEY_MINUS` | Minus / underscore position | `Minus` |
| `KEY_EQUAL` | Equals / plus position | `Equal` |
| `KEY_BRACKET_LEFT` | Left square bracket position | `BracketLeft` |
| `KEY_BRACKET_RIGHT` | Right square bracket position | `BracketRight` |
| `KEY_BACKSLASH` | Backslash position | `Backslash` |
| `KEY_SEMICOLON` | Semicolon / colon position | `Semicolon` |
| `KEY_QUOTE` | Apostrophe / quotation mark position | `Quote` |
| `KEY_COMMA` | Comma / less-than position | `Comma` |
| `KEY_PERIOD` | Period / greater-than position | `Period` |
| `KEY_SLASH` | Slash / question mark position | `Slash` |
| `KEY_CAPS_LOCK` | Caps Lock | `CapsLock` |
| `KEY_NUM_LOCK` | Num Lock | `NumLock` |
| `KEY_SCROLL_LOCK` | Scroll Lock | `ScrollLock` |
| `KEY_PRINT_SCREEN` | Print Screen | `PrintScreen` |
| `KEY_PAUSE` | Pause / Break | `Pause` |
| `KEY_CONTEXT_MENU` | Context menu / Application key | `ContextMenu` |
| `KEY_INTL_BACKSLASH` | Extra ISO key between left Shift and the US Z position | `IntlBackslash` |
| `KEY_INTL_RO` | Japanese Ro key, commonly beside right Shift | `IntlRo` |
| `KEY_INTL_YEN` | Japanese yen key, commonly beside Backspace | `IntlYen` |
| `KEY_F1` | Function key F1 | `F1` |
| `KEY_F2` | Function key F2 | `F2` |
| `KEY_F3` | Function key F3 | `F3` |
| `KEY_F4` | Function key F4 | `F4` |
| `KEY_F5` | Function key F5 | `F5` |
| `KEY_F6` | Function key F6 | `F6` |
| `KEY_F7` | Function key F7 | `F7` |
| `KEY_F8` | Function key F8 | `F8` |
| `KEY_F9` | Function key F9 | `F9` |
| `KEY_F10` | Function key F10 | `F10` |
| `KEY_F11` | Function key F11 | `F11` |
| `KEY_F12` | Function key F12 | `F12` |
| `KEY_F13` | Function key F13 | `F13` |
| `KEY_F14` | Function key F14 | `F14` |
| `KEY_F15` | Function key F15 | `F15` |
| `KEY_F16` | Function key F16 | `F16` |
| `KEY_F17` | Function key F17 | `F17` |
| `KEY_F18` | Function key F18 | `F18` |
| `KEY_F19` | Function key F19 | `F19` |
| `KEY_F20` | Function key F20 | `F20` |
| `KEY_F21` | Function key F21 | `F21` |
| `KEY_F22` | Function key F22 | `F22` |
| `KEY_F23` | Function key F23 | `F23` |
| `KEY_F24` | Function key F24 | `F24` |
| `KEY_NUMPAD_0` | 0 on the numeric keypad | `Numpad0` |
| `KEY_NUMPAD_1` | 1 on the numeric keypad | `Numpad1` |
| `KEY_NUMPAD_2` | 2 on the numeric keypad | `Numpad2` |
| `KEY_NUMPAD_3` | 3 on the numeric keypad | `Numpad3` |
| `KEY_NUMPAD_4` | 4 on the numeric keypad | `Numpad4` |
| `KEY_NUMPAD_5` | 5 on the numeric keypad | `Numpad5` |
| `KEY_NUMPAD_6` | 6 on the numeric keypad | `Numpad6` |
| `KEY_NUMPAD_7` | 7 on the numeric keypad | `Numpad7` |
| `KEY_NUMPAD_8` | 8 on the numeric keypad | `Numpad8` |
| `KEY_NUMPAD_9` | 9 on the numeric keypad | `Numpad9` |
| `KEY_NUMPAD_ADD` | Numeric keypad plus | `NumpadAdd` |
| `KEY_NUMPAD_SUBTRACT` | Numeric keypad minus | `NumpadSubtract` |
| `KEY_NUMPAD_MULTIPLY` | Numeric keypad multiply | `NumpadMultiply` |
| `KEY_NUMPAD_DIVIDE` | Numeric keypad divide | `NumpadDivide` |
| `KEY_NUMPAD_DECIMAL` | Numeric keypad decimal separator | `NumpadDecimal` |
| `KEY_NUMPAD_ENTER` | Numeric keypad Enter | `NumpadEnter` |
| `KEY_NUMPAD_EQUAL` | Numeric keypad equals | `NumpadEqual` |
| `KEY_NUMPAD_COMMA` | Numeric keypad comma | `NumpadComma` |

## Mouse

| Constant | Button |
| --- | --- |
| `MOUSE_ANY` | Aggregate of every tracked mouse button, including primary touch |
| `MOUSE_LEFT` | Left / primary mouse button; primary touch or pen contact |
| `MOUSE_MIDDLE` | Middle mouse button / wheel click |
| `MOUSE_RIGHT` | Right / secondary mouse button |
| `MOUSE_BACK` | Back side button |
| `MOUSE_FORWARD` | Forward side button |

## Counts

| Constant | Value | Meaning |
| --- | --- | --- |
| `KEY_COUNT` | 121 | Number of individual tracked keys; |
| `MOUSE_COUNT` | 5 | Number of individual mouse buttons;|


## Shadertoy compatibility
| Macro | Expansion or value | Meaning |
| --- | --- | --- |
| `iResolution` | `vec3(u_resolution, 1.0)` | Render resolution with pixel aspect 1 |
| `iTime` | `u_time` | Shader playback time in seconds |
| `iTimeDelta` | `(1.0 / 60.0)` | Fixed simulated frame duration; does not measure actual frame time |
| `iFrame` | `int(u_time * 60.0)` | Frame number estimated from shader time at 60 frames per second |
| `iFrameRate` | `60.0` | Fixed compatibility frame rate |
| `iMouse` | `vec4(u_mouse * u_resolution, (u_mouseButton > 0.5 ? 1.0 : -1.0) * u_mouse * u_resolution)` | Current pointer position in pixels in xy; signed current position in zw, positive while held and negative otherwise |
| `iDate` | `vec4(2026.0, 0.0, 1.0, u_time)` | Placeholder date with shader time in w; does not read the current calendar date |
| `iSampleRate` | `44100.0` | Fixed compatibility sample rate; does not measure an audio source |
