# Icons

Placeholder application icons: a crimson eye on black, drawn as plain shapes in `source.svg` (no
text, no third-party artwork; covered by the repository licence). Every other file here is generated
from that one source and must not be edited by hand:

```
pnpm --filter @asci/launcher tauri icon src-tauri/icons/source.svg -o <temp folder>
```

then copy `icon.ico`, `icon.png`, `32x32.png` and `128x128.png` from the temp folder over these.

They are placeholders. The final brand mark replaces `source.svg` before the first public release.
