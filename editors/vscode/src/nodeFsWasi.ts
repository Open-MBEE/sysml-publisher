// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The extension host's WASI: the browser shim's syscall surface over
// node:fs. Node's own WASI answers fd_readdir with ENOSYS on Windows,
// and the engine's first Dir[] aborts the preview there; the shim
// implements the syscalls in JavaScript, so the host's mounts behave
// the same on every platform. The two fd classes here are the engine's
// whole filesystem view — an open file and an fs-backed directory —
// preopened at /app and /workspace. Writes land on the real disk
// through the same calls the dynamic preview's publish makes, the
// swap's rename included (CLI-4), and reads come straight from the
// mount, so the engine needs no seeded file lists. The protocols are
// the shim's own, mirrored from OpenDirectory and PreopenDirectory.

import {
  closeSync,
  constants as fsConstants,
  fsyncSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeSync,
} from "fs";
import * as path from "path";
import { Fd, wasi, WASI } from "@bjorn3/browser_wasi_shim";

// errnoOf maps a node error to the WASI errno the guest reads. The
// common failures carry their codes; anything else is a plain I/O
// error — the guest's message shows the operation either way.
function errnoOf(e: unknown): number {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  switch (code) {
    case "ENOENT":
      return wasi.ERRNO_NOENT;
    case "EEXIST":
      return wasi.ERRNO_EXIST;
    case "EISDIR":
      return wasi.ERRNO_ISDIR;
    case "ENOTDIR":
      return wasi.ERRNO_NOTDIR;
    case "ENOTEMPTY":
      return wasi.ERRNO_NOTEMPTY;
    case "EACCES":
    case "EPERM":
      return wasi.ERRNO_ACCES;
    case "EXDEV":
      return wasi.ERRNO_XDEV;
    case "ENAMETOOLONG":
      return wasi.ERRNO_NAMETOOLONG;
    default:
      return wasi.ERRNO_IO;
  }
}

function filetypeOf(s: { isDirectory(): boolean }): number {
  return s.isDirectory() ? wasi.FILETYPE_DIRECTORY : wasi.FILETYPE_REGULAR_FILE;
}

// WasiFilestat is the shim's Filestat with the spec's field offsets:
// the shim's own write_bytes puts the times over the size (atim at
// +38 over size at +32), which a nonzero time turns into a garbage
// size — Ruby answered "file too big for single read" for a 1990-byte
// template. The real layout is the 8-aligned one: size at +32, the
// times at +40/+48/+56. The in-memory engine never met this: its own
// filestats carry zero times, and zeros overwrite harmlessly.
class WasiFilestat extends wasi.Filestat {
  write_bytes(view: DataView, ptr: number): void {
    view.setBigUint64(ptr, this.dev, true);
    view.setBigUint64(ptr + 8, this.ino, true);
    view.setUint8(ptr + 16, this.filetype);
    view.setBigUint64(ptr + 24, this.nlink, true);
    view.setBigUint64(ptr + 32, this.size, true);
    view.setBigUint64(ptr + 40, this.atim, true);
    view.setBigUint64(ptr + 48, this.mtim, true);
    view.setBigUint64(ptr + 56, this.ctim, true);
  }
}

// filestatOf is a node stat over the corrected layout: the fields
// write_bytes serializes, the times in nanoseconds.
function filestatOf(s: import("fs").Stats): wasi.Filestat {
  const fs_ = new WasiFilestat(BigInt(s.ino), filetypeOf(s), BigInt(s.size));
  fs_.dev = BigInt(s.dev);
  fs_.nlink = BigInt(s.nlink);
  const ns = 1_000_000n;
  fs_.atim = BigInt(Math.floor(s.atimeMs)) * ns;
  fs_.mtim = BigInt(Math.floor(s.mtimeMs)) * ns;
  fs_.ctim = BigInt(Math.floor(s.ctimeMs)) * ns;
  return fs_;
}

// NodeOpenFile is one file open on the real fs. The offset is ours
// (node's fs has no tell): every read and write passes its position,
// fd_seek moves it, the WASI read and write advance it.
class NodeOpenFile extends Fd {
  constructor(
    private readonly fd: number,
    private pos: number = 0,
  ) {
    super();
  }

  fd_read(size: number): { ret: number; data: Uint8Array } {
    try {
      const buf = Buffer.alloc(size);
      const n = readSync(this.fd, buf, 0, size, this.pos);
      this.pos += n;
      return { ret: wasi.ERRNO_SUCCESS, data: buf.subarray(0, n) };
    } catch (e) {
      return { ret: errnoOf(e), data: new Uint8Array() };
    }
  }

  fd_write(data: Uint8Array): { ret: number; nwritten: number } {
    try {
      const n = writeSync(this.fd, data, 0, data.byteLength, this.pos);
      this.pos += n;
      return { ret: wasi.ERRNO_SUCCESS, nwritten: n };
    } catch (e) {
      return { ret: errnoOf(e), nwritten: 0 };
    }
  }

  fd_seek(offset: bigint, whence: number): { ret: number; offset: bigint } {
    try {
      if (whence === 0) {
        this.pos = Number(offset);
      } else if (whence === 1) {
        this.pos += Number(offset);
      } else {
        this.pos = Number(fstatSync(this.fd).size) + Number(offset);
      }
      return { ret: wasi.ERRNO_SUCCESS, offset: BigInt(this.pos) };
    } catch (e) {
      return { ret: errnoOf(e), offset: 0n };
    }
  }

  fd_tell(): { ret: number; offset: bigint } {
    return { ret: wasi.ERRNO_SUCCESS, offset: BigInt(this.pos) };
  }

  fd_filestat_get(): { ret: number; filestat: wasi.Filestat | null } {
    try {
      return { ret: wasi.ERRNO_SUCCESS, filestat: filestatOf(fstatSync(this.fd)) };
    } catch (e) {
      return { ret: errnoOf(e), filestat: null };
    }
  }

  fd_fdstat_get(): { ret: number; fdstat: wasi.Fdstat | null } {
    try {
      return {
        ret: wasi.ERRNO_SUCCESS,
        fdstat: new wasi.Fdstat(filetypeOf(fstatSync(this.fd)), 0),
      };
    } catch (e) {
      return { ret: errnoOf(e), fdstat: null };
    }
  }

  fd_sync(): number {
    try {
      fsyncSync(this.fd);
      return wasi.ERRNO_SUCCESS;
    } catch (e) {
      return errnoOf(e);
    }
  }

  fd_close(): number {
    try {
      closeSync(this.fd);
    } catch {
      // double close is harmless
    }
    return wasi.ERRNO_SUCCESS;
  }
}

// NodeDirFd is a directory on the real fs — the preopens' class and the
// class an open returns for a directory. Every path_* the WASI class
// delivers is relative to this directory; resolve joins it on the
// mount's real root. path_lookup answers NOTSUP on purpose: only
// path_link consumes its inode, and the driver never links — a loud
// failure beats a fake success.
class NodeDirFd extends Fd {
  constructor(protected readonly root: string) {
    super();
  }

  resolve(rel: string): string {
    return rel === "" || rel === "." ? this.root : this.root + "/" + rel;
  }

  fd_fdstat_get(): { ret: number; fdstat: wasi.Fdstat | null } {
    return { ret: wasi.ERRNO_SUCCESS, fdstat: new wasi.Fdstat(wasi.FILETYPE_DIRECTORY, 0) };
  }

  fd_filestat_get(): { ret: number; filestat: wasi.Filestat | null } {
    return this.path_filestat_get(0, ".");
  }

  path_filestat_get(_flags: number, rel: string): { ret: number; filestat: wasi.Filestat | null } {
    try {
      return { ret: wasi.ERRNO_SUCCESS, filestat: filestatOf(statSync(this.resolve(rel))) };
    } catch (e) {
      return { ret: errnoOf(e), filestat: null };
    }
  }

  path_open(
    _dirflags: number,
    rel: string,
    oflags: number,
    rights_base: bigint,
    _rights_inheriting: bigint,
    fd_flags: number,
  ): { ret: number; fd_obj: Fd | null } {
    try {
      const p = this.resolve(rel);
      const wantDir = (oflags & wasi.OFLAGS_DIRECTORY) !== 0;
      const wantCreate = (oflags & wasi.OFLAGS_CREAT) !== 0;
      // The stat answers what exists; a miss is only an error for an
      // open that did not ask for creation.
      let s: import("fs").Stats | null = null;
      try {
        s = statSync(p);
      } catch (e) {
        if (!wantCreate || errnoOf(e) !== wasi.ERRNO_NOENT) {
          return { ret: errnoOf(e), fd_obj: null };
        }
      }
      if (s !== null && s.isDirectory()) {
        return { ret: wasi.ERRNO_SUCCESS, fd_obj: new NodeOpenDir(p) };
      }
      if (wantDir) {
        if (s === null && wantCreate) {
          mkdirSync(p, { mode: 0o777 });
          return { ret: wasi.ERRNO_SUCCESS, fd_obj: new NodeOpenDir(p) };
        }
        return { ret: wasi.ERRNO_NOTDIR, fd_obj: null };
      }
      if (s !== null && wantCreate && (oflags & wasi.OFLAGS_EXCL)) {
        return { ret: wasi.ERRNO_EXIST, fd_obj: null };
      }
      // Ruby's wasm build passes rights_base=0 for every open — it
      // relies on the mount granting rights, and the shim's in-memory
      // files ignore rights entirely, so the browser worker never
      // needed them. On the real fs the mode decides read/write, and
      // the write intent is in oflags and fdflags: CREAT or TRUNC
      // truncates or creates for writing, APPEND opens for appending.
      // Everything else is a read. Rights the guest does ask for are
      // still honored.
      const wantRead = (rights_base & BigInt(wasi.RIGHTS_FD_READ)) !== 0n;
      const wantWrite = (rights_base & BigInt(wasi.RIGHTS_FD_WRITE)) !== 0n;
      const writeIntent = wantWrite ||
        (oflags & (wasi.OFLAGS_CREAT | wasi.OFLAGS_TRUNC)) !== 0 ||
        (fd_flags & 1 /* FDFLAGS_APPEND */) !== 0;
      // The access mode and the creation flags come from Node's own
      // constants: their numbers are platform-specific (on Windows
      // O_CREAT is 0o400, not POSIX's 0o100, and the POSIX value openSync
      // rejects with EINVAL).
      let flags = wantWrite ? (wantRead ? fsConstants.O_RDWR : fsConstants.O_WRONLY)
        : writeIntent ? fsConstants.O_RDWR : fsConstants.O_RDONLY;
      if ((oflags & wasi.OFLAGS_CREAT) !== 0) {
        flags |= fsConstants.O_CREAT;
        if ((oflags & wasi.OFLAGS_EXCL) !== 0) {
          flags |= fsConstants.O_EXCL;
        }
      }
      if ((oflags & wasi.OFLAGS_TRUNC) !== 0) {
        flags |= fsConstants.O_TRUNC;
      }
      // APPEND starts at the end; the writes that follow are sequential
      // appends of their own.
      const start = s !== null && (fd_flags & 1 /* FDFLAGS_APPEND */)
        ? Number(s.size)
        : 0;
      return { ret: wasi.ERRNO_SUCCESS, fd_obj: new NodeOpenFile(openSync(p, flags), start) };
    } catch (e) {
      return { ret: errnoOf(e), fd_obj: null };
    }
  }

  path_create_directory(rel: string): number {
    try {
      mkdirSync(this.resolve(rel), { mode: 0o777 });
      return wasi.ERRNO_SUCCESS;
    } catch (e) {
      return errnoOf(e);
    }
  }

  path_unlink_file(rel: string): number {
    try {
      unlinkSync(this.resolve(rel));
      return wasi.ERRNO_SUCCESS;
    } catch (e) {
      return errnoOf(e);
    }
  }

  path_remove_directory(rel: string): number {
    try {
      rmdirSync(this.resolve(rel));
      return wasi.ERRNO_SUCCESS;
    } catch (e) {
      return errnoOf(e);
    }
  }

  // path_rename lives on the WASI subclass (NodeWasi below): the base
  // emulates the syscall as unlink+link over in-memory inodes, which a
  // real-disk directory cannot ride.
}

// NodeOpenDir is one open directory: the entry snapshot is read once at
// the open, the cookie walk mirrors the shim's own — 0 is ".", 1 "..",
// then the entries, null past the end. A name's stat is read per step
// and tolerated missing (a vanished entry shows as unknown).
class NodeOpenDir extends NodeDirFd {
  private readonly entries: string[];
  private readonly ino: bigint;

  constructor(root: string) {
    super(root);
    this.entries = readdirSync(root);
    try {
      this.ino = BigInt(statSync(root).ino);
    } catch {
      this.ino = 0n;
    }
  }

  fd_readdir_single(cookie: bigint): { ret: number; dirent: wasi.Dirent | null } {
    if (cookie === 0n) {
      return { ret: wasi.ERRNO_SUCCESS, dirent: new wasi.Dirent(1n, this.ino, ".", wasi.FILETYPE_DIRECTORY) };
    }
    if (cookie === 1n) {
      return { ret: wasi.ERRNO_SUCCESS, dirent: new wasi.Dirent(2n, this.parentIno(), "..", wasi.FILETYPE_DIRECTORY) };
    }
    const i = Number(cookie - 2n);
    if (i >= this.entries.length) {
      return { ret: wasi.ERRNO_SUCCESS, dirent: null };
    }
    const name = this.entries[i];
    let ft = wasi.FILETYPE_UNKNOWN;
    let ino = 0n;
    try {
      const s = statSync(this.resolve(name));
      ft = filetypeOf(s);
      ino = BigInt(s.ino);
    } catch {
      // the entry vanished between the snapshot and the walk
    }
    return { ret: wasi.ERRNO_SUCCESS, dirent: new wasi.Dirent(cookie + 1n, ino, name, ft) };
  }

  private parentIno(): bigint {
    try {
      return BigInt(statSync(path.dirname(this.root)).ino);
    } catch {
      return 0n;
    }
  }
}

// NodeFsPreopen is a mounted directory: the fd_prestat_get that names
// the mount for the guest, over the fs-backed directory fd.
export class NodeFsPreopen extends NodeDirFd {
  constructor(
    readonly prestat_name: string,
    root: string,
  ) {
    super(root);
  }

  fd_prestat_get(): { ret: number; prestat: wasi.Prestat | null } {
    return { ret: wasi.ERRNO_SUCCESS, prestat: wasi.Prestat.dir(this.prestat_name) };
  }
}

// renameAcross is the site swap's move (CLI-4): a real rename on the
// same volume — the atomicity the previous site keeps on a failure.
// A cross-volume move answers XDEV, which Ruby's FileUtils falls back
// to a copy for itself.
function renameAcross(from: NodeDirFd, oldRel: string, to: NodeDirFd, newRel: string): number {
  try {
    renameSync(from.resolve(oldRel), to.resolve(newRel));
    return wasi.ERRNO_SUCCESS;
  } catch (e) {
    return errnoOf(e);
  }
}

// NodeWasi is the shim's WASI with the one syscall a real-disk
// directory cannot ride: the base emulates path_rename as unlink+link
// over in-memory inodes, and the site swap moves directories — the
// override decodes the two paths and answers with a real renameSync,
// the atomic move the swap's semantics need. The inst is set by the
// boot before any driver call reads it; the fds are the table the
// syscalls share.
export class NodeWasi extends WASI {
  path_rename(
    fd: number,
    old_ptr: number,
    old_len: number,
    new_fd: number,
    new_ptr: number,
    new_len: number,
  ): number {
    const src = this.fds[fd];
    const dst = this.fds[new_fd];
    if (!(src instanceof NodeDirFd) || !(dst instanceof NodeDirFd)) {
      return wasi.ERRNO_NOTSUP;
    }
    const mem = new Uint8Array(this.inst.exports.memory.buffer);
    const dec = new TextDecoder();
    const oldRel = dec.decode(mem.subarray(old_ptr, old_ptr + old_len));
    const newRel = dec.decode(mem.subarray(new_ptr, new_ptr + new_len));
    return renameAcross(src, oldRel, dst, newRel);
  }
}
