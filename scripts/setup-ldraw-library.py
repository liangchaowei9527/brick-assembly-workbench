"""Prepare the official LDraw ZIP for same-origin, on-demand reads in the workbench."""

import argparse
import json
import shutil
import struct
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile


URL = "https://library.ldraw.org/library/updates/complete.zip"
ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, nargs="?", help="Existing official complete.zip")
    args = parser.parse_args()
    output = ROOT / "public" / "ldraw-library"
    output.mkdir(exist_ok=True)
    staging = output / "parts.zip.download"
    if args.archive:
        shutil.copyfile(args.archive, staging)
    else:
        with urlopen(URL, timeout=60) as response, staging.open("wb") as file:
            shutil.copyfileobj(response, file)
    with ZipFile(staging) as archive, staging.open("rb") as data:
        entries = {}
        for item in sorted(archive.infolist(), key=lambda item: item.filename):
            path = item.filename.lower().removeprefix("ldraw/")
            folder, _, name = path.partition("/")
            if folder not in {"parts", "p"} or not name.endswith(".dat"):
                continue
            if item.compress_type not in {ZIP_STORED, ZIP_DEFLATED} or not 0 < item.file_size <= 3 * 1024**2:
                continue
            data.seek(item.header_offset)
            header = data.read(30)
            if not header.startswith(b"PK\x03\x04"):
                raise ValueError(f"Invalid ZIP member: {item.filename}")
            name_size, extra_size = struct.unpack_from("<HH", header, 26)
            offset = item.header_offset + 30 + name_size + extra_size
            entries[name] = [offset, item.compress_size, int(item.compress_type == ZIP_DEFLATED)]
    if "3001.dat" not in entries or "stud.dat" not in entries:
        raise ValueError("Expected an official LDraw archive with parts and primitives")
    manifest = output / "index.json.download"
    manifest.write_text(json.dumps(entries, separators=(",", ":")), encoding="utf-8")
    staging.replace(output / "parts.zip")
    manifest.replace(output / "index.json")
    print(f"LDraw: {len(entries):,} parts, subparts and primitives indexed")


if __name__ == "__main__":
    main()
