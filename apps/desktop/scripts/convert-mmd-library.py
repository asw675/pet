"""Stage local MMD models as self-contained desktop pet GLBs."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import struct
import unicodedata

import numpy as np
from PIL import Image, ImageDraw

from pmx_model import read_pmx


class Glb:
    def __init__(self):
        self.bin = bytearray()
        self.data = {"asset": {"version": "2.0"}, "buffers": [], "bufferViews": [], "accessors": [],
                     "materials": [], "images": [], "textures": [], "scene": 0}

    def view(self, data):
        offset = len(self.bin)
        self.bin.extend(data)
        self.bin.extend(bytes(-len(self.bin) % 4))
        self.data["bufferViews"].append({"buffer": 0, "byteOffset": offset, "byteLength": len(data)})
        return len(self.data["bufferViews"]) - 1

    def accessor(self, array, component, layout, bounds=False, normalized=False, view=None, offset=0):
        if view is None:
            view = self.view(array.tobytes())
        accessor = {"bufferView": view, "byteOffset": offset, "count": len(array),
                    "type": layout, "componentType": component}
        if bounds:
            accessor.update(min=array.min(axis=0).tolist(), max=array.max(axis=0).tolist())
        if normalized:
            accessor["normalized"] = True
        self.data["accessors"].append(accessor)
        return len(self.data["accessors"]) - 1

    def image(self, image):
        data = BytesIO()
        image.save(data, "PNG", compress_level=6)
        self.data["images"].append({"bufferView": self.view(data.getvalue()), "mimeType": "image/png"})
        self.data["textures"].append({"source": len(self.data["images"]) - 1})
        return len(self.data["textures"]) - 1

    def encode(self):
        self.data["buffers"] = [{"byteLength": len(self.bin)}]
        document = json.dumps(self.data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
        document += b" " * (-len(document) % 4)
        return (struct.pack("<4sII", b"glTF", 2, len(document) + len(self.bin) + 28)
                + struct.pack("<I4s", len(document), b"JSON") + document
                + struct.pack("<I4s", len(self.bin), b"BIN\0") + self.bin)


def contained(root, path):
    resolved = path.resolve(strict=True)
    if not resolved.is_relative_to(root):
        raise ValueError(f"Resource escapes its source folder: {path}")
    return resolved


def joint_names(bones):
    aliases = {"頭": "Head", "头": "Head", "首": "Neck", "上半身2": "Spine1", "上半身２": "Spine1",
               "上半身": "Spine", "下半身": "Pelvis"}
    for japanese, side in [("左", "L"), ("右", "R")]:
        for part, translation in {"腕": "UpperArm", "ひじ": "Forearm", "肘": "Forearm", "手首": "Hand",
                                  "足": "Thigh", "ひざ": "Calf", "膝": "Calf", "足首": "Foot",
                                  "つま先": "Toe0", "足先EX": "Toe0"}.items():
            aliases[japanese + part] = f"{side} {translation}"
    names = set()
    for index, bone in enumerate(bones):
        name = aliases.get(bone.name)
        if not name or name in names:
            yield f"mmd_{index}_{bone.name}"
        else:
            names.add(name)
            yield name


def normalize_weights(weights, joints, bone_count):
    weights = np.where((joints >= 0) & (joints < bone_count), weights, 0).clip(0, 1)
    joints = np.where(weights > 0, joints, 0)
    totals = weights.sum(axis=1)
    weights[totals == 0, 0] = 1
    scaled = weights * (255 / weights.sum(axis=1, keepdims=True))
    quantized = np.rint(scaled).astype("i2")
    quantized[np.arange(len(weights)), weights.argmax(axis=1)] += 255 - quantized.sum(axis=1)
    return joints.astype("<u2"), quantized.astype("u1")


def add_skin(glb, bones, mesh_nodes):
    points = np.array([bone.point for bone in bones], dtype="<f4") * (.08, .08, -.08)
    nodes, roots = glb.data["nodes"], glb.data["scenes"][0]["nodes"]
    for index, (name, bone) in enumerate(zip(joint_names(bones), bones)):
        point = points[index] - points[bone.parent] if bone.parent >= 0 else points[index]
        nodes.append({"name": name, "translation": point.tolist(), "children": []})
    for index, bone in enumerate(bones):
        (roots if bone.parent < 0 else nodes[bone.parent]["children"]).append(index)
    for node in nodes:
        if not node["children"]:
            del node["children"]
    inverse = np.broadcast_to(np.eye(4, dtype="<f4"), (len(bones), 4, 4)).copy()
    inverse[:, 3, :3] = -points
    glb.data["skins"] = [{"joints": list(range(len(bones))), "inverseBindMatrices": glb.accessor(inverse, 5126, "MAT4")}]
    for mesh in range(mesh_nodes):
        roots.append(len(nodes))
        nodes.append({"mesh": mesh, "skin": 0})


def facial_morphs(morphs, vertex_count):
    """Resolve named facial poses, including PMX groups made of vertex morphs."""
    aliases = {
        "eye_blink": ("まばたき", "blink", "眨眼", "闭眼", "閉じ"),
        "mouth_smile": ("口角上げ", "smile", "微笑", "笑顔", "にっこり", "mouthsmile"),
        "mouth_a": ("あ", "a", "moutha", "mouthopen", "张嘴"),
        "eye_wink": ("ウィンク", "ウインク", "wink", "winkleft", "左ウィンク"),
        "face_surprise": ("びっくり", "surprise", "惊讶", "驚き", "惊讶眼"),
    }

    def normalize(name):
        return re.sub(r"[\s_.-]+", "", unicodedata.normalize("NFKC", name).casefold())

    def gather(index, multiplier, output, parents):
        if index in parents or not 0 <= index < len(morphs) or len(parents) > 16:
            return
        _, _, kind, offsets = morphs[index]
        if kind == 1:
            vertices, deltas = offsets["vertex"], offsets["delta"]
            valid = vertices < vertex_count
            np.add.at(output, vertices[valid], deltas[valid] * multiplier)
        elif kind == 0:
            for target, weight in offsets:
                gather(target, weight * multiplier, output, parents | {index})

    names = {}
    for index, (local, universal, kind, _) in enumerate(morphs):
        if kind in (0, 1):
            for name in (local, universal):
                names.setdefault(normalize(name), index)
    result = {}
    for target, candidates in aliases.items():
        for alias in candidates:
            if alias not in names:
                continue
            delta = np.zeros((vertex_count, 3), dtype="<f4")
            gather(names[alias], 1, delta, set())
            if np.isfinite(delta).all() and np.any(delta):
                delta *= (.08, .08, -.08)
                result[target] = delta
                break
    return result


def add_geometry(glb, source, joints, weights, face_morphs):
    position, normal, uv = source[:, :3], source[:, 3:6], source[:, 6:8]
    view = glb.view(source.tobytes())
    glb.data["bufferViews"][view].update(byteStride=32, target=34962)
    attributes = {"POSITION": glb.accessor(position, 5126, "VEC3", bounds=True, view=view),
                  "NORMAL": glb.accessor(normal, 5126, "VEC3", view=view, offset=12),
                  "TEXCOORD_0": glb.accessor(uv, 5126, "VEC2", view=view, offset=24),
                  "JOINTS_0": glb.accessor(joints, 5123, "VEC4"),
                  "WEIGHTS_0": glb.accessor(weights, 5121, "VEC4", normalized=True)}
    targets = []
    for delta in face_morphs:
        changed = np.flatnonzero(np.any(delta != 0, axis=1))
        accessor = {"count": len(source), "componentType": 5126, "type": "VEC3"}
        if len(changed):
            values = delta[changed]
            view_indices = glb.view(changed.astype("<u4").tobytes())
            view_values = glb.view(values.tobytes())
            accessor.update(sparse={"count": len(changed), "indices": {"bufferView": view_indices, "componentType": 5125},
                                    "values": {"bufferView": view_values}},
                            min=np.minimum(0, values.min(axis=0)).tolist(), max=np.maximum(0, values.max(axis=0)).tolist())
        glb.data["accessors"].append(accessor)
        targets.append({"POSITION": len(glb.data["accessors"]) - 1})
    return attributes, targets


def convert_pmx(root, path):
    _, _, vertices, indices, textures, materials, bones, joints, weights, morphs = read_pmx(path)
    glb = Glb()
    textures_used = {}
    face = facial_morphs(morphs, len(vertices))
    changed = np.any(np.stack([np.any(delta != 0, axis=1) for delta in face.values()]), axis=0) if face else None
    spans, offset = [], 0
    for material in materials:
        end = offset + material.indices
        if material.indices and material.diffuse[3] > 0.001:
            span = indices[offset:end]
            animated = changed is not None and bool(changed[span].any())
            spans.append((material, span, animated))
        offset = end
    vertices[:, :3] *= (.08, .08, -.08)
    vertices[:, 5] *= -1
    geometry = {}
    for animated in (False, True):
        selected = [indices for _, indices, has_morphs in spans if has_morphs == animated]
        if not selected:
            continue
        active = np.unique(np.concatenate(selected))
        remap = np.zeros(len(vertices), dtype="<u4")
        remap[active] = np.arange(len(active), dtype="<u4")
        skin_indices, skin_weights = normalize_weights(weights[active], joints[active], len(bones))
        local_morphs = [delta[active] for delta in face.values()] if animated else []
        attributes, targets = add_geometry(glb, vertices[active], skin_indices, skin_weights, local_morphs)
        geometry[animated] = (remap, len(active), attributes, targets)
    primitives = {False: [], True: []}
    edge = 512 if len(vertices) > 420_000 else 1024
    for material, source_indices, animated in spans:
        remap, active_count, attributes, targets = geometry[animated]
        pbr = {"baseColorFactor": np.clip(material.diffuse, 0, 1).tolist(), "metallicFactor": 0, "roughnessFactor": .9}
        alpha_mode = "BLEND" if material.diffuse[3] < .999 else "OPAQUE"
        if material.texture >= 0:
            if material.texture not in textures_used:
                tex_path = contained(root, path.parent / textures[material.texture].replace("\\", "/"))
                with Image.open(tex_path) as source:
                    image = source.convert("RGBA")
                image.thumbnail((edge, edge), Image.Resampling.LANCZOS)
                alpha = image.getchannel("A")
                transparent = alpha.getextrema()[0] < 248
                textures_used[material.texture] = (glb.image(image if transparent else image.convert("RGB")), transparent)
            texture, transparent = textures_used[material.texture]
            pbr["baseColorTexture"] = {"index": texture}
            if transparent and alpha_mode == "OPAQUE":
                alpha_mode = "MASK"
        mapped_face = material.texture >= 0 and bool(re.search(
            r"顔|脸|臉|眼[白睛球]|瞳|眉|口腔|牙齿|舌头|(?:^|[_ .-])(?:face|eyes?|eyebrows?|teeth|mouth|lashes|iris)(?:$|[\d_ .-])",
            material.name, re.I))
        glb.data["materials"].append({"name": material.name, "pbrMetallicRoughness": pbr,
                                      "doubleSided": bool(material.flags & 1), "alphaMode": alpha_mode,
                                      **({"extras": {"mmdFace": True}} if mapped_face else {}),
                                      **({"alphaCutoff": .38} if alpha_mode == "MASK" else {})})
        material_id = len(glb.data["materials"]) - 1
        index = remap[source_indices].reshape(-1, 3)[:, [0, 2, 1]].reshape(-1)
        index_type = 5123 if active_count <= 65_536 else 5125
        dtype = "<u2" if index_type == 5123 else "<u4"
        for start in range(0, len(index), 999_999):
            triangles = glb.accessor(index[start:start + 999_999].astype(dtype), index_type, "SCALAR")
            primitive = {"attributes": attributes, "indices": triangles, "material": material_id}
            if targets:
                primitive["targets"] = targets
            primitives[animated].append(primitive)
    meshes = []
    for animated, group in primitives.items():
        for index in range(0, len(group), 32):
            mesh = {"primitives": group[index:index + 32]}
            if animated:
                mesh.update(weights=[0] * len(face), extras={"targetNames": list(face)})
            meshes.append(mesh)
    glb.data.update(nodes=[], scenes=[{"nodes": []}], meshes=meshes)
    add_skin(glb, bones, len(glb.data["meshes"]))
    return glb.encode()


def convert_spine_preview(path, portrait):
    with Image.open(path) as source:
        image = source.convert("RGBA")
        if source.mode == "RGB":
            # Some PSD composites have a white canvas. Remove the connected
            # border only, preserving isolated white regions of the artwork.
            ImageDraw.floodfill(image, (0, 0), (255, 255, 255, 0), thresh=9)
    image = image.crop(image.getbbox())
    image.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
    glb = Glb()
    texture = glb.image(image)
    width = image.width / image.height * 1.5
    position = np.array([[-width / 2, 0, 0], [width / 2, 0, 0],
                         [width / 2, 1.5, 0], [-width / 2, 1.5, 0]], dtype="<f4")
    uv = np.array([[0, 1], [1, 1], [1, 0], [0, 0]], dtype="<f4")
    indices = glb.accessor(np.array([0, 1, 2, 0, 2, 3], dtype="<u2"), 5123, "SCALAR")
    attributes = {"POSITION": glb.accessor(position, 5126, "VEC3", bounds=True),
                  "TEXCOORD_0": glb.accessor(uv, 5126, "VEC2")}
    glb.data.update(nodes=[{"mesh": 0}], scenes=[{"nodes": [0]}],
                    meshes=[{"primitives": [{"attributes": attributes, "indices": indices, "material": 0}]}])
    glb.data["materials"].append({"doubleSided": True, "alphaMode": "BLEND",
                                  "emissiveFactor": [.8, .8, .8], "emissiveTexture": {"index": texture},
                                  "pbrMetallicRoughness": {"baseColorFactor": [.15, .15, .15, 1],
                                                           "baseColorTexture": {"index": texture},
                                                           "metallicFactor": 0, "roughnessFactor": 1}})
    image.thumbnail((244, 340), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (256, 352))
    canvas.alpha_composite(image, ((256 - image.width) // 2, (352 - image.height) // 2))
    portrait.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(portrait, optimize=True)
    return glb.encode()


def stage(root, library, portraits, config):
    for character in config:
        for outfit_id, label, relative in character["outfits"]:
            path = contained(root, root / relative)
            print(character["characterId"], outfit_id, label, flush=True)
            portrait = portraits / character["characterId"] / (outfit_id + ".png")
            data = convert_pmx(root, path) if path.suffix.lower() == ".pmx" else convert_spine_preview(path, portrait)
            if len(data) > 56 * 1024 * 1024:
                raise ValueError(f"GLB exceeds the desktop model budget: {path} ({len(data)} bytes)")
            target = library / character["characterId"] / outfit_id / "model.glb"
            target.parent.mkdir(parents=True, exist_ok=True)
            temporary = target.with_suffix(".tmp")
            temporary.write_bytes(data)
            temporary.replace(target)
            print(f"  {len(data)} bytes, {sha256(data).hexdigest()}", flush=True)


if __name__ == "__main__":
    script = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("collection", type=Path)
    args = parser.parse_args()
    config = json.loads((script / "mmd-library-identities.json").read_text(encoding="utf-8"))
    stage(args.collection.resolve(strict=True), script.parent / "model-library",
          script.parent / "src/renderer/asset-packs/model-portraits", config)
