# Articraft Viewer

The viewer is split into a FastAPI backend in `viewer/api` and a Vite/React/Three.js frontend in `viewer/web`.

## Prerequisites

From the repository root:

```bash
just setup
```

For an already configured checkout, install only the viewer dependencies:

```bash
npm --prefix viewer/web ci
```

## Run The Viewer

Development mode starts the API with reload and the Vite dev server:

```bash
just viewer-dev
```

Equivalent command:

```bash
uv run articraft viewer --dev --host 127.0.0.1 --port 8765
```

Open:

- Desktop viewer: `http://127.0.0.1:5173/viewer`
- Dashboard: `http://127.0.0.1:5173/`
- Mobile scene viewer: `http://127.0.0.1:5173/scene?scene=<scene_id>&record=<record_id>`

Built mode compiles the frontend, then serves the app through FastAPI:

```bash
just viewer
```

On Windows, if `just viewer` fails with `could not find the shell sh`, run the equivalent command directly from PowerShell:

```powershell
uv run --frozen articraft viewer --host 127.0.0.1 --port 8765
```

For development mode on Windows:

```powershell
uv run --frozen articraft viewer --dev --host 127.0.0.1 --port 8765
```

Alternatively, install Git Bash and make sure `sh.exe` is on `PATH` before running `just`.

Open:

- Desktop viewer: `http://127.0.0.1:8765/viewer`
- Dashboard: `http://127.0.0.1:8765/`
- Mobile scene viewer: `http://127.0.0.1:8765/scene?scene=<scene_id>&record=<record_id>`

## Compile Or Hydrate Records

The viewer can browse indexed metadata before record payloads are hydrated, but source files, traces, and rendered assets require hydrated records.

Hydrate a record:

```bash
uv run articraft data hydrate --record <record_id>
```

Compile one record for fast visual viewing:

```bash
uv run articraft compile data/records/<record_id>
```

Compile all available records for visual browsing:

```bash
uv run articraft compile-all
```

## Mobile Scene Viewer

The `/scene` route is phone-first and supports:

- Static scene configs from `data/mobile_scenes/*.json`
- Multiple Articraft records per scene
- Active-object placement, scale, yaw, reset, and joint sliders
- WebXR AR on supported mobile browsers
- Optional USDZ Quick Look fallback on iPhone/iPad Safari

Simple URL format:

```text
/scene?scene=<scene_id>&record=<record_id>&record=<record_id>
```

Shareable state format:

```text
/scene?state=<base64url-json>
```

Scene configs live at:

```text
data/mobile_scenes/<scene_id>.json
```

Minimal scene config:

```json
{
  "schema_version": 1,
  "scene_id": "workbench_table",
  "title": "Workbench table",
  "description": "Captured tabletop context.",
  "meter_scale": 1.0,
  "aholo": null,
  "assets": [
    {
      "asset_id": "demo_asset",
      "record_id": "rec_example_001",
      "label": "Demo asset",
      "transform": {
        "position": { "x": 0.0, "y": 0.0, "z": 0.0 },
        "yaw": 0.0,
        "scale": 1.0
      },
      "joints": {}
    }
  ]
}
```

Mobile asset API:

```text
GET /api/mobile-scenes
GET /api/mobile-scenes/<scene_id>
GET /api/records/<record_id>/mobile-assets
```

Per-record mobile artifacts are served from materialized output:

```text
assets/viewer/mobile/manifest.json
assets/viewer/mobile/articulation.json
assets/viewer/mobile/asset.glb
assets/viewer/mobile/asset.usdz
assets/viewer/mobile/thumbnail.png
```

`asset.usdz` and `thumbnail.png` are optional. V1 reports USDZ availability when the file already exists; it does not generate USDZ.

## Frontend Checks

Run from the repository root:

```bash
npm --prefix viewer/web run typecheck
npm --prefix viewer/web run lint
npm --prefix viewer/web run build
```

API/viewer tests:

```bash
uv run --group dev pytest -q tests/viewer
```
