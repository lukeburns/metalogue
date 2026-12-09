// From @spoon/ix (packages/ix/src/kernel.js), copied as it stands. Change it there, then copy again.
import { Process } from './process.js';
import { Vfs } from './vfs.js';

// The Kernel owns the process table and wires processes' fds together.
// It is "the JavaScript between the guests": connect() carries bytes from one
// process's stdout into the next's stdin. It also holds one shared filesystem
// (Vfs) that every process sees via io.fs — coherent state, not per-process mocks.
export class Kernel {
  #procs = [];
  #connectedStdin = new Set(); // processes whose stdin is fed by a connect()
  #started = new Set();
  #fs;

  constructor(fs = new Vfs()) {
    this.#fs = fs;
  }

  get fs() {
    return this.#fs;
  }

  // A process's filesystem authority is a grant, not ambient. Pass an explicit
  // `fs` — a scoped Vfs (see ScopedVfs), or `null` for no filesystem at all.
  // Omit it and the process shares the kernel fs, so existing callers are
  // unchanged; the cap-native discipline is simply "always pass a grant."
  spawn(program, { fs } = {}) {
    const grant = fs === undefined ? this.#fs : fs;
    const proc = new Process(program, { fs: grant });
    this.#procs.push(proc);
    return proc;
  }

  // Carry bytes from `from`'s stdout into `to`'s stdin, propagating EOF.
  // Set up before start(); when `from` exits its stdout auto-EOFs, ending
  // `to`'s stdin — exactly the Unix pipe lifecycle.
  connect(from, to) {
    this.#connectedStdin.add(to);
    (async () => {
      for (;;) {
        const chunk = await from.stdout.read();
        if (chunk === null) {
          to.stdin.end();
          return;
        }
        to.stdin.write(chunk);
      }
    })();
  }

  // Spawn a chain of programs and connect adjacent stdout -> stdin.
  // Returns the process array; the tail's stdout carries the final output.
  pipeline(programs, opts = {}) {
    const procs = programs.map((program) => this.spawn(program, opts));
    for (let i = 0; i + 1 < procs.length; i++) {
      this.connect(procs[i], procs[i + 1]);
    }
    return procs;
  }

  start() {
    for (const proc of this.#procs) {
      if (this.#started.has(proc)) continue; // already running — don't re-run
      this.#started.add(proc);
      // No upstream connected to this stdin → it reads as empty (/dev/null).
      if (!this.#connectedStdin.has(proc)) proc.stdin.end();
      proc.start();
    }
  }
}

