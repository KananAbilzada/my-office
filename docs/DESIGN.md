# Designs: how the office looks

The office's look comes from a **design pack**. Pick one in `office.json`:

```json
{ "design": "demo" }
```

or in the 🕸 Map → click the Boss → ✏️ Edit → Design. Reload the page after changing it.

| Pack | What it is |
|---|---|
| `demo` | Built in. Simple shapes and simple people — nothing to download, works everywhere. |
| `synty` | Your own copy of the paid **Synty POLYGON Office** pack, converted with one command (below). |
| anything else | Your own models, in `designs/<name>/models/`. |

Everything under `designs/` except `demo` is **git-ignored**: design packs stay on your computer and are never pushed. Never commit paid or licensed models.

## How a pack works

The office asks the pack for these files (served at `/models/`):

```
designs/<name>/models/
  office_props.gltf (+ .bin)     every piece of furniture and building as a named node
  SK_Chr_<Model>.gltf (+ .bin)   one file per character model, e.g. SK_Chr_Developer_Female_01.gltf
  synty_anims.glb                optional: walk / sit / type / talk… animations for the characters
  textures/                      textures the models use
```

- **Props** are looked up by node name, e.g. `SM_Prop_Desk_04`, `SM_Bld_Floor_Wood_01`. The full list of names the office uses is in `scripts/synty/premium/props.txt`.
- **Characters**: each person in `projects/<id>/project.json` has a `"model"` (e.g. `"Developer_Female_01"`), which becomes `SK_Chr_Developer_Female_01.gltf`.
- **Partial packs are fine.** A prop the pack doesn't have is drawn as a simple shape of the right size (sizes come from `designs/demo/prop-sizes.json`), and a character the pack doesn't have is drawn as a simple person in the colors from `project.json`. So you can start with the demo and replace pieces one by one.

## Using Synty POLYGON Office (if you bought it)

1. Buy and download **POLYGON Office** from the Synty Store (keep the zip).
2. Install **Blender** (free): https://www.blender.org
3. Optional, for nicer motion: download these Mixamo animations (FBX Binary, *Without Skin*) into one folder: Breathing Idle, Typing, Sitting Idle, Sitting Talking, Walking, Running, Talking, Waving, Drinking, Clapping, Jumping. Without them people use built-in poses.
4. Run:
   ```bash
   npm run design:synty -- "/path/to/POLYGON_Office.zip" --mixamo "/path/to/mixamo-folder"
   ```
   It converts the pack into `designs/synty/models` (on your computer only).
5. Set `"design": "synty"` in `office.json` (or in the Map) and reload the page.

## Making your own pack

1. Create `designs/<your-name>/models/`.
2. Export your models as glTF:
   - furniture and building pieces into **one** `office_props.gltf`, each piece a top-level node named like the office expects (see `props.txt`; you only need the ones you want to replace);
   - each character into `SK_Chr_<Model>.gltf`, using the same skeleton for all characters if you add animations.
3. Set `"design": "<your-name>"` and reload. Pieces you didn't make keep their simple demo shape.

Tip: open the page with `?debug=props` to see the props one by one.

## License reminder

Only commit models you are allowed to share (your own work or CC0). If someone sends a pull request with a design, check its license first: designs that are not ours to share stay out of the repo.
