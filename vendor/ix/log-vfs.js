// From @spoon/ix (packages/ix/src/log-vfs.js), copied as it stands. Change it there, then copy again.
// A Vfs in which every change is an event. Nothing is overwritten: a write (or a
// removal) is appended to a log, and the filesystem "now" is just the latest entry
// for each path. So the same object answers three questions a plain Vfs cannot:
// what did this file say before (history), what did the whole tree look like then
// (asOf), and what changed since I last looked (subscribe / the log itself).
//
// It presents the same writeFile/readFile/readDir surface as Vfs, so it drops in
// under a ScopedVfs or a Kernel unchanged. An entry may carry `meta` (who, when,
// which outside event it stands for); the log does not interpret it. A host that
// keeps its own durable record of events (a conversation, a commit graph) can
// rebuild a LogVfs from them, and can turn each new entry into one of its own by
// subscribing: the log is the seam, not the storage.
export class LogVfs {
  #log = []; // { seq, path, bytes (null = removed), meta }
  #latest = new Map(); // path -> seq of its newest entry
  #listeners = new Set();

  static #same(a, b) {
    if (a === b) return true;
    if (a == null || b == null || typeof a === 'string' || typeof b === 'string') return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  #append(path, bytes, meta) {
    const had = this.#latest.has(path) ? this.#log[this.#latest.get(path)] : null;
    // A write that changes nothing is not an event.
    if (had ? LogVfs.#same(had.bytes, bytes) : bytes === null) return had ? had.seq : -1;
    const entry = { seq: this.#log.length, path, bytes, meta };
    this.#log.push(entry);
    this.#latest.set(path, entry.seq);
    for (const fn of this.#listeners) fn(entry);
    return entry.seq;
  }

  // Returns the seq of the entry that now holds this content.
  writeFile(path, bytes, meta) {
    if (bytes == null) throw new Error('writeFile needs content: ' + path);
    return this.#append(path, bytes, meta);
  }

  removeFile(path, meta) {
    if (!this.#has(path, this.#log.length)) throw new Error('no such file: ' + path);
    return this.#append(path, null, meta);
  }

  // The newest entry for `path` among the first `upto` entries, or null.
  #entry(path, upto) {
    if (upto >= this.#log.length) {
      return this.#latest.has(path) ? this.#log[this.#latest.get(path)] : null;
    }
    for (let i = upto - 1; i >= 0; i--) if (this.#log[i].path === path) return this.#log[i];
    return null;
  }

  #has(path, upto) {
    const e = this.#entry(path, upto);
    return e !== null && e.bytes !== null;
  }

  #read(path, upto) {
    const e = this.#entry(path, upto);
    if (e === null || e.bytes === null) throw new Error('no such file: ' + path);
    return e.bytes;
  }

  #dir(dir, upto) {
    const prefix = dir.endsWith('/') ? dir : dir + '/';
    const names = [];
    const seen = new Set();
    for (let i = Math.min(upto, this.#log.length) - 1; i >= 0; i--) {
      const { path, bytes } = this.#log[i];
      if (seen.has(path)) continue;
      seen.add(path);
      if (bytes === null || !path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      if (rest.length > 0 && !rest.includes('/')) names.push(rest);
    }
    return names.reverse();
  }

  readFile(path) {
    return this.#read(path, this.#log.length);
  }

  readDir(dir) {
    return this.#dir(dir, this.#log.length);
  }

  // How many events there have been. Also the `seq` the next one will get.
  get length() {
    return this.#log.length;
  }

  // The events, oldest first (a copy: the log itself is append-only).
  log() {
    return this.#log.slice();
  }

  // Every entry for one path, oldest first.
  history(path) {
    return this.#log.filter((e) => e.path === path);
  }

  // The tree as it stood after the first `length` events: a read-only view with
  // the Vfs surface. asOf(0) is empty; asOf(fs.length) reads as the fs does now
  // and stays there while the fs moves on.
  asOf(length) {
    const upto = Math.max(0, Math.min(length, this.#log.length));
    const past = () => {
      throw new Error('read-only: this is a view of the past');
    };
    return {
      readFile: (path) => this.#read(path, upto),
      readDir: (dir) => this.#dir(dir, upto),
      writeFile: past,
      removeFile: past,
    };
  }

  // Be told of each new event as it is appended. Returns the way to stop.
  subscribe(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }
}
