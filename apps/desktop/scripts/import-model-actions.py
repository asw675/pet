"""Convert standalone Unity animation data into local desktop pet motion packs."""

import argparse
from array import array
from base64 import b64encode
from collections import defaultdict
from functools import partial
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
DORM_REACTION = re.compile(
    r"^(?:bunny_)?(?:idle|walk|run|hi|bye|hello|wave|happy|amazed|scared|surprise|"
    r"angry|anger|sad|shy|talk|secret|doubt|laugh|think|curious|greet|nod|applause|stare|"
    r"satisfied|excited|shake)_?\d*(?:_b)?$"
    r"|^(?:ab_|nd_)?shuohua_(?:idle|haixiu|jinzhang|beishang|gaoxing|jingya|shengqi)_?\d+$"
    r"|^(?:ggx|xc)_(?:idle|enjoy|hello|invite|satisfied|shy|entice|expect|heart|hug|pray)_\d+$", re.I
)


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


def model_bindings(filename):
    with filename.open("rb") as model:
        magic, version, _, size, kind = struct.unpack("<4sIII4s", model.read(20))
        if (magic, version, kind) != (b"glTF", 2, b"JSON"):
            raise ValueError(f"Invalid model: {filename}")
        doc = json.loads(model.read(size))
    nodes = doc["nodes"]
    parents = {child: i for i, node in enumerate(nodes) for child in node.get("children", [])}
    candidates = defaultdict(set)
    # A transform can drive an entire limb even when no vertex is weighted
    # directly to it. The GLB exporter then leaves it outside skin.joints.
    weighted = {index for skin in doc.get("skins", []) for index in skin["joints"]}
    joints = set()
    for index in weighted:
        while index is not None and index not in joints:
            joints.add(index)
            index = parents.get(index)
    for index in joints:
        cursor, names = index, []
        while cursor is not None:
            names.insert(0, nodes[cursor].get("name", ""))
            if all(names):
                candidates[zlib.crc32("/".join(names).encode())].add(index)
            cursor = parents.get(cursor)
    unique = {path: next(iter(matches)) for path, matches in candidates.items() if path and len(matches) == 1}
    root_names = {"bip001", "bip01", "midpelvisa01", "midgeneralpelvisa01"}
    root_paths = {path for path, index in unique.items() if nodes[index]["name"].casefold() in root_names}
    face = {zlib.crc32(name.encode()) for node in nodes
            if node.get("name", "").casefold() == "face" and "mesh" in node
            for name in doc["meshes"][node["mesh"]].get("extras", {}).get("targetNames", [])}
    return set(unique), root_paths, face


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


def binding_components(clip):
    index = 0
    for binding in clip["m_ClipBindingConstant"]["genericBindings"]:
        attribute = binding["attribute"]
        size = {1: 3, 2: 4, 3: 3, 4: 3}.get(attribute, 1) if binding["typeID"] == 4 else 1
        yield binding, range(index, index + size)
        index += size


def component_sampler(clip, times, wanted):
    sections = clip["m_MuscleClip"]["m_Clip"]["data"]
    streamed, dense, constants = (sections[key] for key in (
        "m_StreamedClip", "m_DenseClip", "m_ConstantClip"
    ))
    stream_count, dense_count = streamed["curveCount"], dense["m_CurveCount"]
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

    return component


def sample_clip(clip, times, paths, root_paths):
    selected, positions = {}, {}
    for binding, components in binding_components(clip):
        if binding["typeID"] != 4:
            continue
        if binding["attribute"] == 2 and binding["path"] in paths:
            selected[binding["path"]] = components
        if binding["attribute"] == 1 and binding["path"] in root_paths:
            positions[binding["path"]] = components
    # Keep small upper/lower/cloth layers. Eligibility is checked after the
    # independent layers have been combined into a complete pose.
    if not selected and not positions:
        return {}, {}
    component = component_sampler(clip, times, {i for tracks in (selected, positions)
                                                for components in tracks.values() for i in components})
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
    translations = {}
    for path, components in positions.items():
        position = np.column_stack([component(i) for i in components])
        if np.all(np.isfinite(position)):
            position[:, 0] *= -1  # Same mirror transform as the GLB exporter.
            translations[path] = position
    return result, translations


def face_part(clip, times, targets):
    face_path = zlib.crc32(b"all/face")
    indices = {b["attribute"]: components.start for b, components in binding_components(clip)
               if b["typeID"] == 137 and b["path"] == face_path and b["attribute"] in targets}
    if not indices:
        return None
    component = component_sampler(clip, times, set(indices.values()))
    weights = np.stack([component(i) for i in indices.values()]) / 100
    if not np.all(np.isfinite(weights)):
        raise ValueError("Non-finite facial weights")
    low, high = min(0.0, float(weights.min())), max(1.0, float(weights.max()))
    data = np.rint((weights - low) * (255 / (high - low))).astype("u1")
    duration = round(clip["m_MuscleClip"]["m_StopTime"], 5)
    result = {"frames": len(times), "duration": duration, "targets": list(indices),
              "samples": b64encode(data.tobytes()).decode()}
    if low != 0 or high != 1:
        result.update(min=low, max=high)
    return result


def bake_group(archive, phases, paths, schemas, root_paths, face_targets=None):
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
        if face_targets is not None:
            face = face_part(clips[0], times, face_targets)
            if not face:
                return None
            parts.append({"duration": face["duration"], "frames": frames, "paths": [], "samples": "",
                          "clips": [rows[0]["name"]], "face": face})
            continue
        tracks = {}
        translations = {}
        for clip in clips:
            sample_times = np.minimum(times, clip["m_MuscleClip"]["m_StopTime"])
            rotations, positions = sample_clip(clip, sample_times, paths, root_paths)
            tracks.update(rotations)
            translations.update(positions)
        if len(tracks) >= 4:
            part = {
                "duration": round(seconds, 5), "frames": frames, "paths": list(tracks),
                "samples": b64encode(np.rint(np.stack(list(tracks.values())) * 32767).astype("<i2").tobytes()).decode(),
                "clips": [row["name"] for row in rows],
            }
            if translations:
                packed = np.stack(list(translations.values())).astype("<f4").tobytes()
                part["translations"] = {"paths": list(translations), "samples": b64encode(packed).decode()}
            parts.append(part)
        else:
            return None
    return parts or None


def export_pack(archive, groups, paths, target, root_paths, face_targets=None):
    schemas = {}
    motions = {}
    roots = paths & root_paths
    for name, phases in sorted(groups.items()):
        try:
            targets = face_targets if name.startswith("face_") else None
            parts = bake_group(archive, phases, paths, schemas, roots, targets)
        except (IndexError, KeyError, ValueError, ZeroDivisionError, struct.error) as error:
            print(f"Skip {target.stem}/{name}: {error}")
            continue
        if parts:
            motions[name.casefold()] = parts
    raw = json.dumps(motions, ensure_ascii=True, separators=(",", ":"), allow_nan=False).encode()
    target.write_bytes(gzip.compress(raw, compresslevel=6, mtime=0))
    print(f"{target.name}: {len(motions)} motions, {target.stat().st_size:,} bytes", flush=True)


def main():
    from dorm_motion_controllers import export_dorm_controllers
    from island_motion_controllers import export_island_controllers

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="AzurLane-3D-Actions directory")
    args = parser.parse_args()
    identities = json.loads((DESKTOP / "scripts/model-library-identities.json").read_text(encoding="utf-8"))
    library = DESKTOP / "model-library"
    target = DESKTOP / "src/renderer/asset-packs/model-motions"
    target.mkdir(exist_ok=True)
    bindings = {file: model_bindings(file) for file in library.glob("*/*/model.glb")}
    roots = set().union(*(root_paths for _, root_paths, _ in bindings.values()))
    write_pack = partial(export_pack, root_paths=roots)
    for namespace, archive_file in (("island", "岛屿动作数据.zip"), ("dorm", "宿舍动作数据.zip")):
        with ZipFile(args.source / archive_file) as archive:
            if namespace == "island":
                export_island_controllers(archive, args.source, identities, library, target,
                                          lambda file: bindings[file][0], write_pack)
            else:
                export_dorm_controllers(archive, identities, library, target, bindings, DORM_REACTION, write_pack)


if __name__ == "__main__":
    main()
