# Open Cartoon Studio

A browser-based 3D cartoon animation studio prototype built with React, TypeScript, Vite, Tailwind CSS, and Three.js. Scenes and imported 3D models are stored locally in the browser via IndexedDB.

## Features

- **Interactive 3D Viewport**: Orbit/pan/zoom camera, perspective presets, transform gizmos (translate/rotate/scale), world/local space, grid toggle, and WebGL context-loss recovery.
- **Procedural Cartoon Character & Rigging**: Organic SDF-generated procedural humanoid mesh with a 40-bone humanoid skeleton (`+Y` up, `+Z` forward, `+X` anatomical left, `-X` anatomical right), proportions presets, and hand gestures.
- **IK, Physics & Secondary Motion**: Two-bone IK targets and pole controls, analytical self-collision and joint-limit solver (V0.8), plus deterministic balance, foot grounding, gravity, inertia, and secondary motion (V0.9).
- **Facial Animation**: Blendable emotion expressions, independent eye/mouth keyframing, 3D gaze target tracking, procedural blink/saccades/micro-expressions, and phoneme lip-sync tracks.
- **Timeline & Animation Clips**: Keyframe tracks (linear/smooth/step interpolation), built-in and custom clip layers, live A↔B clip blending, and baking.
- **GLB / GLTF Import & Local Persistence**: Import `.glb`/`.gltf` models with binary caching in IndexedDB, debounced autosave with write serialization, safe reference-aware asset cleanup, unsaved-change protection, and JSON export/import with schema migration (V1–V5 → V6).

## Tech Stack

- **UI**: React 19, Tailwind CSS v4, Lucide Icons
- **3D Engine**: Three.js
- **Language & Tooling**: TypeScript (`strict: true`), Vite, Bun (`bun.lock`)
- **Storage**: Browser IndexedDB (projects + GLB/GLTF binary assets)

## Getting Started

Install dependencies using Bun (the repository lockfile is `bun.lock`):

```bash
bun install
```

### Development Commands

| Command | Description |
| --- | --- |
| `bun run dev` | Start the Vite development server on port `3000` |
| `bun run build` | Build the production bundle into `dist/` |
| `bun run preview` | Preview the production build locally |
| `bun run lint` | Run TypeScript type-checking (`tsc --noEmit`) |
| `bun run clean` | Remove the `dist/` build directory |

`npm run <script>` can also be used once dependencies are installed.

## Data Storage & Portability

- Projects and imported GLB/GLTF model binaries are saved locally inside your browser's IndexedDB database (`open-cartoon-studio-db`).
- JSON scene exports (`.ocs.json`) store scene hierarchy, keyframes, clips, proportions, facial data, and physics settings. Imported GLB/GLTF mesh binaries are **not** embedded in JSON exports and only reload if the binary asset is cached in the same browser.
- When deleting saved projects or replacing scenes, binary assets are only removed when no other saved project or open scene still references them.

## License

No open-source license file has been added yet. Confirm the intended license (e.g., MIT, Apache-2.0, GPL-3.0) before distributing or publishing source derivatives.
