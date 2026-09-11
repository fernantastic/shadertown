import type { Plugin } from "vite";
export interface ShaderLibraryOptions { projects?: string; buildTarget?: string; }
export default function shaderLibrary(options?: ShaderLibraryOptions): Plugin;
