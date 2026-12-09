// From @spoon/ix (packages/ix/src/vfs.js), copied as it stands. Change it there, then copy again.
// An in-memory virtual filesystem — the coherence primitive. One Vfs shared by
// many processes is a filesystem they all agree on (the "OS, not launcher" point).
export class Vfs {
  #files = new Map(); // path -> Uint8Array

  writeFile(path, bytes) {
    this.#files.set(path, bytes);
  }

  readFile(path) {
    if (!this.#files.has(path)) {
      throw new Error('no such file: ' + path);
    }
    return this.#files.get(path);
  }

  readDir(dir) {
    const prefix = dir.endsWith('/') ? dir : dir + '/';
    const names = [];
    for (const path of this.#files.keys()) {
      if (path.startsWith(prefix)) {
        const rest = path.slice(prefix.length);
        if (rest.length > 0 && !rest.includes('/')) names.push(rest);
      }
    }
    return names;
  }
}
