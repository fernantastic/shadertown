# Keyboard Shortcuts

These shortcuts apply while the code editor has focus. Ctrl means Control; Cmd and Option refer to Mac keys. A comma between shortcuts means press them in sequence. Browser or operating system shortcuts may take precedence.

## Compile, search, and comments

| Action | Windows / Linux | Mac |
| --- | --- | --- |
| Compile the current buffer | Ctrl+Enter | Cmd+Enter |
| Save the sketch, when its save control is enabled | Ctrl+S | Cmd+S |
| Search the current file | Ctrl+F | Cmd+F or Ctrl+F |
| Next search match, with the search field focused | Enter | Enter |
| Previous search match, with the search field focused | Shift+Enter | Shift+Enter |
| Close search | Escape | Escape |
| Toggle line comments for the current line or selection | Ctrl+/ | Cmd+/ or Ctrl+/ |

The save shortcut saves the sketch through its save control; it does not trigger the separate save-code control.

## Definitions

Definition navigation requires IntelliSense to be enabled in the app settings. It works independently of the code suggestions and explain code checkboxes. Only definitions in the current file are navigation targets.

| Action | Windows / Linux | Mac |
| --- | --- | --- |
| Jump to the identifier's definition | Ctrl+Down | Cmd+Down |
| Return to the previous navigation location | Ctrl+Up | Cmd+Up or Ctrl+Up |
| Show links for visible identifiers | Hold Ctrl | Hold Cmd |
| Follow a definition link | Ctrl+click | Cmd+click |
| Jump using Monaco's definition action | F12 or Ctrl+F12 | F12 or Cmd+F12 |
| Peek at a definition | Alt+F12 | Option+F12 |
| Open the definition using Monaco's side action | Ctrl+K, F12 or Ctrl+K, Ctrl+F12 | Cmd+K, F12 or Cmd+K, Cmd+F12 |
| Follow a focused definition link in an explanation popup | Enter or Space | Enter or Space |

Return navigation preserves the caret, selection, and scroll position, including after moving around a definition. Editing the file or switching files clears its navigation history. Cmd+Up and Cmd+Down are reserved for definition navigation, overriding Monaco's document start/end movement on Mac.

When a definition peek is open, Enter opens its selected result; F4/F12 and Shift+F4/Shift+F12 move through results. Ctrl+K, F2 (Cmd+K, F2 on Mac) switches focus between the peek editor and results. Escape or Shift+Escape closes the peek.

## Editing and selection

| Action | Windows / Linux | Mac |
| --- | --- | --- |
| Copy / cut / paste | Ctrl+C / Ctrl+X / Ctrl+V | Cmd+C / Cmd+X / Cmd+V |
| Undo | Ctrl+Z | Cmd+Z |
| Redo | Ctrl+Y or Ctrl+Shift+Z | Cmd+Shift+Z |
| Select all | Ctrl+A | Cmd+A |
| Move one character or visual line | Arrow keys | Arrow keys |
| Extend selection | Shift+Arrow | Shift+Arrow |
| Move by word | Ctrl+Left/Right | Option+Left/Right |
| Select by word | Ctrl+Shift+Left/Right | Option+Shift+Left/Right |
| Move to line start/end | Home / End | Home / End or Cmd+Left/Right |
| Select to line start/end | Shift+Home/End | Shift+Home/End or Cmd+Shift+Left/Right |
| Move to document start/end | Ctrl+Home/End | See the definition-navigation note above |
| Select to document start/end | Ctrl+Shift+Home/End | Cmd+Shift+Up/Down |
| Move one page | PageUp/PageDown | PageUp/PageDown |
| Select one page | Shift+PageUp/PageDown | Shift+PageUp/PageDown |
| Extend selection one visual line, alternative binding | Ctrl+Shift+Up/Down | Shift+Up/Down |
| Insert indentation | Tab | Tab |
| Remove indentation | Shift+Tab | Shift+Tab |
| Delete previous character | Backspace or Shift+Backspace | Backspace, Shift+Backspace, Ctrl+Backspace, or Ctrl+H |
| Delete next character | Delete | Delete, Ctrl+Delete, or Ctrl+D |
| Delete previous word | Ctrl+Backspace | Option+Backspace |
| Delete next word | Ctrl+Delete | Option+Delete |
| Clear selection or secondary cursors | Escape or Shift+Escape | Escape or Shift+Escape |
| Extend a rectangular selection by character/line | Ctrl+Shift+Alt+Arrow on Windows | Cmd+Shift+Option+Arrow |
| Extend a rectangular selection by page | Ctrl+Shift+Alt+PageUp/PageDown on Windows | Cmd+Shift+Option+PageUp/PageDown |
| Scroll one page without moving the caret | Alt+PageUp/PageDown | Cmd+PageUp/PageDown |
| Scroll one line without moving the caret | Ctrl+Up/Down when IntelliSense is disabled | Ctrl+PageUp/PageDown |

Linux does not bind the Ctrl+Shift+Alt rectangular-selection shortcuts. In Monaco's column selection mode, Shift+Arrow and Shift+PageUp/PageDown extend a rectangular selection.

Mac also supports Ctrl+B for left, Ctrl+P/N for up/down, Ctrl+A/E for line start/end, and Ctrl+Shift+A/E to select to line start/end. Ctrl+F opens the app's code search. On keyboards without dedicated Home, End, PageUp, PageDown, or forward Delete keys, use the keyboard's corresponding Fn combinations.

## Suggestions, snippets, and parameter hints

These shortcuts are contextual: they act on the open suggestion list or parameter hints. Ctrl/Cmd+Down and Ctrl/Cmd+Up remain reserved for definition navigation while the editor text has focus; use plain arrows to browse suggestions.

| Action | Windows / Linux | Mac |
| --- | --- | --- |
| Open suggestions | Ctrl+Space or Ctrl+I | Ctrl+Space, Option+Escape, or Cmd+I |
| Focus a suggestion or toggle its details | Ctrl+Space or Ctrl+I | Ctrl+Space or Cmd+I |
| Next / previous suggestion | Down / Up | Down/Up or Ctrl+N/P |
| Next / previous suggestion page | PageDown/PageUp or Ctrl+PageDown/PageUp | PageDown/PageUp or Cmd+PageDown/PageUp |
| Accept a suggestion | Tab or Enter | Tab or Enter |
| Accept its alternative insertion | Shift+Tab or Shift+Enter | Shift+Tab or Shift+Enter |
| Switch focus between suggestions and details | Ctrl+Alt+Space | Ctrl+Option+Space |
| Toggle suggestion explain mode | Ctrl+/ | Cmd+/ |
| Close suggestions | Escape or Shift+Escape | Escape or Shift+Escape |
| Next / previous snippet placeholder | Tab / Shift+Tab | Tab / Shift+Tab |
| Leave snippet mode | Escape or Shift+Escape | Escape or Shift+Escape |
| Show parameter hints | Ctrl+Shift+Space | Cmd+Shift+Space |
| Next / previous function signature | Down/Up or Alt+Down/Up | Down/Up, Option+Down/Up, or Ctrl+N/P |
| Close parameter hints | Escape or Shift+Escape | Escape or Shift+Escape |

Tab on a function suggestion inserts an opening parenthesis and starts parameter hints. Enter accepts a suggestion when it makes a text edit and acceptance on Enter is enabled; otherwise it inserts a newline. The app's line-comment shortcut takes precedence over suggestion explain mode when both match.

## Diagnostics and focused hover popups

| Action | Windows / Linux | Mac |
| --- | --- | --- |
| Next / previous diagnostic | F8 / Shift+F8 | F8 / Shift+F8 |
| Next / previous diagnostic in the current file | Alt+F8 / Shift+Alt+F8 | Option+F8 / Shift+Option+F8 |
| Show or focus a Monaco hover | Ctrl+K, Ctrl+I | Cmd+K, Cmd+I |
| Scroll a focused hover | Arrow keys | Arrow keys |
| Scroll a focused hover by page | PageUp/PageDown or Alt+Up/Down | PageUp/PageDown or Option+Up/Down |
| Go to the start/end of a focused hover | Home/End or Ctrl+Up/Down | Home/End or Cmd+Up/Down |
| Close diagnostic navigation | Escape or Shift+Escape | Escape or Shift+Escape |
| Dismiss an error hover or cancel an active editor operation | Escape | Escape |
| Cancel an open numeric scrubber and restore its value | Escape | Escape |
| Apply a scrubber value field and leave the field | Enter | Enter |
| Promote a scrubbed value to a uniform, with its name field focused | Enter | Enter |

Monaco hover commands apply to its diagnostic hover, when available. The app's explain-code popups follow their own display settings.
