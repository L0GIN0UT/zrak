// Pure helpers behind `scripts/third-party.mjs`: no file system, no processes, so they are tested
// directly (`scripts/third-party.test.mjs`).

/**
 * The packages a program is built from: every package reachable from `root` through NORMAL
 * dependencies (build scripts and dev dependencies are not shipped). `metadata` is the output of
 * `cargo metadata`. Returns packages sorted by name and version.
 */
export function shippedCrates(metadata) {
  const nodes = new Map(metadata.resolve.nodes.map((n) => [n.id, n]));
  const packages = new Map(metadata.packages.map((p) => [p.id, p]));
  const seen = new Set();
  const stack = [metadata.resolve.root];
  while (stack.length > 0) {
    const id = stack.pop();
    if (seen.has(id) || !nodes.has(id)) continue;
    seen.add(id);
    for (const dep of nodes.get(id).deps) {
      if (dep.dep_kinds.some((k) => k.kind === null)) stack.push(dep.pkg);
    }
  }
  return [...seen]
    .filter((id) => id !== metadata.resolve.root)
    .map((id) => packages.get(id))
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

const COPYRIGHT = /^\s*(copyright\b|\(c\)|©)/i;

/** The copyright lines of a licence text, trimmed and without duplicates. */
export function copyrightLines(text) {
  const lines = text
    .split(/\r?\n/)
    .filter((l) => COPYRIGHT.test(l))
    .map((l) => l.trim().replace(/\s+/g, ' '));
  return [...new Set(lines)];
}

/** A licence text without its copyright lines and blank runs: the same licence compares equal. */
export function licenceBody(text) {
  return text
    .split(/\r?\n/)
    .filter((l) => !COPYRIGHT.test(l))
    .map((l) => l.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Groups components by licence text: `items` are `{ name, version, texts: string[] }`. Each
 * distinct text (copyright lines aside) appears once with the components that use it. Sorted by
 * how many components share a text, then alphabetically.
 */
export function groupLicenceTexts(items) {
  const groups = new Map();
  for (const item of items) {
    for (const text of item.texts) {
      const body = licenceBody(text);
      if (body === '') continue;
      const g = groups.get(body) ?? { body, users: new Set() };
      g.users.add(`${item.name} ${item.version}`);
      groups.set(body, g);
    }
  }
  return [...groups.values()]
    .map((g) => ({ body: g.body, users: [...g.users].sort() }))
    .sort((a, b) => b.users.length - a.users.length || a.users[0].localeCompare(b.users[0]));
}

/** Escapes what would break a Markdown table cell. */
export function cell(value) {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `pnpm licenses list --json` (licence -> entries) as a flat list sorted by name. */
export function flattenPnpmLicenses(byLicense) {
  const out = [];
  for (const [license, entries] of Object.entries(byLicense)) {
    for (const e of entries) {
      for (const [i, version] of e.versions.entries()) {
        out.push({
          name: e.name,
          version,
          license: e.license ?? license,
          homepage: e.homepage ?? '',
          path: e.paths?.[i] ?? e.paths?.[0] ?? '',
        });
      }
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}
