# Zplane

A browser-based FDM slicer. Prepare a plate, compare print settings, inspect the resulting paths and export G-code or a 3MF model for Bambu Studio. Models, settings and generated files stay in your browser. There is no backend, account or API key.

![The Zplane workspace with the Helix Vase sample](docs/workspace.png)

## Run locally

Use Node.js 22.12 or newer and npm. A browser with WebGL 2, WebAssembly and workers is required.

```sh
npm ci
npm run dev
```

For the production build and offline cache, run the following and open the local URL printed by Vite.

```sh
npm run build
npm run preview
```

Serve the contents of `dist/` at the origin root via HTTPS or localhost. Use the correct MIME types for JS and WASM. The production service worker caches application assets including the engine after the first successful online load. Close open tabs to activate a newer build. The development server skips this cache. The editor stores its last project in IndexedDB per origin. Download a project file before changing hosts, clearing site data or relying on private browsing.

## First slice

1. Orbit the Helix Vase or use the project name menu to open the sample library. Try the calibration cube for a quick slice. Dropping a model onto the unchanged starter vase replaces it. Later imports add objects to the plate.
2. Choose a printer, nozzle, material, temperatures and filament price. The in-app price field uses USD per kilogram. On phones, open the bottom settings sheet.
3. Select a preset or use **Compare Presets** to run three slices with the current plate. Optional time and filament limits highlight the finest preset that fits. Selecting a result applies its layer height, wall count, speed and infill density.
4. Select **Slice Plate**. Scrub through layers, isolate one, and toggle travel, walls, fill, supports and adhesion paths. The only generated G-code available for export is for the last successful slice of the current plate and settings.
5. Inspect the machine details and G-code before any physical print. **Save Project** creates a portable `.zplane` file containing models, transforms and settings. STL and 3MF exports contain visible geometry only.

![Trefoil Knot at layer 231 and 272% zoom](docs/preview.png)

## Printer profiles

![Printer picker with Creality and Bambu Lab profiles](docs/printers.png)

The printer picker groups machines by manufacturer. The selected profile sets the build volume and available nozzles. Switching to a different named machine applies its default retraction. Check your filament settings again if temperatures were limited by the new profile.

| Printer | Build volume in mm | Output |
| --- | --- | --- |
| [Creality Ender-5 Pro](https://store.creality.com/ca/blogs/all/ender-series-3d-printers-parameter-comparison) | 220 × 220 × 300 | Generic Marlin G-code |
| [Creality K1](https://www.creality.com/support/creality-k1-3d-printer) | 220 × 220 × 250 | Klipper G-code for the stock single-filament machine |
| [Bambu Lab A1](https://cdn1.bambulab.com/documentation/quick-start-a75adcb1d5d5e/Quick%20Start%20Guide%20for%20A1.pdf) | 256 × 256 × 256 | 3MF geometry for Bambu Studio |
| [Bambu Lab A1 mini](https://cdn1.bambulab.com/documentation/quick-start-f507128172bdf/Quick%20start%20guide%20-%20A1%20mini-EN.pdf) | 180 × 180 × 180 | 3MF geometry for Bambu Studio |

For the K1, verify that the printer has the `START_PRINT` and `END_PRINT` macros used by [Creality Print](https://github.com/CrealityOfficial/CrealityPrint/blob/master/resources/profiles/Creality/machine/Creality%20K1%200.4%20nozzle.json). For the A1 series, preview the plate in Zplane, then open the 3MF in Bambu Studio, choose your machine and material, and slice again. Zplane settings, supports and toolpaths are excluded from that file. Final estimates may differ.

The [Creality](https://www.creality.com/images/header/creality-logo-black.svg) and [Bambu Lab](https://store.bblcdn.com/static/bambu_logo__1_110x.svg) logos are bundled locally for offline use and belong to their respective owners.

## Workspace themes

Press **T** or open the palette next to **Import**. Try **Studio**, **Graphite**, **Blueprint** or **Sage** directly on your current plate. **Follow System** uses Studio in light mode and Graphite in dark mode. The preference stays in this browser, separate from project files. Filament and toolpath colors stay the same across themes.

![Graphite workspace with the theme picker open](docs/themes.png)

## Controls

| Action | Control |
| --- | --- |
| Orbit, pan, zoom | Drag, Shift + drag, scroll or pinch |
| Frame a part | Double-click it or press `.` |
| Reset View | `F` |
| Axis-aligned view | Click a cube face or use View Options |
| Select, move, rotate, scale | `V`, `M`, `R`, `S` |
| Lay a surface on the bed | Rotate → Lay on Face → click a flat surface |
| Arrange, duplicate, remove | `A`, Ctrl/⌘ + D, Delete |
| Undo, redo | Ctrl/⌘ + Z, Ctrl/⌘ + Shift + Z |
| Open, save project | Ctrl/⌘ + O, Ctrl/⌘ + S |
| Slice or export | Ctrl/⌘ + Enter |
| Step through layers | Up and down arrows |
| Workspace Guide | `?` |

Move coordinates are in millimeters from the front-left corner. Rotation uses degrees, and scale is a percentage of the original mesh. In Move mode drag the part across the plate. In Rotate mode drag horizontally to spin it around Z. In Scale mode drag vertically to resize. Drag empty space to orbit. View Options also contains a visual check for downward slopes beyond 45°.

## Scope and limits

- The current engine targets a rectangular bed, a single extruder, 1.75 mm filament and a front-left XY origin. The Ender and CR-10 profiles use generic Marlin start and end commands. Custom Marlin accepts other bed dimensions. There is no direct printer connection.
- No physical printer has been used to validate these profiles. Confirm dimensions, firmware behavior, homing, machine limits, temperatures, leveling requirements, prime routine and relative extrusion before using an export. The generic startup homes the machine and does not supply a machine-specific leveling routine.
- Time, mass and cost are estimates. Heating, calibration, actual acceleration limits and filament density can affect real results. Preview colors represent path roles. Extrusions use the slicer’s path widths and the configured layer height. Their shape is approximate. Thin lines indicate travel without extrusion. Overlap checks use object bounds. Inspect the preview for intersections and unsupported regions.
- STL and OBJ coordinates are interpreted as millimeters with Z up. 3MF uses declared units and transforms. Meshes within one file are merged. Textures, material assignments and proprietary slicer settings are omitted.
- Current limits include 128 MiB per input model, 256 MiB per project file, 2 million plate triangles, 5,000 layers and 5 million preview moves. Large jobs can exhaust browser memory earlier, particularly on phones.

## Development

```sh
npm test
npx playwright install chromium
npm run test:browser
```

The browser test builds and serves the app on a temporary local port, waits for the offline cache, disconnects the browser from the network and exercises editing, recovery, STL and 3MF exports and imports, project files, slicing, comparison, preview, download and phone-sized controls. To exercise an existing server, set `URL` when invoking `node tests/browser.mjs`.

- `src/scene.ts` contains the Three.js viewport, model interaction and layer renderer.
- `src/project.ts` provides the transform and placement calculations shared by the viewport and slicer.
- `src/engine/` adapts the local WASM kernel and translates its output into toolpath data and Marlin or Klipper G-code.
- `src/io/` handles mesh formats, project serialization and IndexedDB.
- `src/models/` contains six original procedural meshes and geometry tests.
- `scripts/` generates the production cache and third-party notices.

## Engine and distribution

Zplane uses [three-slicer](https://github.com/kimgh06/Three_Slicer) 0.4.5, an OrcaSlicer-derived WASM kernel. It is a separate implementation with different behavior from desktop OrcaSlicer. Its package declares AGPL-3.0-or-later. The build copies dependency notices to `dist/notices.txt`. Review license terms and corresponding source availability before distribution or public hosting. This workspace has no public deployment or project-wide license selection.
