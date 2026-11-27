"""Convert standalone Unity animation data into local desktop pet motion packs."""

import argparse
from array import array
from base64 import b64encode
from collections import defaultdict
import gzip
import json
import math
from pathlib import Path
import re
import struct
import zlib
from zipfile import ZipFile

import numpy as np
from UnityPy.helpers import TypeTreeHelper
from UnityPy.helpers.TypeTreeNode import TypeTreeNode
from UnityPy.streams import EndianBinaryReader


DESKTOP = Path(__file__).resolve().parents[1]
SAMPLE_RATE = 24
LAYER = re.compile(r"_(Upper|Lower|UpCloth|LowCloth)(?=-|$)")
PHASE = re.compile(r"-(start|loop|end)$", re.I)
DORM_REACTION = re.compile(
    r"^(?:bunny_)?(?:idle|walk|run|hi|bye|hello|wave|happy|amazed|scared|surprise|"
    r"angry|sad|shy|talk|secret|doubt|laugh|think|curious|greet|nod|applause)_?\d*(?:_b)?$"
    r"|^(?:ab_|nd_)?shuohua_(?:idle|haixiu|jinzhang|beishang|gaoxing|jingya|shengqi)_?\d+$", re.I
)
# This docked avatar has no scene props or synchronized second participant.
ISLAND_ACTION = re.compile(
    r"_(?:idle|walk|run|hi|bye|talk|happy|curious|doubt|scare|think|lookaround|"
    r"clap|dance|salute|stretch|shy|surprise|wave|nod|jump|laugh)(?:_|$)", re.I
)


def manifest(archive):
    with archive.open("objects.jsonl") as stream:
        return [row for line in stream if (row := json.loads(line))["kind"] == "AnimationClip"]


def read_clip(archive, row, schemas):
    schema_id = row["schema"]
    if schema_id not in schemas:
        schemas[schema_id] = TypeTreeNode.from_list(json.loads(archive.read(schema_id)))
    raw = archive.read(row["file"])
    reader = EndianBinaryReader(bytes(row["alignment"]) + raw, endian=row["endian"])
    reader.Position = row["alignment"]
    clip = TypeTreeHelper.read_typetree(schemas[schema_id], reader, byte_size=len(raw), check_read=True)
    if clip["m_Name"] != row["name"]:
        raise ValueError(f"Clip name differs from index: {row['name']}")
    return clip


def model_paths(filename):
    with filename.open("rb") as model:
        magic, version, _, size, kind = struct.unpack("<4sIII4s", model.read(20))
        if (magic, version, kind) != (b"glTF", 2, b"JSON"):
            raise ValueError(f"Invalid model: {filename}")
        doc = json.loads(model.read(size))
    nodes = doc["nodes"]
    parents = {child: i for i, node in enumerate(nodes) for child in node.get("children", [])}
    candidates = defaultdict(set)
    joints = {index for skin in doc.get("skins", []) for index in skin["joints"]}
    for index in joints:
        cursor, names = index, []
        while cursor is not None:
            names.insert(0, nodes[cursor].get("name", ""))
            if all(names):
                candidates[zlib.crc32("/".join(names).encode())].add(index)
            cursor = parents.get(cursor)
    return {path for path, matches in candidates.items() if path and len(matches) == 1}


def streamed_curves(words, wanted):
    raw = array("I", words)
    if raw.itemsize != 4:
        raise ValueError("Unity curve storage requires 32-bit integers")
    if struct.pack("=I", 1) != struct.pack("<I", 1):
        raw.byteswap()
    data = memoryview(raw).cast("B")
    offset = 0
    result = defaultdict(list)
    while offset < len(data):
        time, count = struct.unpack_from("<fI", data, offset)
        offset += 8
        if offset + count * 20 > len(data):
            raise ValueError("Truncated Unity streamed frame")
        for key in range(count):
            position = offset + key * 20
            index = struct.unpack_from("<I", data, position)[0]
            if index in wanted and math.isfinite(time):
                result[index].append((time, *struct.unpack_from("<4f", data, position + 4)))
        offset += count * 20
    return result


def sample_clip(clip, times, paths):
    sections = clip["m_MuscleClip"]["m_Clip"]["data"]
    streamed, dense, constants = (sections[key] for key in (
        "m_StreamedClip", "m_DenseClip", "m_ConstantClip"
    ))
    bindings = clip["m_ClipBindingConstant"]["genericBindings"]
    selected = {}
    index = 0
    for binding in bindings:
        transform = binding["typeID"] == 4
        attribute = binding["attribute"]
        size = {1: 3, 2: 4, 3: 3, 4: 3}.get(attribute, 1) if transform else 1
        if transform and attribute == 2 and binding["path"] in paths:
            selected[binding["path"]] = tuple(range(index, index + size))
        index += size
    # Fewer than four joint rotations is generally a face-only or props clip.
    if len(selected) < 4:
        return {}
    stream_count, dense_count = streamed["curveCount"], dense["m_CurveCount"]
    wanted = {i for components in selected.values() for i in components if i < stream_count}
    keys = streamed_curves(streamed["data"], wanted)
    matrix = np.asarray(dense["m_SampleArray"], dtype=np.float32).reshape(dense["m_FrameCount"], dense_count)
    dense_time = (np.arange(len(matrix)) / dense["m_SampleRate"] + dense["m_BeginTime"]
                  if len(matrix) else np.empty(0))

    def component(i):
        if i < stream_count:
            values = np.asarray(keys.get(i, []), dtype=np.float64)
            if not len(values):
                raise ValueError("Streamed binding has no keys")
            # Each Unity key stores the cubic for the segment after it. Sentinel
            # frames are excluded; sample before the first real key at that key.
            segment = np.maximum(0, np.searchsorted(values[:, 0], times, side="right") - 1)
            t = np.maximum(0, times - values[segment, 0])
            a, b, c, value = values[segment, 1:].T
            t = np.where(segment == len(values) - 1, 0, t)
            return ((a * t + b) * t + c) * t + value
        if i < stream_count + dense_count:
            return np.interp(times, dense_time, matrix[:, i - stream_count])
        return np.full(len(times), constants["data"][i - stream_count - dense_count])

    result = {}
    for path, components in selected.items():
        rotation = np.column_stack([component(i) for i in components])
        # GLB exporter mirrors Unity X, so Y and Z quaternion terms flip.
        rotation[:, 1:3] *= -1
        norm = np.linalg.norm(rotation, axis=1)
        if not np.all(np.isfinite(rotation)) or np.any(norm < 1e-5):
            continue
        rotation /= norm[:, None]
        # Keep consecutive samples in the same quaternion hemisphere.
        signs = np.where(np.sum(rotation[:-1] * rotation[1:], axis=1) < 0, -1, 1)
        rotation[1:] *= np.cumprod(signs)[:, None]
        result[path] = rotation
    return result


def island_groups(rows):
    groups = defaultdict(dict)
    for row in rows:
        name = LAYER.sub("", row["name"])
        layer = LAYER.search(row["name"])
        npc = re.match(r"^island/ani/03/01/(30\d\d)@", row["bundle"])
        if npc and re.fullmatch(r"03_01_(?:idle|idel|walk)_01", name):
            groups[name.replace("_idel_", "_idle_") + "." + npc[1]]["single"] = [row]
        elif (not re.match(r"^island/ani/\d+/\d+/[^/]+/all@", row["bundle"])
              or not layer or not ISLAND_ACTION.search(name)):
            continue
        else:
            phase = PHASE.search(name)
            groups[PHASE.sub("", name)].setdefault(phase[1] if phase else "single", []).append(row)
    return groups


def dorm_groups(rows, folder, bunny):
    groups = defaultdict(dict)
    for row in rows:
        if not row["bundle"].startswith(f"dorm3d/character/{folder}/res/"):
            continue
        name = PHASE.sub("", row["name"])
        if not DORM_REACTION.fullmatch(name) or (name.startswith("bunny_") and not bunny):
            continue
        phase = PHASE.search(row["name"])
        target = groups[name].setdefault(phase[1].lower() if phase else "single", [])
        if not target or (row["bundle"], row["id"]) < (target[0]["bundle"], target[0]["id"]):
            target[:] = [row]
    return groups


def bake_group(archive, phases, paths, schemas):
    parts = []
    for phase in ("single", "start", "loop", "end"):
        rows = phases.get(phase, [])
        if not rows or ("single" in phases and phase != "single"):
            continue
        clips = [read_clip(archive, row, schemas) for row in rows]
        seconds = max(clip["m_MuscleClip"]["m_StopTime"] for clip in clips)
        if not math.isfinite(seconds) or not 0.12 <= seconds <= 30:
            return None
        frames = math.ceil(seconds * SAMPLE_RATE) + 1
        times = np.linspace(0, seconds, frames)
        tracks = {}
        for clip in clips:
            tracks.update(sample_clip(clip, np.minimum(times, clip["m_MuscleClip"]["m_StopTime"]), paths))
        if len(tracks) >= 4:
            parts.append({
                "duration": round(seconds, 5), "frames": frames, "paths": list(tracks),
                "samples": b64encode(np.rint(np.stack(list(tracks.values())) * 32767).astype("<i2").tobytes()).decode(),
                "clips": [row["name"] for row in rows],
            })
    return parts or None


def export_pack(archive, groups, paths, target):
    schemas = {}
    motions = {}
    for name, phases in sorted(groups.items()):
        try:
            parts = bake_group(archive, phases, paths, schemas)
        except (IndexError, KeyError, ValueError, ZeroDivisionError, struct.error) as error:
            print(f"Skip {target.stem}/{name}: {error}")
            continue
        if parts:
            motions[name.casefold()] = parts
    raw = json.dumps(motions, ensure_ascii=True, separators=(",", ":"), allow_nan=False).encode()
    target.write_bytes(gzip.compress(raw, compresslevel=6, mtime=0))
    print(f"{target.name}: {len(motions)} motions, {target.stat().st_size:,} bytes", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="AzurLane-3D-Actions directory")
    args = parser.parse_args()
    identities = json.loads((DESKTOP / "scripts/model-library-identities.json").read_text(encoding="utf-8"))
    library = DESKTOP / "model-library"
    target = DESKTOP / "src/renderer/asset-packs/model-motions"
    target.mkdir(exist_ok=True)
    for namespace, archive_file in (("island", "岛屿动作数据.zip"), ("dorm", "宿舍动作数据.zip")):
        with ZipFile(args.source / archive_file) as archive:
            rows = manifest(archive)
            if namespace == "island":
                files = sorted(library.glob("*/island-*/model.glb"))
                if not files:
                    raise ValueError("Import the model library before importing actions")
                paths = set.union(*(model_paths(file) for file in files))
                export_pack(archive, island_groups(rows), paths, target / "island.motion")
            else:
                for folder, character in identities["dorm"].items():
                    for bunny in (False, True):
                        files = [
                            library / character["characterId"] / f"dorm-{key}" / "model.glb"
                            for key, _, _ in character["outfits"] if ("bunny" in key) == bunny
                        ]
                        if not files:
                            continue
                        paths = set.union(*(model_paths(file) for file in files))
                        suffix = "-bunny" if bunny else ""
                        export_pack(archive, dorm_groups(rows, folder, bunny), paths,
                                    target / f"{character['characterId']}-dorm{suffix}.motion")


if __name__ == "__main__":
    main()
