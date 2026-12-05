# Statue assets

3D source (CC0 / public domain, converted offline to a point cloud; the original mesh is not stored in the repo):

- Title: "Bust of a Singing Woman" (3D model by Limerick3D), Limerick Museum, Ireland.
- Licence: CC0 1.0.
- URL: https://upload.wikimedia.org/wikipedia/commons/0/0a/Bust_Of_A_Singing_Woman_-_3D_model_by_Limerick3D_-_Sketchfab.stl
- File: 10,913,584 bytes, SHA-1 67aad3afbf316bcbf14e37ba86ba34430fcc152e.

`assets.generated.ts` (14,995 points, about 180 KB) holds position, normal and baked ambient occlusion per point. Do not edit by hand. Regenerate:

    uv run --with numpy==2.5.5 --with scipy --with pillow==13.0.0 python -I packages/themes/scripts/gen-head.py statue <bust.stl> packages/themes/src/statue/assets.generated.ts

The generator is deterministic (seeded). Check the SHA-1 of the downloaded file first.
