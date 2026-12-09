// From @spoon/ix (packages/ix/src/fd-table.js), copied as it stands. Change it there, then copy again.
// A per-process file-descriptor table: maps integer fds to fd objects
// (pipes, sockets, files — anything with the pollable-stream shape).
export class FdTable {
  #entries = new Map(); // fd -> object

  // Allocate the lowest unused fd and store obj there.
  open(obj) {
    let fd = 0;
    while (this.#entries.has(fd)) fd++;
    this.#entries.set(fd, obj);
    return fd;
  }

  get(fd) {
    return this.#entries.get(fd);
  }

  close(fd) {
    this.#entries.delete(fd);
  }
}
