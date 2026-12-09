// From @spoon/ix (packages/ix/src/port.js), copied as it stands. Change it there, then copy again.
// A process that lives somewhere else: behind a message port. Whatever is at the
// far end (a sandboxed frame, a worker, another window) is run as an ordinary ix
// Process. Its standard streams and its filesystem grant are carried over the
// port, so the far side holds exactly what the kernel handed this process and
// has no other way to ask for anything: the port is its whole world.
//
// This is where the grant stops being a convention. A program written as a
// function in the host's own realm can reach around its io; a guest behind a
// port cannot, because the only thing that crosses is what these two halves
// carry.
//
// That is a statement about what the guest can ask of the HOST. It says nothing
// about what else the guest's own realm can reach: a frame or worker with
// network access can still send anything it was granted out to the internet.
// Confining that is the embedder's job (a content security policy, a worker
// with no network), not something a port can do.
//
//   host:   const program = portProgram(port1);
//           const proc = kernel.spawn(program, { fs: grant });
//           ... kernel.connect(...), kernel.start() ...
//           program.close(0);            // end it from outside
//   guest:  const io = connectGuest(port2);
//           await io.stdin.read(); io.stdout.write(x); await io.fs.readFile('a');
//
// A port is anything with postMessage(data) and an onmessage property
// (a MessagePort, a Worker, a node MessagePort). Chunks are whatever the port
// can carry (structured-cloneable values).
const FS_CALLS = ['readFile', 'readDir', 'writeFile', 'removeFile'];

export function portProgram(port) {
  let finish;
  const done = new Promise((resolve) => { finish = resolve; });
  const program = (io) => {
    port.onmessage = ({ data: m }) => {
      if (!m || typeof m !== 'object') return;
      if (m.op === 'write') {
        const pipe = m.fd === 1 ? io.stdout : m.fd === 2 ? io.stderr : null;
        // (a write after the process has ended goes nowhere, as to a closed fd)
        if (pipe) { try { pipe.write(m.chunk); } catch {} }
      } else if (m.op === 'fs') {
        // The guest names a call and its arguments; only the granted filesystem
        // answers, and only through its own surface. No grant: nothing to call.
        Promise.resolve().then(() => {
          if (io.fs == null) throw new Error('no filesystem was granted');
          if (!FS_CALLS.includes(m.call) || typeof io.fs[m.call] !== 'function') throw new Error('not allowed: ' + m.call);
          return io.fs[m.call](...(Array.isArray(m.args) ? m.args : []));
        }).then(
          (value) => port.postMessage({ op: 'fs', id: m.id, value }),
          (err) => port.postMessage({ op: 'fs', id: m.id, error: String(err && err.message || err) }),
        );
      } else if (m.op === 'exit') {
        finish(Number.isInteger(m.code) ? m.code : 0);
      }
    };
    (async () => {
      for (;;) {
        const chunk = await Promise.race([io.stdin.read(), done.then(() => undefined)]);
        if (chunk === undefined) return; // closed from outside
        if (chunk === null) { port.postMessage({ op: 'end' }); return; }
        port.postMessage({ op: 'read', chunk });
      }
    })();
    return done.then((code) => { port.onmessage = null; return code; });
  };
  // End the process from the host's side (the guest went away, or is being cut off).
  program.close = (code = 0) => finish(code);
  return program;
}

// The guest's half. Self-contained on purpose: a host can ship it to a frame or
// worker as text with `connectGuest.toString()`.
export function connectGuest(port) {
  const chunks = [], readers = [], calls = new Map();
  let ended = false, n = 0;
  port.onmessage = ({ data: m }) => {
    if (!m || typeof m !== 'object') return;
    if (m.op === 'read') { const r = readers.shift(); if (r) r(m.chunk); else chunks.push(m.chunk); }
    else if (m.op === 'end') { ended = true; while (readers.length) readers.shift()(null); }
    else if (m.op === 'fs') {
      const c = calls.get(m.id);
      if (!c) return;
      calls.delete(m.id);
      if ('error' in m) c.reject(new Error(m.error)); else c.resolve(m.value);
    }
  };
  const fs = (call) => (...args) => new Promise((resolve, reject) => {
    const id = ++n;
    calls.set(id, { resolve, reject });
    port.postMessage({ op: 'fs', id, call, args });
  });
  return {
    stdin: { read: () => chunks.length ? Promise.resolve(chunks.shift()) : ended ? Promise.resolve(null) : new Promise((r) => readers.push(r)) },
    stdout: { write: (chunk) => port.postMessage({ op: 'write', fd: 1, chunk }) },
    stderr: { write: (chunk) => port.postMessage({ op: 'write', fd: 2, chunk }) },
    fs: { readFile: fs('readFile'), readDir: fs('readDir'), writeFile: fs('writeFile'), removeFile: fs('removeFile') },
    exit: (code = 0) => port.postMessage({ op: 'exit', code }),
  };
}
