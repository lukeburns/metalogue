// From @spoon/ix (packages/ix/src/pipe.js), copied as it stands. Change it there, then copy again.
// A Pipe is a unidirectional byte channel — the keystone "pollable stream".
// read() resolves with the next chunk, or null at EOF.
export class Pipe {
  #chunks = [];   // buffered data waiting to be read
  #readers = [];  // resolvers for read() calls parked waiting for data
  #ended = false; // write side closed — drained reads see EOF (null)

  write(chunk) {
    if (this.#ended) {
      throw new Error('write to ended pipe');
    }
    const reader = this.#readers.shift();
    if (reader) {
      reader(chunk);
    } else {
      this.#chunks.push(chunk);
    }
  }

  end() {
    this.#ended = true;
    while (this.#readers.length > 0) {
      this.#readers.shift()(null);
    }
  }

  read() {
    if (this.#chunks.length > 0) {
      return Promise.resolve(this.#chunks.shift());
    }
    if (this.#ended) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      this.#readers.push(resolve);
    });
  }
}
