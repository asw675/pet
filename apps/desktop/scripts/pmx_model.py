"""Read the mesh, skin, and basic materials of a PMX 2.0/2.1 model."""
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
import struct

import numpy as np


@dataclass
class Material:
    name: str
    diffuse: tuple
    flags: int
    texture: int
    indices: int


@dataclass
class Bone:
    name: str
    english: str
    point: tuple
    parent: int


class Reader:
    def __init__(self, data):
        self.data = BytesIO(data)

    def take(self, size):
        value = self.data.read(size)
        if len(value) != size:
            raise ValueError("Truncated PMX")
        return value

    def read(self, layout):
        return struct.unpack("<" + layout, self.take(struct.calcsize("<" + layout)))

    def one(self, layout):
        return self.read(layout)[0]

    def count(self, maximum):
        count = self.one("i")
        if not 0 <= count <= maximum:
            raise ValueError(f"Invalid PMX count {count} for limit {maximum}")
        return count

    def text(self):
        return self.take(self.count(4_000_000)).decode(self.encoding).rstrip("\0")

    def index(self, size):
        return self.one({1: "b", 2: "h", 4: "i"}[size])


def read_pmx(path: Path):
    r = Reader(path.read_bytes())
    if r.take(4) != b"PMX " or round(r.one("f"), 1) not in (2.0, 2.1):
        raise ValueError("Unsupported PMX header")
    encoding, extra_uv, vertex_index, texture_index, material_index, bone_index, morph_index, rigid_index = r.take(r.one("B"))
    r.encoding = ("utf-16-le", "utf-8")[encoding]
    name, english = r.text(), r.text()
    r.text()
    r.text()
    count = r.count(1_000_000)
    vertices = np.empty((count, 8), dtype="<f4")
    joints = np.zeros((count, 4), dtype="<i4")
    weights = np.zeros((count, 4), dtype="<f4")
    for vertex in range(count):
        vertices[vertex] = r.read("8f")
        r.take(extra_uv * 16)
        deform = r.one("B")
        joint_count = {0: 1, 1: 2, 2: 4, 3: 2, 4: 4}[deform]
        joints[vertex, :joint_count] = [r.index(bone_index) for _ in range(joint_count)]
        if joint_count == 1:
            weights[vertex, 0] = 1
        elif joint_count == 2:
            weight = r.one("f")
            weights[vertex, :2] = (weight, 1 - weight)
        else:
            weights[vertex] = r.read("4f")
        if deform == 3:
            r.take(36)
        r.take(4)
    index_count = r.count(6_000_000)
    indices = np.frombuffer(r.take(index_count * vertex_index), dtype=f"<u{vertex_index}").astype("<u4")
    textures = [r.text() for _ in range(r.count(512))]
    materials = []
    for _ in range(r.count(512)):
        material_name = r.text()
        r.text()
        diffuse = r.read("4f")
        r.take(28)
        flags = r.one("B")
        r.take(20)
        texture = r.index(texture_index)
        r.index(texture_index)
        r.take(1)
        if r.one("B"):
            r.take(1)
        else:
            r.index(texture_index)
        r.text()
        materials.append(Material(material_name, diffuse, flags, texture, r.count(index_count)))
    bones = []
    for _ in range(r.count(1023)):
        bone = Bone(r.text(), r.text(), r.read("3f"), r.index(bone_index))
        bones.append(bone)
        r.take(4)
        flags = r.one("H")
        r.take(bone_index if flags & 0x0001 else 12)
        if flags & 0x0300:
            r.take(bone_index + 4)
        if flags & 0x0400:
            r.take(12)
        if flags & 0x0800:
            r.take(24)
        if flags & 0x2000:
            r.take(4)
        if flags & 0x0020:
            r.take(bone_index + 8)
            for _ in range(r.count(1023)):
                r.take(bone_index)
                if r.one("B"):
                    r.take(24)
    if sum(material.indices for material in materials) != len(indices) or len(indices) % 3:
        raise ValueError("Invalid PMX material spans")
    if len(indices) and indices.max() >= len(vertices):
        raise ValueError("Invalid PMX vertex index")
    morphs = []
    for _ in range(r.count(4096)):
        local, universal = r.text(), r.text()
        _, kind = r.read("BB")
        entries = r.count(4_000_000)
        if kind == 1:
            layout = np.dtype([("vertex", f"<u{vertex_index}"), ("delta", "<f4", (3,))])
            offsets = np.frombuffer(r.take(entries * layout.itemsize), dtype=layout)
        elif kind in (0, 9):
            offsets = [(r.index(morph_index), r.one("f")) for _ in range(entries)]
        else:
            size = {2: bone_index + 28, 3: vertex_index + 16, 4: vertex_index + 16,
                    5: vertex_index + 16, 6: vertex_index + 16, 7: vertex_index + 16,
                    8: material_index + 113, 10: rigid_index + 25}[kind]
            r.take(entries * size)
            offsets = None
        morphs.append((local, universal, kind, offsets))
    return name, english, vertices, indices, textures, materials, bones, joints, weights, morphs
