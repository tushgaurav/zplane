# Zplane

A browser-based FDM slicer. Check, orient, cut and repair models, lay out one or many build plates, pick a printer and filament from OrcaSlicer's libraries, compare print settings, inspect the resulting paths, add pauses and filament changes, and export G-code or a 3MF model for Bambu Studio. It also opens G-code from other slicers for a layer-by-layer look. Models, settings and generated files stay in your browser. There is no backend, account or API key.

Zplane also runs as a [desktop app](#desktop-app) for macOS, Windows and Linux. It is the same workspace in its own window, and it slices with the OrcaSlicer installed on the computer.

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

A copy served from `localhost` can also reach network printers in Firefox and Safari, which block that from the hosted site. See [Network printers](#network-printers).

Serve the contents of `apps/web/dist/` at the origin root via HTTPS or localhost. Use the correct MIME types for JS and WASM. The production service worker caches application assets including the engine after the first successful online load. Close open tabs to activate a newer build. The development server skips this cache. The editor stores its last project in IndexedDB per origin. Download a project file before changing hosts, clearing site data or relying on private browsing.

## Desktop app

The desktop app is the website's workspace in an Electron window, with three differences that matter for printing.

- **It slices with OrcaSlicer.** Zplane runs the OrcaSlicer installed on the computer from its command line, so the G-code is OrcaSlicer's own. The website's WASM engine is not used. Install [OrcaSlicer](https://github.com/OrcaSlicer/OrcaSlicer/releases/latest) 2.0 or newer first; 2.5.3 is the version this was built and tested with. Zplane looks in the usual places, and **OrcaSlicer…** in the app menu (Help on Windows and Linux) shows what it found or lets you choose a copy. Zplane only reads OrcaSlicer's presets. It never changes OrcaSlicer's own settings folder.
- **It builds on OrcaSlicer's profiles.** A slice starts from OrcaSlicer's profile for the printer, layer height and filament, including the vendor's start and end G-code and machine limits, and every value shown in Zplane is written on top. The printer dialog names the profile in use. **Saved Presets → Browse Process Library → OrcaSlicer on This Computer** lists the process presets of the installed OrcaSlicer for the current printer, your own first, and imports one with all of its values. Settings Zplane has no control for stay as the preset has them.
- **Projects are files.** **Save** writes a `.zplane` file and **Save As** another one, the title bar shows the file and whether it has unsaved changes, **Open Recent** lists the last ten files, and `.zplane`, STL, OBJ, 3MF and G-code files open with Zplane from Finder or Explorer. Opening another project asks first when the current file lacks your latest changes. The working project is still stored after every change and comes back when the app starts.

Network printers need no browser permissions or `cors_domains` entry: the app talks to them directly, so the [Browser access](#browser-access) section does not apply.

Run it from the repository:

```sh
npm ci
npm run desktop          # the app with hot reload, for development
npm run desktop:pack     # an unpacked app in apps/desktop/release/
npm run desktop:dist     # installers: dmg and zip, NSIS, AppImage and deb
```

Builds are not signed or notarized, so macOS and Windows warn on first launch, and there is no automatic update. Only the macOS build has been run. The Windows and Linux builds and the release workflow in `.github/workflows/desktop.yml` are untested.

## First slice

1. Orbit the Helix Vase or use the project name menu to open the sample library. Try the calibration cube for a quick slice. Dropping a model onto the unchanged starter vase replaces it. Later imports add objects to the plate.
2. Choose a printer, nozzle, material, temperatures and filament price. Prices are per kilogram in your region's currency, India by default. On phones, open the bottom settings sheet.
3. Select a preset or use **Compare Presets** to run three slices with the current plate. Optional time and filament limits highlight the finest preset that fits. Selecting a result applies its layer height, wall count, speed and infill density.
4. Select **Slice Plate**. Scrub through layers, isolate one, and toggle travel, walls, fill, supports and adhesion paths. Each plate keeps its own slice until the plate or the settings change, and only that slice can be exported.
5. Inspect the machine details and G-code before any physical print. **Save Project** creates a portable `.zplane` file containing models, transforms and settings. STL and 3MF exports contain visible geometry only.

![Trefoil Knot at layer 231 and 272% zoom](docs/preview.png)

## Build plates

![Three build plates with the All Plates summary open](docs/plates.png)

The plate strip on the right of the viewport holds up to 24 plates. Each has a thumbnail, a dot once it is sliced and a warning color when something is off the bed. All plates sit side by side in one workspace, each with its name in front of it, and the active one is outlined. Zoom out to see them all. Click a plate or one of its objects in the view, click its thumbnail, or press `[` and `]` to switch. With Move selected, drag an object onto another plate to move it there. **Add Plate** adds an empty one, and **Plate Options** renames, duplicates, reorders, deletes or clears a plate.

- **Make Copies** on an object adds any number of copies and arranges them. Copies that do not fit go to new plates, and **Fill This Plate** picks the largest count that fits on the current one.
- **Move to Plate** sends an object to another plate or a new one with its rotation and scale.
- **All Plates** lists every plate with its time, filament and cost, adds them up, and has **Slice All Plates** and **Export All G-Code**, which downloads one file per plate in a zip. For Bambu Lab printers it exports the plates as 3MF.

Every plate prints with the same printer, filament and print settings. Plates travel inside `.zplane` project files, the autosave and the project library. Projects saved before plates existed open as one plate.

## Model tools

Open **Tools** next to the object list, right-click a model, or use the shortcut. Each tool works on the selected object in a background worker and replaces it in one undo step.

![Auto Orient comparing orientations of the Trefoil Knot](docs/auto-orient.png)

| Tool             | Shortcut | What it does                                                                                                                                                                                             |
| ---------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Print Check      | `P`      | Reports placement, open or non-manifold edges, first-layer contact and overhang area, with contact and overhang faces colored on a preview you can flip over.                                            |
| Auto Orient      | `O`      | Tries the model's own axes and its largest flat faces, then ranks them for balance, less overhang, more contact or lower height. An orientation with no flat bed contact never outranks one that has it. |
| Measure          | `D`      | Click two points on any model for the distance and its X, Y and Z parts. Hold Shift or switch on **Snap to vertices** to pick exact corners.                                                             |
| Cut              | `C`      | Splits a closed solid at a height, seals both faces, and keeps both pieces or one. The lower piece can be flipped onto its cut face.                                                                     |
| Split to Objects |          | Turns each disconnected shell into its own object, keeping position, rotation and scale.                                                                                                                 |
| Mesh Repair      |          | Welds corners that differ by rounding, removes duplicate and collapsed faces, fixes inverted or inconsistent winding and can patch small flat holes.                                                     |

![Cutting the Spur Gear at half height](docs/cut.png)

### Shapes, text and combining models

Open **Objects** → **Add Shape** (or **Add Shape** on an empty plate) to place a Box, Cylinder, Sphere, Cone, Torus or Tube with sizes in millimeters. A cone with a top diameter above zero becomes a frustum. **Add 3D Text** extrudes one line of text. Letter height is the height of a capital letter, and the text lies flat so it reads from above.

| Tool     | What it does                                                                                                                                                                                                                                    |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Boolean  | Combines the selected object with another object on the plate: **Union** merges them, **Subtract** cuts the other object's shape out, **Intersect** keeps only the shared space. The other object is removed unless **Keep Tool Object** is on. |
| Mirror   | Flips the selected object across X, Y or Z through its center. A rotated object has its rotation and scale applied to the mesh.                                                                                                                 |
| Simplify | Reduces the triangle count to a target while keeping the surface closed. Fine details smaller than the removed triangles may soften.                                                                                                            |

Objects always rest on the bed, so Boolean has its own **Tool base height** and **Center on target** controls that apply only to that operation. A tool shorter than its target starts halfway into the top, which is what a raised or engraved label needs: add a box and some text, select the box, open **Boolean**, choose the text as the tool object, then **Union** or **Subtract**. Boolean and Simplify need closed solids, so run Mesh Repair first if they report open edges. 3D Text uses the Helvetiker Bold typeface under the MgOpen license. It covers Latin letters without accents, digits, common symbols and Greek.

Repair previews every change before you apply it. A cavity keeps facing inward and a body embedded in another keeps facing outward. If a whole hollow model was exported inside out, the cavity turns with it. Checks do not detect self-intersections. Cut needs a closed solid, so run Mesh Repair first if it reports open edges.

## Print settings

Under the three built-in presets, **Saved Presets** stores your own process settings in this browser. A preset holds layer, wall, infill, support, speed, cooling and retraction values for one nozzle size. It never changes the printer, filament or temperatures. Export a preset as JSON to move it to another browser or share it, and import it there.

![Expert Settings with its search box and sections](docs/expert-settings.png)

**Expert Settings** holds 56 more values in nine sections, with a search box. Values you change are stored as overrides and travel with projects and presets. The button is highlighted while any override is active, and a setting that has no effect with the current choices says why.

| Section   | Settings                                                                                                                                 |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Quality   | First layer height, line widths, seam position, scarf seam and its length, ironing spacing, flow and speed                               |
| Walls     | Spiral vase, classic or Arachne wall generator, wall order, outer and inner line width, thin wall detection, one wall on the first layer |
| Infill    | Angle, overlap with the walls, line widths for top, sparse and solid infill                                                              |
| Speed     | Outer and inner walls, sparse and solid infill, supports, first layer, first layer infill, bridges, gap fill                             |
| Travel    | Retraction speed, Z-hop, minimum travel for a retraction, avoid crossing walls, reduce infill retraction, shorten infill travel          |
| Supports  | Build plate only, top gap, interface layers and spacing, XY distance, grid spacing, tree density, line width                             |
| Adhesion  | Skirt loops, distance and height, brim gap, raft layers                                                                                  |
| Cooling   | Layers without fan, the layer the fan reaches full speed, minimum layer time                                                             |
| Extrusion | Flow ratio, bridge flow ratio, pressure advance                                                                                          |

Every setting in the list was shown to change the engine's output before it was added. Line widths and the first layer height are limited by the nozzle, so they reset when you change it.

### Spiral vase

**Spiral vase** prints the bottom layers as a solid floor, then one outer wall that climbs continuously with no seam. The wall starts with the flow fading in as it leaves the floor and ends with a level rim. Wall count, infill, top layers, supports and raft are ignored. With zero bottom layers the vase is open at the bottom. A model thinner than its floor is printed solid.

### Infill order and retraction

The engine lays down the lines of an infill area in the order it generated them, all in the same direction, which costs a travel move and a retraction per line. Zplane reorders them by nearest end and prints them in both directions. With **Reduce infill retraction** on, which is the default as in most OrcaSlicer presets, a move between infill lines skips the retraction when it crosses no wall or surface. On the Spur Gear sample this takes the estimate from 4 h 33 min to 2 h 20 min and the retractions from 10,903 to about 1,600. Walls, the order of features and the amount of plastic are unchanged. **Shorten infill travel** in Expert Settings switches the reordering off.

### OrcaSlicer process presets

In **Saved Presets**, **Import OrcaSlicer Process** reads a process preset `.json` from OrcaSlicer, a `.zip` of them, or the process presets inside an `.orca_printer` bundle. A preset that inherits from an OrcaSlicer system preset is completed from the bundled library of 2,243 vendor presets. Settings it does not mention take OrcaSlicer's defaults. If the parent is not in the library, Zplane says so and keeps your current values for anything missing.

Before anything is saved, a review lists each setting that changes with its old and new value, the settings that are approximated and why, values limited to Zplane's range, and the OrcaSlicer settings Zplane does not have, such as accelerations, top surface speed and the prime tower. The import becomes a normal saved preset you can rename, apply, export or delete. Printer, filament, temperatures and retraction never change.

**Browse Process Library** searches the bundled presets for your nozzle size, and for your printer where the library has it. The library downloads the first time you open it, about 1.3 MB, and is part of the offline cache.

## Filaments

![The filament library filtered to PETG](docs/filaments.png)

Open **Filament** to pick a generic PLA, PETG, ABS or TPU, or **Browse Library** to search OrcaSlicer's filament presets by name, vendor and type. Presets that OrcaSlicer repeats per printer and nozzle are shown once, with vendor-neutral generics first. Choosing one fills temperatures, fan, cost, diameter, density, maximum volumetric speed, flow ratio, pressure advance and any cooling or retraction values for you to check and edit. The library is 2.4 MB, so it downloads the first time you open it and then also works offline.

**Save** keeps a filament under **My filaments** in this browser. Rename, delete, export it as JSON and import it in another browser. **Import OrcaSlicer Filament** reads a filament preset exported from OrcaSlicer on top of the library preset it inherits from. The filament you apply is stored in the project file, so it opens the same way anywhere.

Temperatures above the selected printer's limits are lowered, with a note. The filament's flow ratio multiplies the expert flow ratio. Its pressure advance, cooling, retraction speed, Z-hop and minimum travel replace the process defaults, but an expert setting you changed still wins. Its retraction length replaces the printer default. Weight and cost use the filament's density and diameter.

### Cost

The Cost figure after slicing is filament plus electricity. Hover it, or tap its info button, for the breakdown. Under **Cost** in Filament, pick a region to set the currency and default prices, and edit the price per kilogram, the electricity rate and the printer's power draw. New projects use the region you chose last.

| Region               | Electricity per kWh | PLA | PETG | ABS | ASA   | TPU   | PA    | PC    |
| -------------------- | ------------------- | --- | ---- | --- | ----- | ----- | ----- | ----- |
| India (INR)          | 9                   | 800 | 800  | 900 | 1,400 | 1,600 | 2,600 | 2,400 |
| United States (USD)  | 0.18                | 20  | 22   | 22  | 27    | 35    | 50    | 35    |
| Europe (EUR)         | 0.28                | 22  | 24   | 24  | 30    | 35    | 50    | 45    |
| United Kingdom (GBP) | 0.26                | 18  | 20   | 20  | 25    | 30    | 42    | 38    |

India PLA, PETG and TPU are store-brand 1 kg spools on 3idea.in in December 2026. Its ABS, ASA, PA and PC prices are estimates. Electricity rates are from the EIA (United States, September 2026), Eurostat (EU average, first half of 2026) and the Ofgem price cap (United Kingdom, October to December 2026). Presets from the filament library carry OrcaSlicer's prices in US dollars, so outside the United States they take the region's price for their type.

Unless you enter the printer's power, Zplane estimates the average draw as 45 W plus the bed heater, which grows with the bed area and its temperature: about 85 W for a 220 mm bed at 60 °C and 150 W for a 256 mm bed at 100 °C. A plug-in power meter gives the real figure. Projects saved before regions existed priced filament in US dollars. Outside the United States they show the region's price until you apply a filament. The engine does not use a minimum fan speed or minimum print speed, so those are not imported.

## Preview insights

After slicing, the Preview panel shows where the print time goes.

![Spur Gear colored by speed, with the time by feature table, layer chart and move scrubber](docs/preview-insights.png)

- **Color By** switches the toolpaths between feature, speed, layer time, line width and volumetric flow. Speed and flow come from the G-code's own feed rates, so cooling slowdowns show up.
- **Time by feature** splits the print time and filament between travel, walls, infill, supports, skirt and retractions. Each row's switch hides that feature in the view. The times come from a motion model of the G-code, scaled to the slicer's estimate.
- The layer chart above the layer slider shows each layer's time. The dashed line marks the minimum layer time.
- The move scrubber steps through the moves of one layer. Use the left and right arrows, or play them back. It shows each move's feature, speed, width, length and flow.

### G-code thumbnails

Exported G-code includes a picture of the plate in the file header, for printer screens, Mainsail, Fluidd and OctoPrint. Choose the sizes or turn them off under **Thumbnails** in the Preview panel. The choice is saved with the project. Files with thumbnails show them in the G-code viewer too.

## Project library

Press `L` or choose **Project Library** in the project menu to keep named copies of a plate in this browser, each with a thumbnail, object count and printer. Opening a copy replaces the current plate in one undo step. Later edits never change the stored copy until you save over it. Copies live in IndexedDB next to the autosaved workspace, so download any you need before clearing site data.

## G-code viewer

Drop a plain-text `.gcode`, `.gco` or `.g` file onto the window or choose **Open G-Code…**. Zplane draws its layers on the current printer's plate without touching your project, and **Close Viewer** returns to it.

![A sliced calibration cube reopened in the G-code viewer at layer 40](docs/gcode-viewer.png)

- Files from OrcaSlicer, Bambu Studio, PrusaSlicer, SuperSlicer, Cura, Simplify3D and Zplane are recognized. Feature comments color walls, infill, solid fill, supports and adhesion. Without them everything is drawn as wall.
- Layers follow the slicer's layer markers, so spiral vases and scarf seams stay one layer per revolution. Files without markers start a layer after a Z-only move.
- Start-up purge lines before the first layer are left out of the layer count and footprint.
- Bead width comes from the slicer's width comments, or from the filament each move used. Bead height is the rise between layers.
- Print time and filament weight are read from the slicer's own summary when present. Otherwise the time is a motion estimate from feed rates without acceleration.
- Commands are only read for display. Nothing is executed or sent to a printer. Binary G-code, inch units and arcs outside the XY plane are not supported. The limits are 64 MB, 10,000 layers and two million moves.

## Printers

![Printer picker with Creality and Bambu Lab profiles](docs/printers.png)

The printer picker groups machines by manufacturer. The selected profile sets the build volume and available nozzles. Switching to a different named machine applies its default retraction. Check your filament settings again if temperatures were limited by the new profile.

| Printer                                                                                                                             | Build volume in mm | Output                                               |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ---------------------------------------------------- |
| Creality Ender-3 V2, Ender-3 Pro                                                                                                    | 220 × 220 × 250    | Generic Marlin G-code                                |
| Creality Ender-3 Max                                                                                                                | 300 × 300 × 340    | Generic Marlin G-code                                |
| [Creality Ender-5 Pro](https://store.creality.com/ca/blogs/all/ender-series-3d-printers-parameter-comparison)                       | 220 × 220 × 300    | Generic Marlin G-code                                |
| Creality CR-10                                                                                                                      | 300 × 300 × 400    | Generic Marlin G-code                                |
| [Creality K1](https://www.creality.com/support/creality-k1-3d-printer)                                                              | 220 × 220 × 250    | Klipper G-code for the stock single-filament machine |
| [Bambu Lab A1](https://cdn1.bambulab.com/documentation/quick-start-a75adcb1d5d5e/Quick%20Start%20Guide%20for%20A1.pdf)              | 256 × 256 × 256    | 3MF geometry for Bambu Studio                        |
| [Bambu Lab A1 mini](https://cdn1.bambulab.com/documentation/quick-start-f507128172bdf/Quick%20start%20guide%20-%20A1%20mini-EN.pdf) | 180 × 180 × 180    | 3MF geometry for Bambu Studio                        |

For the K1, verify that the printer has the `START_PRINT` and `END_PRINT` macros used by [Creality Print](https://github.com/CrealityOfficial/CrealityPrint/blob/master/resources/profiles/Creality/machine/Creality%20K1%200.4%20nozzle.json). For the A1 series, preview the plate in Zplane, then open the 3MF in Bambu Studio, choose your machine and material, and slice again. Zplane settings, supports and toolpaths are excluded from that file. Final estimates may differ.

The [Creality](https://www.creality.com/images/header/creality-logo-black.svg) and [Bambu Lab](https://store.bblcdn.com/static/bambu_logo__1_110x.svg) logos are bundled locally for offline use and belong to their respective owners.

### Printer library

![The printer library with a Sovol SV06 selected](docs/printer-library.png)

Choose **Browse Printer Library** under My printers in Printer to pick from OrcaSlicer's bundled machine profiles. Search by vendor, model or nozzle size. Each model lists its nozzle sizes, and the profile with your chosen nozzle supplies retraction, machine limits and G-code. The library downloads on first use and is cached for offline work.

Zplane maps the build volume, nozzle sizes, Marlin or Klipper flavor, retraction length and speed, Z-hop and the firmware speed, acceleration and jerk limits, which drive the time estimate. The printer joins My printers. Apply it to store it in the project, or save it to this browser.

The vendor start and end G-code is used when every placeholder in it can be filled in. Blocks with OrcaSlicer conditions or arithmetic are replaced with Zplane's default for that flavor, and Printer says which block and why. If a vendor start block doesn't heat the bed or nozzle, Zplane adds the heating commands OrcaSlicer would send around it. Layer change G-code isn't imported.

598 of the 927 bundled profiles are offered. Zplane leaves out machines it can't drive: more than one extruder or tool head, round or delta beds, beds whose origin isn't the front-left corner, RepRapFirmware and other flavors, 2.85 mm filament or pellets, resin printers, and Bambu Lab machines, which use the A1 profiles and the 3MF export. Searches list them with the reason.

**Import OrcaSlicer Printer**, or **Import JSON**, reads a machine preset exported from OrcaSlicer with the same mapping and checks. Settings it inherits come from the bundled profile with that name.

These profiles come from OrcaSlicer's library and haven't been tested on real printers. Check the build volume, start G-code, temperatures and limits before printing.

### Custom printers and machine G-code

Open the printer picker and use **My printers** to add a machine Zplane doesn't list. Set its name, build volume, G-code flavor (Marlin or Klipper), nozzle sizes, default retraction and temperature limits, then its start and end G-code. Saved printers stay in this browser. **Export JSON** and **Import JSON** move them to another browser. The printer is also stored inside each project, so a `.zplane` file opens with the same machine anywhere, listed as **From project** until you save it.

Built-in Marlin and Klipper printers have **Edit G-Code** for their own start and end blocks. The editor starts from the G-code Zplane writes by default, and **Reset to Default** returns to it.

Placeholders are written as `{name}` or `[name]`. OrcaSlicer and PrusaSlicer spellings such as `[nozzle_temperature_initial_layer]`, `[bed_temperature_initial_layer_single]`, `{first_layer_temperature[0]}` and `[first_layer_bed_temperature]` also work, so a typical OrcaSlicer start block can usually be pasted. The editor lists every placeholder. An unknown placeholder, condition or expression is reported with its line and blocks saving and export, so no unexpanded text reaches a file. A start block without homing or nozzle heating gets a warning.

After any custom start block Zplane writes `G90`, `M83` and `G92 E0`, so the print always uses absolute positions and relative extrusion. G-code is only written into the exported file. Nothing is run in the browser. **Export G-Code** says when custom G-code is in use and whether the printer is saved in this browser or only stored in the project, and **View Custom G-Code** shows it before you download. Bambu Lab printers still export 3MF only.

## Network printers

![The Device tab with a K1 Max printing the Spur Gear](docs/device.png)

**Device**, next to Prepare and Preview, sends sliced plates to printers on your network and shows what they are doing. Choose **Add Printer**, pick the printer type, enter the printer's IP address and select **Test Connection**. The model the printer reports becomes its name. Printers are saved in this browser.

| Printer type        | For                                                         | Connects to                                     |
| ------------------- | ----------------------------------------------------------- | ----------------------------------------------- |
| Creality K1 Series  | K1, K1C, K1 Max and K1 SE on stock Creality firmware        | WebSocket on port 9999, file uploads on port 80 |
| Klipper (Moonraker) | A rooted K1 with Fluidd or Mainsail, or any Klipper printer | Moonraker's HTTP API on port 7125               |

The list on the left shows each printer's state. The selected printer shows the job's progress, elapsed and remaining time and layer, the nozzle, bed and chamber temperatures, and the G-code files stored on it.

- **Pause**, **Resume** and **Cancel Print** act on the current job. **Print** next to a stored file starts it. A K1 that reports a fault won't take a new print until you choose **Clear Error** or clear it on its screen. A print that failed doesn't block the next one.
- **Send Current Plate** uploads the active plate's G-code, the same file **Export G-Code** downloads. **Upload and Print** also starts it when the printer is idle. **Export G-Code** has the same buttons under **Send to Printer**.
- Each printer has a Zplane printer profile. A plate sliced for a different profile gets a warning before you send it, and so does a plate sliced for a larger bed than the K1 model reports, such as a K1 Max plate on a K1C.
- A K1 starts the file as Creality Print does with its pre-print calibration switched off. The `START_PRINT` macro in the file runs as usual. Spaces in file names become underscores, as in OrcaSlicer.
- The stock K1 sends no CORS headers, so a browser can't read the reply to an upload or follow its progress. Zplane confirms each upload from the printer's file list instead.

### Browser access

Zplane is served over HTTPS and printers answer on plain HTTP, which browsers restrict. When a printer can't be reached, the Device tab says which of these is the cause and what to change.

- **Chrome and Edge 147 or newer** ask once to access devices on your local network. Allow it. Enter the printer by IP address or `.local` name, because Chrome only opens the K1's WebSocket to those. On macOS the browser also needs Local Network access under System Settings → Privacy & Security.
- **Firefox and Safari** block these connections from an HTTPS page. Use Chrome or Edge, or [run Zplane locally](#run-locally) and open it at `http://localhost`, where every browser can reach the printer.
- **Moonraker** only answers web pages listed in its configuration. Add Zplane's address to `cors_domains` in `moonraker.conf`, then restart Moonraker. On a rooted K1 the file is `/usr/data/printer_data/config/moonraker.conf`, also open in the configuration editor of Fluidd and Mainsail. Reinstalling Moonraker with the K1 Helper Script replaces the file. Its default list already includes `*://localhost:*`.

```ini
[authorization]
cors_domains:
  https://zplane.nodebench.com
```

Moonraker set up by the Helper Script trusts every private network, so no API key is needed. Otherwise copy the key from the settings in Fluidd or Mainsail into **Edit Printer**.

## Layer actions

![A pause and a filament change marked on the layer slider](docs/layer-actions.png)

In Preview, move the layer slider and press `A` or the pin next to it to add an action at that layer: **Pause**, **Change Filament**, **Set Nozzle Temperature**, **Set Fan Speed** or **Custom G-Code**. Markers on the slider jump to their layer. The side panel lists the actions, says what the printer will do, and has **Clear All**. Each plate keeps its own actions, stored by height, so they follow a change of layer height. They are written when you export, so adding one never needs a new slice.

| Action             | Marlin                                                             | Klipper                                    |
| ------------------ | ------------------------------------------------------------------ | ------------------------------------------ |
| Pause              | Retract, lift 10 mm, park at the back left, `M0`, return and prime | Same with `PAUSE` (needs `[pause_resume]`) |
| Change Filament    | Retract, park, `M600`, return                                      | Retract, park, `PAUSE`, return             |
| Nozzle temperature | `M104` without waiting                                             | `M104`                                     |
| Fan speed          | `M106` / `M107`                                                    | `M106` / `M107`                            |

Change the pause and filament change commands for your printer under **Printer commands** in the panel. After a filament change nothing is primed, because the printer or you have loaded and purged the new filament by then. After a temperature or fan action, the slicer's own later changes are left out. A filament change shows as a color band under the slider. Zplane's G-code viewer marks actions found in a file, including OrcaSlicer and PrusaSlicer pauses.

Bambu Lab printers get a 3MF that Bambu Studio slices again and opens as geometry only, so layer actions are off for them. Add pauses and filament changes in Bambu Studio instead. The time estimate does not include the time a pause waits or the filament a change purges.

## Calibration

![A temperature tower from 230 to 190 °C with one marker per block](docs/calibration.png)

**Calibration** in the project menu puts a ready-to-slice job on a new plate:

- **Temperature Tower**: numbered 10 mm blocks from a start to an end temperature, each with a bridged window. Pick the block with the cleanest walls, least stringing and flattest bridge, then choose **Use … °C**.
- **Pressure Advance Tower**: a hollow tube whose pressure advance rises every layer (`M900 K` on Marlin, which needs `LIN_ADVANCE`; `SET_PRESSURE_ADVANCE` on Klipper). Measure the height where the corners look best. The value is start + height × rise per mm. Enter the height and choose **Use Pressure Advance**.

## Workspace themes

Press **T** or open the palette next to **Import**. Try **Studio**, **Graphite**, **Blueprint** or **Sage** directly on your current plate. **Follow System** uses Studio in light mode and Graphite in dark mode. The preference stays in this browser, separate from project files. Filament and toolpath colors stay the same across themes.

![Graphite workspace with the theme picker open](docs/themes.png)

## Controls

| Action                                 | Control                                     |
| -------------------------------------- | ------------------------------------------- |
| Orbit, pan, zoom                       | Drag, Shift + drag, scroll or pinch         |
| Frame a part                           | Double-click it or press `.`                |
| Reset View                             | `F`                                         |
| Axis-aligned view                      | Click a cube face or use View Options       |
| Select, move, rotate, scale            | `V`, `M`, `R`, `S`                          |
| Lay a surface on the bed               | Rotate → Lay on Face → click a flat surface |
| Arrange, duplicate, remove             | `A`, Ctrl/⌘ + D, Delete                     |
| Previous, next plate                   | `[`, `]`                                    |
| Print Check, Auto Orient, Measure, Cut | `P`, `O`, `D`, `C`                          |
| Project Library                        | `L`                                         |
| Undo, redo                             | Ctrl/⌘ + Z, Ctrl/⌘ + Shift + Z              |
| Open, save project                     | Ctrl/⌘ + O, Ctrl/⌘ + S                      |
| Slice or export                        | Ctrl/⌘ + Enter                              |
| Step through layers                    | Up and down arrows                          |
| Step through the moves of a layer      | Left and right arrows                       |
| Add a layer action in Preview          | `A`                                         |
| Workspace Guide                        | `?`                                         |

Move coordinates are in millimeters from the front-left corner. Rotation uses degrees, and scale is a percentage of the original mesh. In Move mode drag the part across the plate. In Rotate mode drag horizontally to spin it around Z. In Scale mode drag vertically to resize. Drag empty space to orbit. View Options also contains a visual check for downward slopes beyond 45°.

## Scope and limits

- The current engine targets a rectangular bed, a single extruder, 1.75 mm filament and a front-left XY origin. The Ender and CR-10 profiles use generic Marlin start and end commands. Custom printers accept other bed dimensions.
- Network printing hasn't been tried on a physical printer yet. The K1 protocol was taken from the source of Creality Print, OrcaSlicer and Home Assistant integrations, and the drivers are tested against a simulated K1 and Moonraker (`npm run printer:fake`).
- No physical printer has been used to validate these profiles, the library printers, the pause and filament change sequences or the calibration towers. Confirm dimensions, firmware behavior, homing, machine limits, temperatures, leveling requirements, prime routine and relative extrusion before using an export. The generic startup homes the machine and does not supply a machine-specific leveling routine.
- The desktop app's output is OrcaSlicer's, and it has had the same amount of testing on hardware: none. One plate is sent to OrcaSlicer as a single part, so OrcaSlicer's per-object features such as excluding one object mid-print are not available, and G-code thumbnails are added by Zplane because OrcaSlicer's command line writes none.
- Time, mass and cost are estimates. Heating, calibration, actual acceleration limits and filament density can affect real results. Preview colors represent path roles. Extrusions use the slicer’s path widths and the configured layer height. Their shape is approximate. Thin lines indicate travel without extrusion. Overlap checks use object bounds. Inspect the preview for intersections and unsupported regions.
- STL and OBJ coordinates are interpreted as millimeters with Z up. 3MF uses declared units and transforms. Meshes within one file are merged. Textures, material assignments and proprietary slicer settings are omitted.
- Current limits include 128 MiB per input model, 256 MiB per project file, 2 million plate triangles, 5,000 layers and 5 million preview moves. Large jobs can exhaust browser memory earlier, particularly on phones.

## Development

The repository is an npm workspace. `apps/web` is the website, `apps/desktop` the Electron app around the same page, and `packages/bridge` the typed contract between the page and the app's main process.

```sh
npm test                               # unit tests of every workspace
npx playwright install chromium
npm run test:browser                   # the website in a browser
npm run test:e2e -w @zplane/desktop    # the built desktop app
```

The desktop test drives the built app through its menus, files, window, network printers and a real slice. The slicing part needs OrcaSlicer installed and is skipped without it. It runs OrcaSlicer only from the command line with a private data folder.

The browser test builds and serves the app on a temporary local port, waits for the offline cache, disconnects the browser from the network and exercises editing, recovery, STL and 3MF exports and imports, project files, slicing, comparison, preview, download, the model tools, presets, the project library, a third-party G-code file, build plates, expert settings, custom and library printers, shapes and Booleans, the filament and process libraries, layer actions, a calibration tower, network printers and phone-sized controls. To exercise an existing server, set `URL` when invoking `node tests/browser.mjs` in `apps/web`. Network printers are tested against `apps/web/scripts/fake-printer.mjs`, a simulated stock K1 and Moonraker on one machine. Run it with `npm run printer:fake` and add `127.0.0.1:8999` as a Creality K1 Series printer or `127.0.0.1:7125` as a Klipper (Moonraker) printer.

In `apps/web`:

- `src/scene.ts` contains the Three.js viewport, model interaction and layer renderer.
- `src/project.ts` provides the transform and placement calculations shared by the viewport and slicer.
- `src/engine/` adapts the local WASM kernel and translates its output into toolpath data and Marlin or Klipper G-code. It also validates process presets and expert overrides, finishes spiral vases (`vase.ts`), reorders infill (`chain.ts`), writes layer actions and maps OrcaSlicer printer, filament and process presets.
- `src/engine/orca/` is the desktop app's engine: it turns Zplane's settings into OrcaSlicer's settings files on top of the vendor's presets, sends the job to the main process and reads the G-code and statistics back.
- `src/io/` handles mesh formats, project serialization, the project library in IndexedDB and the G-code reader.
- `src/geometry/` contains print analysis, orientation ranking, mesh repair, shell splitting, the Manifold-based cut and Booleans, primitive shapes, 3D text and the calibration towers, each with unit tests.
- `src/models/` contains six original procedural meshes and geometry tests.
- `src/connect/` holds the network printer drivers for stock K1 firmware and Moonraker, the saved printer list and the connection help.
- `src/native/` connects the page to the desktop app: the document and its file, the application menu, the window frame and native file dialogs. Every hook does nothing on the website.
- `scripts/` generates the production cache and third-party notices, and holds the printer simulator.

In `apps/desktop`:

- `src/main.ts`, `window.ts` and `menu.ts` are the app, its one window and the application menu. The page is served from the `zplane://app/` scheme, sandboxed and context-isolated, and reaches the main process only through `src/preload.ts`.
- `src/orca/` finds OrcaSlicer, reads its presets (`presets/`), runs slicing jobs in private folders and turns its exit codes and log into messages.
- `src/net/` carries the page's printer requests and WebSockets through the main process.
- `src/shell/` holds file opening and saving, Open Recent, which files the page may write, and window details.
- `electron-builder.yml`, `build/` and `scripts/` package the app.

## Engine and distribution

Zplane uses [three-slicer](https://github.com/kimgh06/Three_Slicer) 0.4.5, an OrcaSlicer-derived WASM kernel. It is a separate implementation with different behavior from desktop OrcaSlicer. Its package declares AGPL-3.0-or-later. Cut and Boolean use [Manifold](https://github.com/elalish/manifold) 3D under Apache-2.0. The printer, filament and process libraries are OrcaSlicer's profiles as packaged by three-slicer. The build copies dependency notices to `dist/notices.txt`. The desktop app does not use this kernel for slicing: it runs the user's own OrcaSlicer as a separate program and bundles none of it. The app is hosted at [zplane.nodebench.com](https://zplane.nodebench.com) and its source is in this repository. No project-wide license has been selected yet. Review the AGPL terms before redistributing a build.
