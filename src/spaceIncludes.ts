export const spaceIncludePrefix = "space/";
export const spaceIncludeFilename = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}\.frag$/;

export type SpaceInclude = { name: string; source: string; editable: boolean; cid: string };

export const sketchIncludeFiles: Record<string, Record<string, string>> = {};

export function registerSpaceIncludes(id: string, includes: Record<string, string> = {}): void {
  const files = sketchIncludeFiles[id] ??= {};
  for (const name of Object.keys(files)) {
    if (name.startsWith(spaceIncludePrefix)) delete files[name];
  }
  Object.assign(files, includes);
}

export function referencedSpaceIncludes(source: string): string[] {
  return Array.from(source.matchAll(/^[\t ]*#include\s+["<](space\/[^">]+)[">]/gm), match => match[1]);
}
