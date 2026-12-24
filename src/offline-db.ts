// Opens a saved area's place database where it lies: SQLite, compiled to WebAssembly by its own makers, reads only the
// pages a question needs, so a large city doesn't have to fit in memory.
import type { Sqlite3Result, Sqlite3Static } from '@sqlite.org/sqlite-wasm';

/** Reads part of a file. SQLite waits for it, so in a browser this only works inside a worker. */
export type ReadPart = (offset: number, length: number) => Uint8Array;
export type Row = Record<string, string | number | null>;
/** Runs a query and gives every row. */
export type Database = (sql: string, values?: readonly (string | number)[]) => Row[];

const fileSystem = 'wayline-saved-areas';
/** SQLite asks for a page of 4 KB at a time. Reading a few more beside it saves most of the trips to the disk. */
const blockSize = 1 << 16;
const mostBlocks = 128;

const files = new Map<string, { size: number; read: ReadPart }>();
const ready = new WeakSet<Sqlite3Static>();

/** `read`, keeping the blocks it read last. */
function inBlocks(size: number, read: ReadPart): ReadPart {
  const blocks = new Map<number, Uint8Array>();
  const block = (index: number) => {
    let bytes = blocks.get(index);
    if (bytes) blocks.delete(index);
    else bytes = read(index * blockSize, Math.min(blockSize, size - index * blockSize));
    // The newest is last, so the first is the one that has gone unused the longest.
    blocks.set(index, bytes);
    if (blocks.size > mostBlocks) blocks.delete(blocks.keys().next().value!);
    return bytes;
  };
  return (offset, length) => {
    const part = new Uint8Array(length);
    for (let done = 0; done < length;) {
      const index = Math.floor((offset + done) / blockSize);
      const from = offset + done - index * blockSize;
      const piece = block(index).subarray(from, from + length - done);
      if (!piece.length) throw new Error('The saved area is shorter than it was.');
      part.set(piece, done);
      done += piece.length;
    }
    return part;
  };
}

/** Teaches SQLite to read the files in `files`. It never writes: each file is finished before it is saved. */
function addFileSystem(sqlite3: Sqlite3Static) {
  if (ready.has(sqlite3)) return;
  const { capi, wasm } = sqlite3;
  const open = new Map<unknown, { size: number; read: ReadPart }>();
  const io = new capi.sqlite3_io_methods();
  const vfs = new capi.sqlite3_vfs();
  const usual = new capi.sqlite3_vfs(capi.sqlite3_vfs_find(null as never));
  // The package's types leave out some of the fields of SQLite's own structures.
  type Fields = Record<string, number>;
  (io as unknown as Fields).$iVersion = 1;
  const { $xRandomness, $xSleep } = usual as unknown as Fields;
  Object.assign(vfs, {
    $iVersion: 1, $mxPathname: 1024, $xRandomness, $xSleep,
    $szOsFile: (capi.sqlite3_file as unknown as { structInfo: { sizeof: number } }).structInfo.sizeof,
  });
  usual.dispose();
  const number = (value: number) => () => value as Sqlite3Result;
  const fine = number(capi.SQLITE_OK);
  sqlite3.vfs.installVfs({
    io: {
      struct: io,
      methods: {
        xClose(file) { open.delete(file); return 0; },
        xRead(file, to, length, offset) {
          try {
            const { size, read } = open.get(file)!;
            const from = Number(offset);
            const there = Math.max(0, Math.min(length, size - from));
            const memory = wasm.heap8u();
            if (there) memory.set(read(from, there), Number(to));
            if (there === length) return 0;
            memory.fill(0, Number(to) + there, Number(to) + length);
            return capi.SQLITE_IOERR_SHORT_READ;
          } catch {
            return capi.SQLITE_IOERR_READ;
          }
        },
        xWrite: () => capi.SQLITE_READONLY,
        xTruncate: () => capi.SQLITE_READONLY,
        xSync: fine,
        xFileSize(file, size) { wasm.poke64(size, BigInt(open.get(file)!.size)); return 0; },
        xLock: fine,
        xUnlock: fine,
        xCheckReservedLock(_file, held) { wasm.poke32(held, 0); return 0; },
        xFileControl: () => capi.SQLITE_NOTFOUND,
        xSectorSize: number(4096),
        xDeviceCharacteristics: number(capi.SQLITE_IOCAP_IMMUTABLE),
      },
    },
    vfs: {
      struct: vfs,
      name: fileSystem,
      methods: {
        xOpen(_vfs, name, file, flags, flagsOut) {
          const found = name ? files.get(wasm.cstrToJs(name) ?? '') : undefined;
          if (!found) return capi.SQLITE_CANTOPEN;
          open.set(file, found);
          const handle = new capi.sqlite3_file(file);
          handle.$pMethods = io.pointer;
          handle.dispose();
          if (flagsOut) wasm.poke32(flagsOut, flags);
          return 0;
        },
        xDelete: fine,
        // There is never a journal beside a file.
        xAccess(_vfs, _name, _flags, there) { wasm.poke32(there, 0); return 0; },
        xFullPathname: (_vfs, name, length, to) => (wasm.cstrncpy(to, name, length) < length ? 0 : capi.SQLITE_CANTOPEN),
        xCurrentTime(_vfs, to) { wasm.poke(to, 2440587.5 + Date.now() / 86_400_000, 'double'); return 0; },
      },
    },
  });
  ready.add(sqlite3);
}

/** Opens the database in a file that is only read. */
export function openDatabase(sqlite3: Sqlite3Static, name: string, size: number, read: ReadPart): { rows: Database; close: () => void } {
  addFileSystem(sqlite3);
  files.set(name, { size, read: inBlocks(size, read) });
  const database = new sqlite3.oo1.DB({ filename: name, flags: 'r', vfs: fileSystem });
  database.exec('PRAGMA temp_store = MEMORY');
  return {
    rows: (sql, values) => database.exec({ sql, bind: values?.length ? [...values] : undefined, rowMode: 'object', returnValue: 'resultRows' }) as Row[],
    close() {
      database.close();
      files.delete(name);
    },
  };
}
