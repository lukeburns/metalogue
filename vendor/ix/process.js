// From @spoon/ix (packages/ix/src/process.js), copied as it stands. Change it there, then copy again.
import { Pipe } from './pipe.js';
import { FdTable } from './fd-table.js';

// A Process runs a "program" — an async function (io) => exitCode — over its
// standard streams. It owns an FdTable with stdin/stdout/stderr at fds 0/1/2.
// A guest run by a runtime adapter is one kind of program; a plain JS function
// is another.
export class Process {
  #program;
  #exit;

  constructor(program, { fs } = {}) {
    this.#program = program;
    this.fs = fs; // shared filesystem (provided by the kernel)
    this.stdin = new Pipe();
    this.stdout = new Pipe();
    this.stderr = new Pipe();
    this.fds = new FdTable();
    this.fds.open(this.stdin); // 0
    this.fds.open(this.stdout); // 1
    this.fds.open(this.stderr); // 2
  }

  start() {
    // Only a granted filesystem appears in io: a process with no fs grant has
    // no io.fs at all (not even undefined), so ambient filesystem authority
    // cannot leak — the fd-table already carries every other authority the
    // process holds. This is the one ambient seam ix had, closed.
    const io = { stdin: this.stdin, stdout: this.stdout, stderr: this.stderr };
    if (this.fs != null) io.fs = this.fs;
    this.#exit = Promise.resolve(this.#program(io)).then((code) => {
      // A process's output fds close when it exits — readers see EOF even if
      // the program forgot to close them. (This is the hang the SDK demo hit.)
      this.stdout.end();
      this.stderr.end();
      return code;
    });
  }

  wait() {
    return this.#exit;
  }
}
