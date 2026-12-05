# Statue assets

3D source (public domain / CC0 scan, converted offline to a point cloud; the original mesh is not stored in the repo):

- Title: "Hoved fra statuen Hera Barberini" (head of the statue Hera Barberini, cast), catalogue KAS622.
- Institution: Statens Museum for Kunst (SMK), Royal Cast Collection, Copenhagen. Scan published by SMK Open.
- Licence: public domain (Wikimedia Commons file page, SMK open data).
- URL: https://upload.wikimedia.org/wikipedia/commons/b/bd/Ubekendt%2C_Hoved_fra_statuen_Hera_Barberini%2C_%2C_KAS622%2C_Statens_Museum_for_Kunst%2C_3D_model.stl
- Commons description page: https://commons.wikimedia.org/wiki/File:Ubekendt,_Hoved_fra_statuen_Hera_Barberini,_,_KAS622,_Statens_Museum_for_Kunst,_3D_model.stl
- Retrieved: 2026-12-05.
- File: 53,377,384 bytes, SHA-1 603ce42eadf3e88295ae2618b9f62e273925a6ea (binary STL, z up, face toward -y).

Why this one: the earlier bust (Limerick3D) was dominated by a headband and hair mass with a small face. This head has a clear classical face, so the eyes, nose and lips survive at 168 x 74 and at 360 px.

Preparation (in `scripts/gen-head.py`, config `statue`): the cast bows forward, so the head is pitched back by `lean` in the `statue` config of the generator (-19 degrees; `--lean DEG` overrides it) about the neck until it stands upright, the neck is cut level at z = 60 (below the chin, above the collarbone), and the axis of rotation runs through the middle of the head. Only the front +-45 degrees is ever shown, so the points are pooled twice: 72 % of them on surfaces facing the viewer, the rest on the back. Eye light anchors (model rows, in `statue/index.ts`) were found by mapping cells of a rest-pose frame back to model points: left (-7.7, 2.7, 23.2), right (10.3, 2.6, 22.0). `assets.generated.ts` (14,995 points, about 180 KB) holds position, normal and baked ambient occlusion per point. Do not edit by hand. Regenerate:

    uv run --with numpy==2.5.5 --with scipy==1.17.1 --with pillow==13.0.0 python -I packages/themes/scripts/gen-head.py statue <hera.stl> packages/themes/src/statue/assets.generated.ts

The generator is deterministic (seeded). The script verifies the SHA-1 of the input and stops on a mismatch.

Candidates seen and not used: Limerick3D "Bust of a Singing Woman" (CC0, previous version: headband dominates), SMK "Hoved fra statuen Athena Hope" (helmet), SMK Capitoline Venus and Venus de Milo casts (full figures; the downloads were cut short and the head crop was not evaluated).
