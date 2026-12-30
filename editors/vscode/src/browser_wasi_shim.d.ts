// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// An ambient declaration for @bjorn3/browser_wasi_shim: the package's
// own typings are ESM-only, which a CommonJS extension-host import
// cannot read (TS1479), and esbuild bundles the real module regardless.
// The surface declared here is what the host and the client engine
// use; it is checked against the packaged 0.4.2.

declare module "@bjorn3/browser_wasi_shim" {
  export class Inode {
    ino: bigint;
  }

  export class File extends Inode {
    data: Uint8Array;
    constructor(
      data: ArrayBuffer | SharedArrayBuffer | Uint8Array | Array<number>,
      options?: Partial<{ readonly: boolean }>,
    );
  }

  export class Directory extends Inode {
    contents: Map<string, Inode>;
    constructor(contents?: Map<string, Inode> | [string, Inode][]);
  }

  // Fd is subclassed by the host's fs-backed fds; the base answers
  // NOTSUP for everything not overridden, as the real one does.
  export class Fd {
    constructor(...args: unknown[]);
  }

  export class OpenFile extends Fd {
    constructor(file: File);
  }

  export class PreopenDirectory {
    prestat_name: string;
    constructor(name: string, contents: Map<string, Inode>);
  }

  export class ConsoleStdout extends Fd {
    constructor(write: (buffer: Uint8Array) => void);
    static lineBuffered(write: (line: string) => void): ConsoleStdout;
  }

  // The WASI instance: wasiImport is the import object @ruby/wasm-wasi
  // binds, initialize the post-instantiation hook, fds the table the
  // syscalls read and inst the instance the pointer-reading syscalls
  // decode through. Subclassed for path_rename (nodeFsWasi.ts): the
  // base emulates the syscall as unlink+link over in-memory inodes,
  // which a real-disk directory cannot ride — the override routes it
  // to fs.renameSync.
  export class WASI {
    wasiImport: WebAssembly.ModuleImports;
    fds: Fd[];
    inst: { exports: { memory: WebAssembly.Memory } };
    constructor(args: string[], env: string[], fds: Fd[]);
    initialize(instance: { exports: { _initialize?(): void } }): void;
    path_rename(
      fd: number,
      old_path_ptr: number,
      old_path_len: number,
      new_fd: number,
      new_path_ptr: number,
      new_path_len: number,
    ): number;
  }

  export class WASIProcExit extends Error {
    code: number;
    constructor(code: number);
  }

  // The wasi_defs namespace: the constants the host's fds read and the
  // structs they build; the structs serialize their own fields.
  export namespace wasi {
    export const ERRNO_SUCCESS: number;
    export const ERRNO_ACCES: number;
    export const ERRNO_BADF: number;
    export const ERRNO_EXIST: number;
    export const ERRNO_IO: number;
    export const ERRNO_ISDIR: number;
    export const ERRNO_NAMETOOLONG: number;
    export const ERRNO_NOTDIR: number;
    export const ERRNO_NOTEMPTY: number;
    export const ERRNO_NOTSUP: number;
    export const ERRNO_NOENT: number;
    export const ERRNO_XDEV: number;
    export const FILETYPE_UNKNOWN: number;
    export const FILETYPE_DIRECTORY: number;
    export const FILETYPE_REGULAR_FILE: number;
    export const OFLAGS_CREAT: number;
    export const OFLAGS_EXCL: number;
    export const OFLAGS_TRUNC: number;
    export const OFLAGS_DIRECTORY: number;
    export const RIGHTS_FD_READ: number;
    export const RIGHTS_FD_WRITE: number;

    export class Filestat {
      dev: bigint;
      nlink: bigint;
      atim: bigint;
      mtim: bigint;
      ctim: bigint;
      ino: bigint;
      filetype: number;
      size: bigint;
      constructor(ino: bigint, filetype: number, size: bigint);
      write_bytes(view: DataView, ptr: number): void;
    }

    export class Fdstat {
      constructor(filetype: number, flags: number);
    }

    export class Dirent {
      constructor(next_cookie: bigint, d_ino: bigint, name: string, filetype: number);
    }

    export class Prestat {
      static dir(name: string): Prestat;
    }
  }
}
