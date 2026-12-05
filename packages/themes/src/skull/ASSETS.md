# Skull assets

3D source (CC0 / public domain, converted offline to a point cloud; the original mesh is not stored in the repo):

- Title: "Skull - Realistic", Blender Studio (Paul Kotelevets, Tonatiuh de San Julian, Dan Ulrich).
- Licence: CC0 1.0.
- URL: https://upload.wikimedia.org/wikipedia/commons/9/96/Skull_-_Realistic_by_Paul_Kotelevets%2C_Tonatiuh_de_San_Juli%C3%A1n_%28CC0%29.stl
- Commons description page: https://commons.wikimedia.org/wiki/File:Skull_-_Realistic_by_Paul_Kotelevets,_Tonatiuh_de_San_Juli%C3%A1n_(CC0).stl
- Retrieved: 2026-12-05.
- File: 297,830,484 bytes, SHA-1 ce83b44f46449ce9b8d2697af9ba865486b854ee.

The mandible is a separate component in the mesh; its points carry a jaw flag and rotate about the hinge (found from the condyles). `assets.generated.ts` (16,999 points, about 204 KB) is generated, do not edit. Regenerate:

    uv run --with numpy==2.5.5 --with scipy==1.17.1 --with pillow==13.0.0 python -I packages/themes/scripts/gen-head.py skull <skull.stl> packages/themes/src/skull/assets.generated.ts

The script verifies the SHA-1 of the input and stops on a mismatch.
