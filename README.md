# Rest of Us

A static web editor for shader sketches.

## Development

Requirements: Node.js 20+ and pnpm.

~~~bash
pnpm install
pnpm dev
~~~

Open the URL printed by Vite, normally http://localhost:3001.

Other commands:

~~~bash
pnpm typecheck
pnpm build
pnpm preview
~~~

## Textures

Texture manifests are stored with the code that owns them:

- src/shaderlibrary/assets/shaderlibrary-assets.json — the complete, unpruned
  ShaderLibrary texture manifest.
- src/projects/restofus/assets/local-assets.json — reserved for Rest of Us
  project textures.

The manifest contains an R2 base URL and relative texture paths. Texture files
are hosted externally in Cloudflare R2; they are not fetched into the
repository or managed through a fetch step.

## ShaderLibrary

The ShaderLibrary is vendored in src/shaderlibrary/ and is used directly by
the Vite configuration. Three.js is optional. Sketches that need it can use
the extensions/threejspass extension; particles and ThreeWebGPU depend on
that extension.

## Repository structure

~~~text
src/
├── main.ts
├── projects/
│   └── restofus/
│       ├── project.json
│       ├── assets/
│       ├── includes/
│       ├── textures/
│       └── experiments/
└── shaderlibrary/
    ├── assets/
    ├── extensions/
    ├── includes/
    └── tweaking/
~~~

Each experiment normally contains an index.ts sketch and one or more shader
files.


## Acknowledgments

* Scaffolding code was created with Codex and Claude. 

Inspired by:
* [Fragcoord.xyz by Xor](https://fragcoord.xyz/)
* [Shadertoy](https://shadertoy.com)

See [THIRD_PARTY.md](THIRD_PARTY.md) for acknowledgments of included third party source code.

## Licensing

Original Rest of Us source code and assets under `src/projects/restofus/` are
licensed under MIT in `src/projects/restofus/LICENSE`. Original ShaderLibrary
source code and assets under `src/shaderlibrary/` are covered by
`src/shaderlibrary/LICENSE`. Third-party code and assets retain the licenses
listed in `THIRD_PARTY.md` and their accompanying files.
