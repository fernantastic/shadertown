import type * as Monaco from "monaco-editor";
import { registerGlsl } from "./glslLanguage";

let monacoPromise: Promise<typeof Monaco> | null = null;

export async function loadMonaco(intellisenseEnabled: boolean): Promise<typeof Monaco> {
  if (!monacoPromise) {
    monacoPromise = (async () => {
      // editor.api rather than editor.main: the full bundle pulls in every
      // built-in language's tokenizer and worker, none of which apply here.
      // Explicit .js — monaco's exports map is a literal "./*": "./*", so it
      // does no extension resolution of its own.
      const monaco = await import("monaco-editor/esm/vs/editor/editor.api.js");
      // editor.api brings the core cursor commands but not the word ones, so
      // Alt+Left/Right reached no Monaco handler at all and fell through to the
      // hidden textarea's own native word-jump — which moves a caret Monaco
      // then has to reconcile with its cursor, hence the jumping being almost
      // but not quite right. This registers the real commands (and with them
      // Alt+Shift+Arrow to select by word, and Alt+Backspace to delete one).
      // Imported rather than reimplemented: word boundaries are the editor's
      // `wordSeparators` option, not something worth guessing at again here.
      await import(
        "monaco-editor/esm/vs/editor/contrib/wordOperations/browser/wordOperations.js"
      );
      await import("monaco-editor/esm/vs/editor/contrib/hover/browser/hoverContribution.js");
      await import("monaco-editor/esm/vs/editor/contrib/folding/browser/folding.js");
      await import("monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching.js");
      const { default: EditorWorker } = await import(
        "monaco-editor/esm/vs/editor/editor.worker.js?worker"
      );
      // Monaco refuses to start without a worker factory, even when the only
      // language in play is a Monarch grammar that needs no worker of its own.
      (self as any).MonacoEnvironment = { getWorker: () => new EditorWorker() };
      if (intellisenseEnabled) {
        await (await import('./intellisense')).loadExperimentalIntellisense();
      }
      registerGlsl(monaco as unknown as typeof Monaco);
      return monaco as unknown as typeof Monaco;
    })();
  }
  return monacoPromise;
}
