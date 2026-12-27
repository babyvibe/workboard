// File ownership ("claims"). A task says which paths it will create or edit; two
// tasks whose claims overlap never run at the same time, and a running task is
// refused when it tries to edit a path another unfinished task holds.
// Everything here errs towards "they overlap": the cost of a false alarm is that
// two tasks run one after the other, the cost of a miss is a merge conflict.

const WIN = process.platform === 'win32';
const hasGlob = (p) => /[*?[]/.test(p);

export function normClaim(value) {
  let p = String(value || '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (WIN) p = p.toLowerCase();
  return p;
}

/** The part of a pattern before its first wildcard, cut back to a whole path segment. */
function staticPrefix(pattern) {
  const index = pattern.search(/[*?[]/);
  if (index < 0) return pattern;
  const cut = pattern.slice(0, index);
  const slash = cut.lastIndexOf('/');
  return slash < 0 ? '' : cut.slice(0, slash);
}

function globToRegex(pattern) {
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        out += '.*';
        i += 1;
        if (pattern[i + 1] === '/') i += 1;
      } else out += '[^/]*';
    } else if (ch === '?') out += '[^/]';
    else out += ch.replace(/[.+^${}()|\\[\]]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

const within = (path, dir) => dir === '' || path === dir || path.startsWith(`${dir}/`);

/** Whether two claim entries can name the same file. */
export function entriesOverlap(a, b) {
  if (a === b) return true;
  const ga = hasGlob(a);
  const gb = hasGlob(b);
  if (!ga && !gb) return within(a, b) || within(b, a);
  if (ga && gb) {
    const pa = staticPrefix(a);
    const pb = staticPrefix(b);
    return within(pa, pb) || within(pb, pa);
  }
  const [glob, plain] = ga ? [a, b] : [b, a];
  if (globToRegex(glob).test(plain)) return true;
  const prefix = staticPrefix(glob);
  // A plain entry may be a folder that contains what the pattern matches, or sit inside the pattern's folder.
  return within(prefix, plain) || (plain.includes('.') ? false : within(plain, prefix));
}

/** A writer that names no files may touch anything, so it claims the whole tree. */
export function claimsOf(task, { readOnly = false } = {}) {
  if (readOnly) return [];
  const declared = [...(task.files || []), ...(task.touched || [])].map(normClaim).filter(Boolean);
  return declared.length ? [...new Set(declared)] : ['**'];
}

/** The first pair of entries that overlap, or null. */
export function claimsOverlap(a, b) {
  for (const x of a) for (const y of b) if (entriesOverlap(x, y)) return [x, y];
  return null;
}

export function pathInClaims(file, claims) {
  const path = normClaim(file);
  return claims.some((entry) => entriesOverlap(path, entry));
}
