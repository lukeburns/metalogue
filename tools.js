// The small programs an AI may run on a page's files: each one a guest, alone in a worker,
// holding only what came down its port (its streams, and the files it was granted). The page
// spawns one worker for each stage of a command and joins them with pipes (see runCommand in
// index.html). Text in, text out, a number to say how it went: 0 for done, 1 for "no", 2 for misuse.
import { connectGuest } from './vendor/ix/port.js';

const all = async io => { let t = ''; for (let c; (c = await io.stdin.read()) !== null;) t += c; return t; };
// What a program works on: the files it names, or what comes down the pipe.
const input = async (io, files) => files.length ? (await Promise.all(files.map(f => io.fs.readFile(f)))).join('\n') : all(io);
const lines = t => (t.endsWith('\n') ? t.slice(0, -1) : t).split('\n');
const out = (io, list) => { if (list.length) io.stdout.write(list.join('\n') + '\n'); };
const count = (args, dflt) => { const i = args.findIndex(a => /^-(n|\d+)$/.test(a)); if (i < 0) return [dflt, args]; const n = args[i] === '-n' ? Number(args[i + 1]) : Number(args[i].slice(1)); return [n, args.filter((_, k) => k !== i && !(args[i] === '-n' && k === i + 1))]; };
const pattern = (p, flags) => { try { return new RegExp(p, flags); } catch { return new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags); } };

const programs = {
  async ls(io) { out(io, (await io.fs.readDir('/')).sort()); return 0; },
  async cat(io, args) { io.stdout.write(await input(io, args)); return 0; },
  async head(io, args) { const [n, files] = count(args, 10); out(io, lines(await input(io, files)).slice(0, n)); return 0; },
  async tail(io, args) { const [n, files] = count(args, 10); out(io, lines(await input(io, files)).slice(-n)); return 0; },
  async wc(io, args) { const t = await input(io, args.filter(a => !a.startsWith('-'))); out(io, [`${t ? lines(t).length : 0} lines, ${t.length} characters`]); return 0; },
  // grep [-n] [-i] [-v] [-c] pattern [file...]
  async grep(io, args) {
    const flags = args.filter(a => /^-[nivc]+$/.test(a)).join(''), rest = args.filter(a => !/^-[nivc]+$/.test(a));
    if (!rest.length) { io.stderr.write('grep: give a pattern, then a file: grep -n click script.js\n'); return 2; }
    const re = pattern(rest[0], flags.includes('i') ? 'i' : ''), files = rest.slice(1), found = [];
    for (const f of files.length ? files : [null]) {
      lines(f === null ? await all(io) : await io.fs.readFile(f)).forEach((line, i) => {
        if (re.test(line) !== flags.includes('v')) found.push((files.length > 1 ? f + ':' : '') + (flags.includes('n') ? i + 1 + ':' : '') + line);
      });
    }
    out(io, flags.includes('c') ? [String(found.length)] : found);
    return found.length ? 0 : 1;
  },
  // sub file "old text" "new text": put new in place of old, which must be there exactly once.
  // When it is not, the answer shows where to look, so that the next try can copy from the file.
  async sub(io, args) {
    if (args.length !== 3) { io.stderr.write('sub: give a file, the old text and the new text, in that order: sub script.js "old" "new"\n'); return 2; }
    const [file, old, neu] = args, was = await io.fs.readFile(file), rows = lines(was), numbered = list => list.map(i => `${i + 1}: ${rows[i]}`).join('\n');
    if (!old) { io.stderr.write('sub: the old text is empty. Give the text now in the file that is to be replaced.\n'); return 2; }
    let n = was.split(old).length - 1, at = old;
    if (n === 0) {
      // (the same words with other spacing or line breaks, or none, count as the same place)
      const loose = new RegExp(old.trim().split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'), 'g'), hits = was.match(loose) || [];
      if (hits.length === 1) { at = hits[0]; n = 1; }
    }
    if (n === 1) { await io.fs.writeFile(file, was.replace(at, () => neu)); out(io, [`changed ${file}`]); return 0; }
    if (n > 1) {
      const first = old.trim().split('\n')[0], where = rows.map((r, i) => r.includes(first) ? i : -1).filter(i => i >= 0).slice(0, 6);
      io.stderr.write(`sub: the old text is in ${file} ${n} times, so it is not clear which to change. Nothing was changed.\n${numbered(where)}\nGive a longer old text: the whole of the one line to change.\n`);
      return 1;
    }
    const words = [...new Set(old.match(/[A-Za-z0-9_]{3,}/g) || [])], score = r => words.filter(w => r.includes(w)).length;
    const near = rows.map((r, i) => [score(r), i]).filter(([sc]) => sc > 0).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, 4).map(([, i]) => i).sort((a, b) => a - b);
    io.stderr.write(`sub: the old text is not in ${file}. Nothing was changed.\n` + (near.length ? `The nearest lines of ${file} are:\n${numbered(near)}\nGive as the old text one of these lines, copied exactly.\n` : `${file} has nothing like it. It begins:\n${numbered(rows.slice(0, 5).map((_, i) => i))}\n`));
    return 1;
  },
  // sed [-n] [-i] script [file], where script is s/a/b/[gi], or Nd, N,Md, Np, N,Mp (N a line number).
  async sed(io, args) {
    const quiet = args.includes('-n'), inPlace = args.includes('-i'), rest = args.filter(a => a !== '-n' && a !== '-i');
    const m = /^(\d+)?(?:,(\d+))?(d|p|s(.)((?:\\.|(?!\4).)*)\4((?:\\.|(?!\4).)*)\4([gi]*))$/.exec(rest[0] || '');
    if (!m) { io.stderr.write('sed: the script must be like s/old/new/g, or 3d, or 2,5p\n'); return 2; }
    const from = m[1] ? Number(m[1]) : 1, to = m[2] ? Number(m[2]) : m[1] ? from : Infinity, verb = m[3][0];
    const re = verb === 's' ? pattern(m[5], m[7]) : null, put = verb === 's' ? m[6].replace(/\\(.)|&|\$/g, (all, c) => all === '&' ? '$&' : all === '$' ? '$$' : c === 'n' ? '\n' : /\d/.test(c) ? '$' + c : c) : '';
    const made = [];
    lines(await input(io, rest.slice(1))).forEach((line, i) => {
      const on = i + 1 >= from && i + 1 <= to;
      if (verb === 'd') { if (!on) made.push(line); }
      else if (verb === 'p') { if (on || !quiet) made.push(line); if (on && !quiet) made.push(line); }
      else made.push(on ? line.replace(re, put) : line);
    });
    if (inPlace) { if (!rest[1]) { io.stderr.write('sed: -i needs a file\n'); return 2; } await io.fs.writeFile(rest[1], made.join('\n')); out(io, [`changed ${rest[1]}`]); }
    else out(io, made);
    return 0;
  },
};

onmessage = async ({ data }) => {
  const io = connectGuest(data.port), [name, ...args] = data.argv;
  let code = 2;
  try {
    if (!Object.hasOwn(programs, name)) { io.stderr.write(`${name}: there is no such program. There are: ${Object.keys(programs).join(', ')}.\n`); code = 127; }
    else code = await programs[name](io, args);
  } catch (e) { io.stderr.write(`${name}: ${e.message}\n`); code = 2; }
  io.exit(code);
};
