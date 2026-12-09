// From @spoon/ix (packages/ix/src/scoped-vfs.js), copied as it stands. Change it there, then copy again.
// A Vfs decorator that confines every path to a subtree — the ix realization of
// capdir's "the tree outside the grant is unnameable." A process handed a
// ScopedVfs as its io.fs can name only files at or under `root`: a '..' that
// would climb past the root throws, and an absolute path is read relative to
// the root, so the host tree outside the grant simply has no name here.
//
// This is *lexical* confinement, which is exactly right for the in-memory Vfs
// (it has no symlinks). The real-filesystem and wasm-guest cases layer
// realpath / WASI-preopen hardening on top of the same idea — the grant is the
// authority; naming outside it is impossible, not merely refused by policy.
//
// It presents the same writeFile/readFile/readDir surface as Vfs, delegating to
// any backing with that surface (a Vfs, a DirectoryVfs, or another ScopedVfs —
// attenuation composes), so it drops straight into kernel.spawn(prog, { fs }).
export class ScopedVfs {
  #base;
  #root; // normalized segment array, e.g. ['project']

  constructor(base, root = '') {
    this.#base = base;
    this.#root = ScopedVfs.#normalizeRoot(root);
  }

  static #normalizeRoot(p) {
    const segs = [];
    for (const seg of String(p).split('/')) {
      if (seg === '' || seg === '.') continue;
      if (seg === '..') {
        throw new Error(`ScopedVfs: grant root may not contain '..': ${p}`);
      }
      segs.push(seg);
    }
    return segs;
  }

  // Resolve a caller path within the grant, rejecting any escape above the root.
  // Returns an absolute base path (leading '/'), the grant root prepended.
  #resolve(path) {
    const segs = [];
    for (const seg of String(path).split('/')) {
      if (seg === '' || seg === '.') continue;
      if (seg === '..') {
        if (segs.length === 0) {
          throw new Error(`invalid name: '${path}' escapes the grant`);
        }
        segs.pop();
        continue;
      }
      segs.push(seg);
    }
    return '/' + [...this.#root, ...segs].join('/');
  }

  // Confinement extends to ERROR MESSAGES: a backing's error names the resolved
  // base path (e.g. "no such file: /project/sub/x"), which would leak the mount
  // point — a name the grant holder must not have. Rewrite errors in the
  // caller's own terms. Sync results pass through untouched; promise results
  // get the same sanitization on rejection.
  #sanitize(fn, resolved, shown) {
    const rewrite = (err) => {
      throw new Error(String(err && err.message ? err.message : err).replaceAll(resolved, shown));
    };
    try {
      const result = fn();
      if (result && typeof result.then === 'function') return result.catch(rewrite);
      return result;
    } catch (err) {
      rewrite(err);
    }
  }

  writeFile(path, bytes) {
    const resolved = this.#resolve(path);
    return this.#sanitize(() => this.#base.writeFile(resolved, bytes), resolved, path);
  }

  readFile(path) {
    const resolved = this.#resolve(path);
    return this.#sanitize(() => this.#base.readFile(resolved), resolved, path);
  }

  readDir(path = '/') {
    const resolved = this.#resolve(path);
    return this.#sanitize(() => this.#base.readDir(resolved), resolved, path);
  }
}
