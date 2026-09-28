import type { Experiment, SketchParams } from "./Experiment";
import { hostProjects } from "./HostProjects";

/** Where this package's own projects sit, from the host repo's root. Used only
 *  to build include paths the shader hot-reload watcher matches against. */
const PACKAGE_PROJECTS_ROOT =
  "node_modules/@fernantastic/shaderlibrary/projects";

export type ExperimentClass = new () => Experiment;
type ExperimentConstructor = ExperimentClass & { sketchParams: SketchParams };
type ExperimentLoader = () => Promise<{ default: ExperimentConstructor }>;

export type ExperimentDefinition = {
  id: string;
  getExperimentCtor: () => Promise<ExperimentClass>;
  /** Display name read from the experiment, shown in the loader list. */
  name: string;
  /** Optional grouping shown ahead of the name. Empty when the sketch has none. */
  category: string;
  /** Creation date (`YYYYMMDD`) read from the experiment, used to sort the menu. */
  date: string;
  /** Whether this is a draft/unfinished experiment. */
  draft: boolean;
};

export interface ProjectExperimentEntry {
  id: string;
  loader: ExperimentLoader;
}

export interface ProjectDefinition {
  id: string;
  label: string;
  /** Include files (path → lazy raw-text loader) declared under `includesPath`. */
  includesLoaders: Record<string, () => Promise<string>>;
  /** Include files living beside a sketch's index.ts rather than in the shared
   *  includes/ folder, as sketch id → basename → loader. A sketch resolves its
   *  own files before the shared ones, and two sketches may hold files of the
   *  same name without colliding. */
  sketchIncludesLoaders: Record<
    string,
    Record<string, () => Promise<string>>
  >;
  /** Repo-root-relative include dir (e.g. "src/projects/hatchi/includes"),
   *  used to recognize this project's include files by path (e.g. in the
   *  shader hot-reload watcher). */
  includesRootPath: string;
  /** Texture files declared under `texturesPath`, keyed by their path relative
   *  to that folder (e.g. "math/foo.webp" → lazy URL loader). Merged into the
   *  shared texture registry — see src/utils/textures.ts. */
  textureLoaders: Record<string, () => Promise<string>>;
  /** Category names in the order they should appear, from project.json's
   *  `categories`. A category the list does not name still works — it just
   *  sorts after every named one. */
  categoryOrder: string[];
  /** Experiment entries declared under `experimentsPath`. */
  experimentEntries: ProjectExperimentEntry[];
  /** Every editable shader source in this project (its experiments' .frag/.vert
   *  and its includes), keyed by repo-root-relative path → lazy raw-text loader.
   *  Powers the code panel's tabs; unused by rendering. */
  sourceLoaders: Record<string, () => Promise<string>>;
  experimentsRootPath: string;
}

/** Strip a leading "./" and trailing "/" so declared paths compare cleanly
 *  against glob-matched relative paths. */
function normalizeRelPath(p: string): string {
  return p.replace(/^\.\//, "").replace(/\/$/, "");
}

// This package's own projects, under <package>/projects/.
const builtInMetaLoaders = import.meta.glob<{ default: Record<string, unknown> }>(
  "./projects/*/project.json",
  { import: "default" },
);

const builtInIncludeLoaders = import.meta.glob<string>(
  "./projects/*/**/*.frag",
  { query: "?raw", eager: false, import: "default" },
);

const builtInExperimentLoaders = import.meta.glob<{
  default: ExperimentConstructor;
}>("./projects/*/**/index.ts");

const builtInTextureLoaders = import.meta.glob<string>(
  "./projects/*/**/*.{webp,png,jpg,jpeg,hdr}",
  { query: "?url", eager: false, import: "default" },
);

const builtInSourceLoaders = import.meta.glob<string>(
  "./projects/*/**/*.{frag,vert,glsl}",
  { query: "?raw", eager: false, import: "default" },
);

// The host app's projects can't be globbed from inside node_modules, so the
// app registers them — see HostProjects.ts.
const host = hostProjects();

/** One project source: its metadata glob plus the sibling globs to slice
 *  includes/textures/experiments out of, tagged with where it came from. */
interface ProjectSource {
  metaLoaders: Record<string, () => Promise<any>>;
  includeLoaders: Record<string, () => Promise<string>>;
  experimentLoaders: Record<string, () => Promise<any>>;
  textureLoaders: Record<string, () => Promise<string>>;
  shaderSourceLoaders: Record<string, () => Promise<string>>;
  /** Repo-root-relative dir the project folders live in. */
  rootPath: string;
}

const projectSources: ProjectSource[] = [
  {
    metaLoaders: builtInMetaLoaders,
    includeLoaders: builtInIncludeLoaders,
    experimentLoaders: builtInExperimentLoaders,
    textureLoaders: builtInTextureLoaders,
    shaderSourceLoaders: builtInSourceLoaders,
    rootPath: PACKAGE_PROJECTS_ROOT,
  },
  {
    metaLoaders: host.projectMeta,
    includeLoaders: host.includes,
    experimentLoaders: host.experiments,
    textureLoaders: host.textures,
    shaderSourceLoaders: host.sources,
    rootPath: normalizeRelPath(host.rootPath),
  },
];

export const projects: ProjectDefinition[] = await Promise.allSettled(
  projectSources.flatMap((source) =>
    Object.entries(source.metaLoaders).map(async ([metaPath, loader]) => {
      const data = (await loader()) as Record<string, any>;
      // Both sides glob with their own relative prefix ("../projects/..." here,
      // "./projects/..." in the app), so derive the id and the sibling-path
      // prefix from the metadata path itself rather than assuming a prefix.
      const match = metaPath.match(/^(.*\/)([^/]+)\/project\.json$/);
      if (!match) throw new Error(`Could not parse project id from ${metaPath}`);
      const [, projectsDir, id] = match;

      const includesPath = normalizeRelPath(data.includesPath ?? "./includes");
      const experimentsPath = normalizeRelPath(
        data.experimentsPath ?? "./experiments",
      );
      const texturesPath = normalizeRelPath(data.texturesPath ?? "./textures");

      const includesLoaders: Record<string, () => Promise<string>> = {};
      const includesPrefix = `${projectsDir}${id}/${includesPath}/`;
      for (const [path, includeLoader] of Object.entries(
        source.includeLoaders,
      )) {
        if (path.startsWith(includesPrefix)) {
          includesLoaders[path] = includeLoader;
        }
      }

      // A sketch that splits its shader across several files — a pass chain, or
      // just a long shader broken up — keeps them in its own folder rather than
      // the project's shared includes/, so `#include "my_pass.frag"` should
      // resolve from next to index.ts.
      //
      // Keyed by sketch id rather than thrown into one flat namespace, because
      // the flat version breaks the moment you duplicate a sketch: the copy's
      // files carry the same basenames as the original's, and one of the two
      // silently wins for both. Scoped this way a sketch sees its own files
      // first, and duplicating is just copying a folder.
      //
      // shader.frag is excluded: it is loaded directly, not included.
      const sketchIncludesLoaders: Record<
        string,
        Record<string, () => Promise<string>>
      > = {};
      const sketchIncludesPrefix = `${projectsDir}${id}/${experimentsPath}/`;
      for (const [path, includeLoader] of Object.entries(
        source.includeLoaders,
      )) {
        if (!path.startsWith(sketchIncludesPrefix)) continue;
        if (path.endsWith("/shader.frag")) continue;
        const rest = path.slice(sketchIncludesPrefix.length);
        const slash = rest.indexOf("/");
        if (slash < 0) continue;
        const sketchId = rest.slice(0, slash);
        const basename = rest.slice(rest.lastIndexOf("/") + 1);
        (sketchIncludesLoaders[sketchId] ??= {})[basename] = includeLoader;
      }

      const textureLoaders: Record<string, () => Promise<string>> = {};
      const texturesPrefix = `${projectsDir}${id}/${texturesPath}/`;
      for (const [path, textureLoader] of Object.entries(
        source.textureLoaders,
      )) {
        if (path.startsWith(texturesPrefix)) {
          textureLoaders[path.slice(texturesPrefix.length)] = textureLoader;
        }
      }

      const experimentEntries: ProjectExperimentEntry[] = [];
      const experimentsPrefix = `${projectsDir}${id}/${experimentsPath}/`;
      for (const [path, experimentLoader] of Object.entries(
        source.experimentLoaders,
      )) {
        if (!path.startsWith(experimentsPrefix)) continue;
        const rest = path.slice(experimentsPrefix.length);
        const idMatch = rest.match(/^([^/]+)\/index\.ts$/);
        if (!idMatch) continue;
        experimentEntries.push({ id: idMatch[1], loader: experimentLoader });
      }

      // Re-key the shader sources from the glob's own prefix to a
      // repo-root-relative path, so the code panel can hand a path straight to
      // the dev server's save endpoint without knowing how it was globbed.
      const sourceLoaders: Record<string, () => Promise<string>> = {};
      const projectPrefix = `${projectsDir}${id}/`;
      for (const [path, loader] of Object.entries(source.shaderSourceLoaders)) {
        if (!path.startsWith(projectPrefix)) continue;
        const rest = path.slice(projectPrefix.length);
        sourceLoaders[`${source.rootPath}/${id}/${rest}`] = loader;
      }

      const def: ProjectDefinition = {
        id,
        label: data.label ?? id,
        categoryOrder: Array.isArray(data.categories)
          ? data.categories.filter((c: unknown) => typeof c === "string")
          : [],
        includesLoaders,
        sketchIncludesLoaders,
        includesRootPath: `${source.rootPath}/${id}/${includesPath}`,
        experimentsRootPath: `${source.rootPath}/${id}/${experimentsPath}`,
        textureLoaders,
        experimentEntries,
        sourceLoaders,
      };
      return def;
    }),
  ),
).then((results) => {
  for (const r of results) {
    if (r.status === "rejected") {
      console.error("Failed to load project:", r.reason);
    }
  }
  return results
    .filter(
      (r): r is PromiseFulfilledResult<ProjectDefinition> =>
        r.status === "fulfilled",
    )
    .map((r) => r.value)
    .sort((a, b) => a.id.localeCompare(b.id));
});

/**
 * Every project's `categories` list, concatenated in project order, first
 * mention wins. Sketches from all projects share one list in the loader, so
 * their categories need one order — a project naming a category another has
 * already placed does not move it.
 */
export const categoryOrder: string[] = (() => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const project of projects) {
    for (const category of project.categoryOrder) {
      if (seen.has(category)) continue;
      seen.add(category);
      out.push(category);
    }
  }
  return out;
})();

async function buildExperimentDefinition(
  id: string,
  loader: ExperimentLoader,
): Promise<ExperimentDefinition> {
  const mod = await loader();
  const Ctor = mod.default;
  const params = Ctor.sketchParams;
  return {
    id,
    getExperimentCtor: async () => Ctor,
    name: params.name,
    category: params.category ?? "",
    date: params.date,
    draft: params.draft ?? false,
  };
}

// Experiments are only discovered through a project's experimentsPath —
// there is no standalone src/experiments/ location anymore.
export const experiments: ExperimentDefinition[] = await Promise.allSettled(
  projects
    .flatMap((project) => project.experimentEntries)
    .map(({ id, loader }) => buildExperimentDefinition(id, loader)),
).then((results) => {
  for (const r of results) {
    if (r.status === "rejected") {
      console.error("Failed to load experiment:", r.reason);
    }
  }
  return results
    .filter(
      (r): r is PromiseFulfilledResult<ExperimentDefinition> =>
        r.status === "fulfilled",
    )
    .map((r) => r.value)
    .sort(
      (a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id),
    );
});
