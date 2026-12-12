#!/usr/bin/env python3
"""Extract an Akeeba Backup JPA archive (single or split: .j01, .j02, ... .jpa).

Usage: unjpa.py ARCHIVE.jpa DEST_DIR

Standard library only. Refuses absolute paths and '..' components, and symlinks
that would point outside DEST_DIR. Encrypted JPS archives are not supported.

JPA layout (little endian):
  archive header: "JPA" | u16 header_len | u8 major | u8 minor | u32 file_count
                  | u32 uncompressed_total | u32 compressed_total | [extra fields]
  entity header:  "JPF" | u16 block_len | u16 path_len | path | u8 type (0 dir, 1 file, 2 link)
                  | u8 compression (0 none, 1 deflate, 2 bzip2) | u32 compressed | u32 uncompressed
                  | u32 perms | [extra fields up to block_len]
                  followed by `compressed` bytes of data.
"""

import bz2
import glob
import os
import re
import struct
import sys
import zlib


class Chain:
    """Read several files as one stream (split archives are plain continuations)."""

    def __init__(self, paths):
        self.paths = paths
        self.i = 0
        self.f = open(paths[0], "rb")

    def read(self, n):
        out = bytearray()
        while n > 0:
            chunk = self.f.read(n)
            if chunk:
                out += chunk
                n -= len(chunk)
                continue
            if self.i + 1 >= len(self.paths):
                break
            self.f.close()
            self.i += 1
            self.f = open(self.paths[self.i], "rb")
        return bytes(out)

    def exact(self, n):
        b = self.read(n)
        if len(b) != n:
            raise ValueError(f"unexpected end of archive (wanted {n} bytes, got {len(b)})")
        return b

    def close(self):
        self.f.close()


def parts_for(archive):
    """Return [.j01, .j02, ..., .jpa] for a split archive, or [archive]."""
    base = archive[: -len(".jpa")]
    split = sorted(
        (p for p in glob.glob(glob.escape(base) + ".j[0-9][0-9]*") if re.search(r"\.j\d{2,}$", p)),
        key=lambda p: int(re.search(r"\.j(\d+)$", p).group(1)),
    )
    return split + [archive]


def safe_target(dest, name):
    name = name.replace("\\", "/")
    if name.startswith("/") or re.match(r"^[A-Za-z]:", name):
        raise ValueError(f"absolute path in archive: {name!r}")
    parts = [p for p in name.split("/") if p not in ("", ".")]
    if any(p == ".." for p in parts):
        raise ValueError(f"path traversal in archive: {name!r}")
    if not parts:
        return None
    target = os.path.join(dest, *parts)
    real_dest = os.path.realpath(dest)
    if os.path.commonpath([real_dest, os.path.realpath(os.path.dirname(target))]) != real_dest:
        raise ValueError(f"path escapes destination: {name!r}")
    return target


def copy_data(src, out, size, compression):
    if compression == 0:
        left = size
        while left:
            chunk = src.exact(min(left, 1 << 20))
            out.write(chunk)
            left -= len(chunk)
        return
    data = src.exact(size)
    if compression == 1:
        out.write(zlib.decompress(data, -15))
    elif compression == 2:
        out.write(bz2.decompress(data))
    else:
        raise ValueError(f"unknown compression type {compression}")


def extract(archive, dest):
    if not archive.lower().endswith(".jpa"):
        raise ValueError("not a .jpa archive")
    os.makedirs(dest, exist_ok=True)
    src = Chain(parts_for(archive))
    try:
        sig = src.exact(3)
        if sig != b"JPA":
            raise ValueError("missing JPA signature (encrypted .jps or corrupt file?)")
        header_len = struct.unpack("<H", src.exact(2))[0]
        major, minor = src.exact(1)[0], src.exact(1)[0]
        file_count = struct.unpack("<I", src.exact(4))[0]
        src.exact(8)  # uncompressed and compressed totals
        if header_len > 19:
            src.exact(header_len - 19)  # extra header fields (e.g. split-archive info)
        print(f"JPA v{major}.{minor}, {file_count} entities", file=sys.stderr)

        count = skipped_links = 0
        while True:
            sig = src.read(3)
            if len(sig) < 3:
                break
            if sig != b"JPF":
                raise ValueError(f"bad entity signature {sig!r} after {count} entities")
            block_len, path_len = struct.unpack("<HH", src.exact(4))
            name = src.exact(path_len).decode("utf-8", "replace")
            etype, comp = src.exact(1)[0], src.exact(1)[0]
            csize, _usize, perms = struct.unpack("<III", src.exact(12))
            fixed = 3 + 2 + 2 + path_len + 1 + 1 + 4 + 4 + 4
            if block_len > fixed:
                src.exact(block_len - fixed)  # extra fields (timestamp)

            target = safe_target(dest, name)
            if etype == 0:
                if target:
                    os.makedirs(target, exist_ok=True)
                src.exact(csize) if csize else None
            elif etype == 1:
                if target is None:
                    raise ValueError("file entity with empty path")
                os.makedirs(os.path.dirname(target), exist_ok=True)
                with open(target, "wb") as out:
                    copy_data(src, out, csize, comp)
                mode = perms & 0o777
                if mode:
                    os.chmod(target, mode | 0o600)
            elif etype == 2:
                link = src.exact(csize).decode("utf-8", "replace")
                ok = (
                    target is not None
                    and not link.startswith("/")
                    and os.path.commonpath(
                        [os.path.realpath(dest), os.path.realpath(os.path.join(os.path.dirname(target), link))]
                    )
                    == os.path.realpath(dest)
                )
                if ok:
                    os.makedirs(os.path.dirname(target), exist_ok=True)
                    if os.path.lexists(target):
                        os.remove(target)
                    os.symlink(link, target)
                else:
                    skipped_links += 1
                    print(f"skipped symlink {name} -> {link}", file=sys.stderr)
            else:
                raise ValueError(f"unknown entity type {etype} for {name!r}")
            count += 1
        print(f"extracted {count} entities" + (f", skipped {skipped_links} symlinks" if skipped_links else ""), file=sys.stderr)
    finally:
        src.close()


def main():
    if len(sys.argv) != 3:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    try:
        extract(sys.argv[1], sys.argv[2])
    except (ValueError, OSError, zlib.error) as e:
        print(f"unjpa: {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
