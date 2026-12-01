"""Stage self-contained character GLBs from the supplied GF2 model and action exports."""
from argparse import ArgumentParser
from collections import defaultdict
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from urllib.parse import unquote
from zipfile import ZipFile
import csv
import json
import math
import re
import struct
import sys

import numpy as np
from PIL import Image


SKIN = re.compile(r"_(?:s[li]g_|dorm_)?(?:nobag_)?skin$", re.I)
DOLL = re.compile(r"^c_(\w+?)(?-i:SSR|SR|R)(\d{2})(\d{2})?$", re.I)
DORM_CONTAINER = re.compile(r"^(?:c_)?([a-z][a-z0-9]*)Dorm$", re.I)
HELENA_STATIC = re.compile(r"^c_Helena01_dorm_skin$", re.I)
ACTOR_PART = re.compile(r"^c_(?P<actor>[A-Za-z][A-Za-z0-9]*?)(?:(?P<dorm>Dorm)|(?-i:SSR|SR|R)\d{2}(?P<outfit>\d{2})?)"
                        r"_(?:slg_|dorm_)?(?P<part>.+?)_lod(?P<medium>m?)(?P<lod>\d+)(?P<suffix>.*)$", re.I)
COMPONENTS = {
    'head': re.compile(r"(?:^|_)(?:face|head)(?:\d|_|$)", re.I),
    'hair': re.compile(r"(?:^|_)(?:hair|fringe)(?:\d|_|$)", re.I),
    'torso': re.compile(r"(?:^|_)(?:body|boby|cloth|dress|costume)(?:\d|_|$)", re.I),
}
PEOPLE = {
    'cf-darture-default', 'cf-losesextans', 'cf-sextans', 'helena', 'mayling',
    'plds-chiloveig', 'plds-iris', 'plds-isomern', 'plds-nyto',
}
# Reviewed complete people whose meshes do not use the standard doll part names.
PEOPLE_WITH_UNUSUAL_GEOMETRY = {
    'aelg-cocoon', 'aelg-cocoonphase2', 'aelg-cordyceps', 'bolidao-strangedoll',
    'fb-commander', 'fb-commanderelite', 'jf-surveyingteam', 'jle-needlegalaxy01',
    'plds-ateraxis', 'plds-ateraxisfusion', 'xj-niter',
}
# These complete prefab variants also retain the original motion bindings.
PREFERRED_PREFABS = {
    ('cheeta', 'outfit-01'): '43022_01--e65263637abc.glb',
    ('leva', 'outfit-02'): '43034_01--83e2501e3b7c.glb',
}
PART = re.compile(r"(?:^|_)(?:arm|head|tentacle|leg|weapon|axe|blade|cannon|flag|shield|"
                  r"plush|led|emitter|accessory|bag|bandaid|shadow|lollipop|suitcase|bracelet|boomerang)(?:_|$)", re.I)
EXTRA_LOD = re.compile(r"_lod(?:m\d+|[1-9]\d*)(?:_|$)", re.I)
FOOT_JOINT = re.compile(r"^(?:Ankle|Toes|Foot)_([LR])$", re.I)
DISPLAY_NAMES = {
    'mayling': '美玲', 'plds-nyto': '涅托', 'kuro': '卡萝', 'mishty': '米什缇',
    'suomi': '索米', 'daiyan': '黛烟', 'clukay': '可露凯', 'qiongjiu': '琼玖',
    'colphne': '寇尔芙', 'lenna': '莱娜', 'ots14': '闪电', 'springfield': '春田',
    'sabrina': '塞布丽娜', 'papasha': '波波沙', 'vepley': '维普蕾', 'nemesis': '纳美西丝',
    'commanderfemale': '指挥官（女）', 'commandermale': '指挥官（男）',
    'commanderneutral': '指挥官（中性）',
}


def slug(name):
    return re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')


def scene_nodes(document):
    nodes = document['nodes']
    visible = set()
    pending = list(document['scenes'][document.get('scene', 0)]['nodes'])
    while pending:
        index = pending.pop()
        if index not in visible:
            visible.add(index)
            pending.extend(nodes[index].get('children', []))
    return visible


def has_complete_body(names):
    return all(any(pattern.search(name) for name in names) for pattern in COMPONENTS.values())


def foot_vertices(document, buffer, indices):
    """Count rendered vertices linked to each foot, by renderer."""
    nodes = document['nodes']
    dtypes = {5121: 'u1', 5123: '<u2', 5125: '<u4', 5126: '<f4'}

    def vectors(index):
        accessor = document['accessors'][index]
        view = document['bufferViews'][accessor['bufferView']]
        dtype = np.dtype(dtypes[accessor['componentType']])
        offset = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
        return np.ndarray((accessor['count'], 4), dtype=dtype, buffer=buffer, offset=offset,
                          strides=(view.get('byteStride', dtype.itemsize * 4), dtype.itemsize))

    for index in indices:
        node = nodes[index]
        if 'mesh' not in node or 'skin' not in node:
            continue
        joints = document['skins'][node['skin']]['joints']
        bone_sides = {index: match[1].upper() for index, joint in enumerate(joints)
                      if (match := FOOT_JOINT.fullmatch(nodes[joint].get('name', '')))}
        if not bone_sides:
            continue
        summary = {'L': 0, 'R': 0}
        for primitive in document['meshes'][node['mesh']]['primitives']:
            attributes = primitive['attributes']
            if 'JOINTS_0' not in attributes or 'WEIGHTS_0' not in attributes:
                continue
            vertex_joints, weights = vectors(attributes['JOINTS_0']), vectors(attributes['WEIGHTS_0'])
            threshold = .18 if weights.dtype.kind == 'f' else .18 * np.iinfo(weights.dtype).max
            for side in summary:
                foot = [i for i, own in bone_sides.items() if own == side]
                summary[side] += int(np.count_nonzero((np.isin(vertex_joints, foot) * weights).sum(axis=1) > threshold))
        yield index, summary


def foot_coverage(document, buffer):
    sides = {match[1].upper() for n in document['nodes'] if (match := FOOT_JOINT.fullmatch(n.get('name', '')))}
    if sides != {'L', 'R'}:
        return None
    summary = dict.fromkeys(sides, 0)
    for _, counts in foot_vertices(document, buffer, range(len(document['nodes']))):
        for side, count in counts.items():
            summary[side] += count
    return summary


def complete_footwear(document, buffer, selection, actor, outfit):
    """Select original footwear variants attached to the same actor skeleton."""
    rig, selected = selection
    present = {'L': 0, 'R': 0}
    for _, counts in foot_vertices(document, buffer, selected):
        for side, count in counts.items():
            present[side] += count
    if min(present.values()) >= 8:
        return selection

    nodes = document['nodes']
    parents = {child: i for i, node in enumerate(nodes) for child in node.get('children', [])}
    def in_rig(joint):
        while joint != rig and joint in parents:
            joint = parents[joint]
        return joint == rig

    candidates = {}
    for index, node in enumerate(nodes):
        match = ACTOR_PART.fullmatch(node.get('name', ''))
        if not match or 'mesh' not in node or 'skin' not in node or slug(match['actor']) != actor:
            continue
        variant = 'dorm' if match['dorm'] else 'outfit-' + match['outfit'] if match['outfit'] else 'default'
        joints = document['skins'][node['skin']]['joints']
        if variant == outfit and joints and all(in_rig(joint) for joint in joints):
            candidates[index] = match
    def slot(match):
        return re.sub(r'_(?:fight|dorm)$', '', match['part'].lower())
    swaps = {}
    for index, counts in foot_vertices(document, buffer, candidates):
        if min(counts.values()) < 8 and max(counts.values()) < 20:
            continue
        match = candidates[index]
        rank = (int(match['lod']), bool(match['medium']), -min(counts.values()), -sum(counts.values()), index)
        group = slot(match)
        if group not in swaps or rank < swaps[group]:
            swaps[group] = rank
    if not swaps:
        return selection
    keep = {i for i in selected if i not in candidates or slot(candidates[i]) not in swaps}
    return rig, keep | {rank[-1] for rank in swaps.values()}


def restore_foot_mesh(model, binder, parts, selection):
    """Use the same garment's standalone LOD when the prefab lacks the complete submesh."""
    _, selected = selection
    source, output = model.document, model.output
    paths_by_root = binder.hierarchy_paths(source)

    def bind_matrices(document, buffer, skin):
        accessor = document['accessors'][skin['inverseBindMatrices']]
        view = document['bufferViews'][accessor['bufferView']]
        return np.ndarray((accessor['count'], 16), dtype='<f4', buffer=buffer,
                          offset=view.get('byteOffset', 0) + accessor.get('byteOffset', 0),
                          strides=(view.get('byteStride', 64), 4))

    known = {}
    for skin in source.get('skins', []):
        if 'inverseBindMatrices' in skin:
            for index, matrix in zip(skin['joints'], bind_matrices(source, model.data, skin), strict=True):
                if index in model.visible:
                    known[index] = matrix

    for index in sorted(selected):
        original = model.nodes[index]
        match = ACTOR_PART.fullmatch(original.get('name', ''))
        if not match or not COMPONENTS['torso'].search(match['part']):
            continue
        out_node = output['nodes'][model.maps['nodes'][index]]
        if any(n is not out_node and (n.get('mesh') == out_node['mesh'] or n.get('skin') == out_node['skin'])
               for n in output['nodes']):
            continue
        old_mesh = output['meshes'][out_node['mesh']]
        if len(old_mesh['primitives']) < 2:
            continue
        material_ids = [primitive.get('material') for primitive in old_mesh['primitives']]
        if any(i is None for i in material_ids):
            continue
        textures = {output['materials'][i].get('pbrMetallicRoughness', {}).get('baseColorTexture', {}).get('index')
                    for i in material_ids}
        if len(textures) != 1 or None in textures:
            continue

        prefix = original['name'][:match.start('medium')].lower()
        candidates = [row for name, rows in parts.items() if re.fullmatch(re.escape(prefix) + r'm?\d+(?:_(?:fight|dorm))?', name)
                      for row in rows]
        for _, _, path in sorted(candidates, reverse=True):
            document, buffer = binder.glb_parts(path)
            renderer = next((i for i, node in enumerate(document['nodes']) if 'mesh' in node and 'skin' in node), None)
            if renderer is None:
                continue
            node = document['nodes'][renderer]
            mesh, skin = document['meshes'][node['mesh']], document['skins'][node['skin']]
            if len(mesh['primitives']) != len(material_ids) or 'inverseBindMatrices' not in skin:
                continue
            hashes = [document['nodes'][j].get('extras', {}).get('unityBoneNameHash') for j in skin['joints']]
            if not all(hashes):
                continue
            root = next((root for root, paths in paths_by_root.items()
                         if root in model.visible and all(paths.get(h) in model.visible for h in hashes)), None)
            if root is None:
                continue
            joints = [paths_by_root[root][h] for h in hashes]
            verified = [(known[j], matrix) for j, matrix in zip(joints, bind_matrices(document, buffer, skin), strict=True) if j in known]
            if len(verified) < .8 * len(joints) or any(not np.allclose(a, b, atol=.002, rtol=.002) for a, b in verified):
                continue
            for raw, joint in zip(skin['joints'], joints, strict=True):
                document['nodes'][raw]['name'] = model.nodes[joint]['name']
            counts = dict(foot_vertices(document, buffer, [renderer])).get(renderer)
            if not counts or min(counts.values()) < 8:
                continue
            for primitive in mesh['primitives']:
                primitive.pop('material', None)
            part = Model(path, model.model, document, buffer, model.texture_edge, collect_scene=False)
            part.output, part.buffer = output, model.buffer
            replacement = part.copy('meshes', node['mesh'])
            for primitive, material in zip(output['meshes'][replacement]['primitives'], material_ids, strict=True):
                primitive['material'] = material
            output['meshes'][out_node['mesh']] = output['meshes'].pop()
            output['skins'][out_node['skin']] = {
                'joints': [model.maps['nodes'][j] for j in joints],
                'inverseBindMatrices': part.copy('accessors', skin['inverseBindMatrices']),
            }
            return


def embedded_characters(document):
    """Find complete costume meshes attached to the same original character rig."""
    nodes = document['nodes']
    parents = {child: i for i, node in enumerate(nodes) for child in node.get('children', [])}
    actor_parts = defaultdict(list)
    for index in scene_nodes(document):
        node = nodes[index]
        match = ACTOR_PART.fullmatch(node.get('name', ''))
        if not match or 'skin' not in node or 'mesh' not in node:
            continue
        skin = document['skins'][node['skin']]
        if not skin['joints']:
            continue
        root = skin['joints'][0]
        while root in parents and nodes[root].get('name', '').lower() != 'root':
            root = parents[root]
        if nodes[root].get('name', '').lower() != 'root':
            continue
        actor = match['actor']
        outfit = 'dorm' if match['dorm'] else 'outfit-' + match['outfit'] if match['outfit'] else 'default'
        actor_parts[root, actor].append((outfit, index, match))
    for (root, actor), parts in actor_parts.items():
        for outfit in {outfit for outfit, _, _ in parts}:
            options = defaultdict(list)
            for source_outfit, index, match in parts:
                name = match['part']
                if PART.search('_' + name) and not COMPONENTS['head'].search(name):
                    continue
                shared_face = source_outfit == 'default' and (
                    COMPONENTS['head'].search(name) or COMPONENTS['hair'].search(name))
                if source_outfit != outfit and not shared_face:
                    continue
                slot = re.sub(r'_(?:fight|dorm)$', '', name.lower())
                options[slot].append((int(source_outfit != outfit), int(match['lod']), bool(match['medium']),
                                      'fight' in match['suffix'].lower(), index, name))
            selection = [min(entries) for entries in options.values()]
            names = [item[-1] for item in selection]
            if has_complete_body(names):
                indices = {row[-2] for row in selection}
                primary = min((row for row in selection if row[0] == 0), key=lambda row: row[:5])
                stem = nodes[primary[-2]]['name'].split('_', 2)[1]
                source_name = 'c_' + stem + '_slg_skin'
                # Prefer a clean LOD0 donor over low-detail cutscenes and duplicate scene exports.
                score = sum(row[1] == 0 for row in selection) * 10 - len(nodes) // 30
                yield slug(actor), outfit, source_name, root, indices, score


def model_index(models, actions, binder):
    groups = defaultdict(list)
    parts = defaultdict(list)
    for line in (models / 'models.jsonl').open(encoding='utf-8'):
        row = json.loads(line)
        name, stats = row['container'], row['stats']
        if row['file'].startswith('MeshParts/Characters/') and stats['skins']:
            parts[name.lower()].append((stats['textures'], stats['vertices'], models / row['file']))
        dorm = DORM_CONTAINER.fullmatch(name)
        if dorm and row['file'].startswith(('Characters/', 'Other/')) and stats['skins'] and stats['textures']:
            groups[slug(dorm[1]), 'dorm'].append((3, stats['vertices'], stats['textures'], name, models / row['file'], None))
            continue
        if HELENA_STATIC.fullmatch(name) and row['file'].startswith('Characters/') and stats['textures']:
            groups['helena', 'dorm-01'].append((3, stats['vertices'], stats['textures'], name, models / row['file'], None))
            continue
        category = row['file'].split('/')[0]
        if category in ('Characters', 'Other', 'Props', 'Environment', 'Effects') and stats['skins'] >= 3 and stats['textures'] >= 2 and stats['vertices'] >= 5500:
            path = models / row['file']
            document, _ = binder.glb_parts(path, include_buffer=False)
            if any(ACTOR_PART.fullmatch(node.get('name', '')) for node in document.get('nodes', []) if 'mesh' in node):
                for actor, variant, source_name, rig, renderers, score in embedded_characters(document):
                    groups[actor, variant].append((1, score, stats['textures'], source_name, path, (rig, renderers)))
        if not row['file'].startswith('Characters/') or not SKIN.search(name):
            continue
        if not name.lower().startswith('c_') or not stats['skins'] or not stats['textures'] or stats['vertices'] < 650:
            continue
        stem = SKIN.sub('', name)
        match = DOLL.fullmatch(stem)
        if not match and (PART.search(stem) or re.search(r'(?:SSR|SR)\d', stem, re.I)):
            continue
        if not match and any(word in stem.lower() for word in ('summon', '_camera', '_device', '5_45_39mm')):
            continue
        key, outfit = slug(stem[2:]), 'default'
        if match:
            key, extra = slug(match[1]), match[3]
            outfit = 'outfit-' + extra if extra else 'default'
        elif re.fullmatch(r'commander(?:female|male|neutral)(?:0\d)?', key):
            number = key[-2:] if key[-2:].isdigit() else None
            key = key[:-2] if number else key
            outfit = 'outfit-' + number if number else 'default'
        elif key in ('kurodorm', 'mayling'):
            key, outfit = ('kuro', 'dorm') if key == 'kurodorm' else (
                'mayling', 'dorm-no-bag' if 'nobag' in name.lower() else 'dorm' if '_dorm_' in name.lower() else 'default')
        if match or key in PEOPLE or key in PEOPLE_WITH_UNUSUAL_GEOMETRY or key.startswith('commander') or key == 'kuro':
            groups[key, outfit].append((3, stats['vertices'], stats['textures'], name, models / row['file'], None))

    for row in json.loads((actions / 'Playable/index.json').read_text(encoding='utf-8')):
        key, outfit = ('mayling', 'dorm') if row['name'] == 'Mayling' else ('plds-nyto', 'default')
        groups[key, outfit].append((4, math.inf, math.inf, row['name'], actions / row['file'], None))
    return groups, parts


@lru_cache(maxsize=128)
def image_bytes(path, edge):
    with Image.open(path) as image:
        image = image.convert('RGBA' if 'A' in image.getbands() or 'transparency' in image.info else 'RGB')
        image.thumbnail((edge, edge), Image.Resampling.LANCZOS)
        output = BytesIO()
        image.save(output, format='PNG', compress_level=5)
        return output.getvalue()


class Model:
    def __init__(self, source, model, document, data, texture_edge, collect_scene=True, selection=None):
        self.source, self.model, self.document, self.data = source, model, document, data
        self.texture_edge = texture_edge
        self.output = {'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': []}]}
        self.buffer = bytearray()
        self.maps = defaultdict(dict)
        self.curves = {}
        self.nodes = document['nodes']
        self.parents = {child: i for i, node in enumerate(self.nodes) for child in node.get('children', [])}
        if not collect_scene:
            return
        visible = set()

        def walk(i, ignored):
            if i not in visible and i not in ignored:
                visible.add(i)
                for child in self.nodes[i].get('children', []):
                    walk(child, ignored)

        def include_ancestors(i):
            while i not in visible:
                visible.add(i)
                if i not in self.parents:
                    break
                i = self.parents[i]

        if selection:
            rig, meshes = selection
            hidden = {i for i, node in enumerate(self.nodes) if 'mesh' in node and i not in meshes}
            include_ancestors(rig)
            for child in self.nodes[rig].get('children', []):
                walk(child, set())
            for i in meshes:
                include_ancestors(i)
        else:
            scene = document['scenes'][document.get('scene', 0)]
            hidden = {child for node in self.nodes for child in node.get('extensions', {}).get('MSFT_lod', {}).get('ids', [])}
            hidden.update(i for i, node in enumerate(self.nodes) if EXTRA_LOD.search(node.get('name', '')) and 'mesh' in node)
            for i in scene['nodes']:
                walk(i, hidden)

        for i in tuple(visible):
            node = self.nodes[i]
            if 'skin' not in node or i in hidden:
                continue
            skin = document['skins'][node['skin']]
            dependencies = skin['joints'] + ([skin['skeleton']] if 'skeleton' in skin else [])
            for index in dependencies:
                include_ancestors(index)
        self.visible, self.hidden = visible, hidden
        scene_roots = document['scenes'][document.get('scene', 0)]['nodes']
        roots = dict.fromkeys([*scene_roots, *sorted(visible)])
        self.output['scenes'][0]['nodes'] = [self.copy('nodes', i) for i in roots if i in visible and i not in self.parents]
        self.check_geometry()

    def check_geometry(self):
        if not self.output.get('meshes') or not self.output.get('images'):
            raise ValueError('No textured mesh in visible scene')
        if len(self.output['nodes']) > 1024 or len(self.output.get('skins', [])) > 32 or len(self.output['textures']) > 24:
            raise ValueError('Model exceeds runtime resource limits')

    def has_textured_body(self):
        names = []
        for node in self.output['nodes']:
            if 'mesh' not in node:
                continue
            primitives = self.output['meshes'][node['mesh']]['primitives']
            if any('COLOR_0' in primitive['attributes'] or (
                'material' in primitive and 'baseColorTexture' in self.output['materials'][primitive['material']].get('pbrMetallicRoughness', {})
            ) for primitive in primitives):
                names.append(node.get('name', ''))
        return has_complete_body(names)

    def append(self, data, **settings):
        self.buffer.extend(b'\0' * (-len(self.buffer) % 4))
        views = self.output.setdefault('bufferViews', [])
        index = len(views)
        views.append(dict(settings, buffer=0, byteOffset=len(self.buffer), byteLength=len(data)))
        self.buffer.extend(data)
        return index

    def copy(self, key, index):
        records, indices = self.output.setdefault(key, []), self.maps[key]
        if index in indices:
            return indices[index]
        target = indices[index] = len(records)
        value = self.document[key][index]
        item = {k: v for k, v in value.items() if k not in ('extras', 'extensions')}
        records.append(item)
        if key == 'nodes':
            item.pop('camera', None)
            children = [self.copy('nodes', i) for i in value.get('children', []) if i in self.visible]
            item.pop('children', None)
            if children:
                item['children'] = children
            for prop, table in [('mesh', 'meshes'), ('skin', 'skins')]:
                if prop in item:
                    if index in self.hidden:
                        del item[prop]
                    else:
                        item[prop] = self.copy(table, value[prop])
        elif key == 'skins':
            item['joints'] = [self.copy('nodes', j) for j in value['joints']]
            if 'skeleton' in value:
                item['skeleton'] = self.copy('nodes', value['skeleton'])
            if 'inverseBindMatrices' in value:
                item['inverseBindMatrices'] = self.copy('accessors', value['inverseBindMatrices'])
        elif key == 'meshes':
            if 'targetNames' in value.get('extras', {}):
                item['extras'] = {'targetNames': value['extras']['targetNames']}
            primitives = []
            for primitive in value['primitives']:
                p = {k: v for k, v in primitive.items() if k not in ('extras', 'extensions')}
                p['attributes'] = {k: self.copy('accessors', i) for k, i in p['attributes'].items()}
                if 'indices' in p:
                    p['indices'] = self.copy('accessors', p['indices'])
                if 'targets' in p:
                    p['targets'] = [{k: self.copy('accessors', i) for k, i in row.items()} for row in p['targets']]
                if 'material' in p:
                    p['material'] = self.copy('materials', p['material'])
                primitives.append(p)
            item['primitives'] = primitives
        elif key == 'materials':
            def remap(material):
                for prop, data in material.items():
                    if not isinstance(data, dict):
                        continue
                    if prop.endswith('Texture') and 'index' in data:
                        material[prop] = dict(data, index=self.copy('textures', data['index']))
                        if 'KHR_texture_transform' in data.get('extensions', {}):
                            self.output['extensionsUsed'] = ['KHR_texture_transform']
                    elif prop == 'pbrMetallicRoughness':
                        material[prop] = dict(data)
                        remap(material[prop])
            remap(item)
        elif key == 'textures':
            item['source'] = self.copy('images', item['source'])
            if 'sampler' in item:
                item['sampler'] = self.copy('samplers', item['sampler'])
        elif key == 'images':
            if 'uri' in item:
                path = (self.source.parent / unquote(item.pop('uri'))).resolve()
                if not path.is_relative_to(self.model / 'Textures'):
                    raise ValueError(f'Unexpected texture location {path}')
                item['bufferView'] = self.append(image_bytes(path, self.texture_edge))
            else:
                item['bufferView'] = self.copy('bufferViews', item['bufferView'])
            item['mimeType'] = 'image/png'
        elif key == 'accessors':
            if 'bufferView' in item:
                item['bufferView'] = self.copy('bufferViews', item['bufferView'])
            if 'sparse' in item:
                sparse = dict(item['sparse'])
                for prop in ('indices', 'values'):
                    sparse[prop] = dict(sparse[prop], bufferView=self.copy('bufferViews', sparse[prop]['bufferView']))
                item['sparse'] = sparse
        elif key == 'bufferViews':
            offset, length = value.get('byteOffset', 0), value['byteLength']
            self.buffer.extend(b'\0' * (-len(self.buffer) % 4))
            item['byteOffset'] = len(self.buffer)
            self.buffer.extend(self.data[offset:offset + length])
        return target

    def values(self, index):
        accessor = self.document['accessors'][index]
        view = self.document['bufferViews'][accessor['bufferView']]
        width = 1 if accessor['type'] == 'SCALAR' else int(accessor['type'][-1])
        offset = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
        if accessor['componentType'] != 5126:
            raise ValueError('Expected floating point animation data')
        return np.ndarray((accessor['count'], width), dtype='<f4', buffer=self.data, offset=offset,
                          strides=(view.get('byteStride', width * 4), 4))

    def bake(self, name, tracks, extras=None):
        channels, samplers = [], []
        for old_node, prop, times, values in tracks:
            if old_node not in self.maps['nodes'] or 'matrix' in self.nodes[old_node] or prop not in ('rotation', 'translation', 'scale'):
                continue
            if prop == 'translation' and (old_node not in self.parents
                    or re.fullmatch(r'root(?:_m)?|bip001|reference|motion', self.nodes[old_node].get('name', ''), re.I)):
                values = values.copy()
                values[:, (0, 2)] = values[0, (0, 2)]
            step = max(1, round(len(times) / max(2, float(times[-1]) * 24)))
            frames = list(range(0, len(times) - 1, step)) + [len(times) - 1]
            if np.allclose(values, values[0], rtol=0, atol=1e-6):
                frames = [0, len(times) - 1]
            times, values = np.asarray(times[frames], dtype='<f4'), np.asarray(values[frames], dtype='<f4')
            if not np.isfinite(values).all() or not np.all(np.diff(times.reshape(-1)) > 0):
                continue
            channels.append({'sampler': len(samplers), 'target': {'node': self.maps['nodes'][old_node], 'path': prop}})
            samplers.append({'input': self.curve(times.reshape(-1, 1)), 'output': self.curve(values)})
        if channels:
            animation = {'name': name, 'channels': channels, 'samplers': samplers}
            if extras:
                animation['extras'] = extras
            self.output.setdefault('animations', []).append(animation)

    def curve(self, values):
        raw = values.tobytes()
        key = (values.shape, raw)
        if key not in self.curves:
            accessors = self.output.setdefault('accessors', [])
            width = values.shape[1]
            self.curves[key] = len(accessors)
            item = {'bufferView': self.append(raw), 'componentType': 5126,
                    'count': len(values), 'type': 'SCALAR' if width == 1 else f'VEC{width}'}
            if width == 1:
                item.update(min=[float(values[0, 0])], max=[float(values[-1, 0])])
            accessors.append(item)
        return self.curves[key]

    def write(self, destination):
        self.output['buffers'] = [{'byteLength': len(self.buffer)}]
        header = json.dumps(self.output, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')
        header += b' ' * (-len(header) % 4)
        self.buffer.extend(b'\0' * (-len(self.buffer) % 4))
        total = len(header) + len(self.buffer) + 28
        if len(header) > 2 * 1024**2 or total > 56 * 1024**2:
            raise ValueError('Model exceeds runtime byte limits')
        destination.parent.mkdir(parents=True, exist_ok=True)
        pending = destination.with_suffix('.pending')
        with pending.open('wb') as stream:
            stream.write(struct.pack('<4sIII4s', b'glTF', 2, total, len(header), b'JSON'))
            stream.write(header)
            stream.write(struct.pack('<I4s', len(self.buffer), b'BIN\0'))
            stream.write(self.buffer)
        pending.replace(destination)


def action_index(actions, prefixes):
    found = defaultdict(list)
    avatars = defaultdict(list)
    with (actions / '对象清单.csv').open(encoding='utf-8-sig', newline='') as stream:
        for row in csv.DictReader(stream):
            if row['Type'] == 'Avatar':
                name = row['Name']
                stem = SKIN.sub('', name.removesuffix('Avatar'))
                match = DOLL.fullmatch(stem)
                if match:
                    key, extra = slug(match[1]), match[3]
                    avatars[key, 'outfit-' + extra if extra else 'default'].append(row)
                elif re.fullmatch(r'c_[a-z0-9]+Dorm', stem, re.I):
                    avatars[slug(stem[2:-4]), 'dorm'].append(row)
                continue
            if row['Type'] != 'AnimationClip' or not row['Seconds']:
                continue
            seconds = float(row['Seconds'])
            if not 0.22 <= seconds <= 15:
                continue
            name = row['Name'].lower()
            if any(word in name for word in ('camera', '_avatar', 'skin_model', 'placeholder', 'timeline')):
                continue
            parts = name.split('_')
            for end in range(1, len(parts)):
                prefix = '_'.join(parts[:end])
                if (prefix in prefixes or DOLL.fullmatch(re.sub(r'_(?:slg|dorm)$', '', prefix, flags=re.I).upper())
                        or re.fullmatch(r'c_[a-z0-9]+dorm(?:_slg)?', prefix)):
                    found[prefix].append(row)
    return found, avatars


def prefix_for(name):
    return re.sub(r'_?(?:nobag|skin)$', '', name.removesuffix('Avatar'), flags=re.I).rstrip('_').lower()


def outfit_label(outfit, source_name):
    if outfit == 'dorm-01':
        return '少前 2 · 宿舍 01（静态）'
    if outfit == 'dorm-no-bag':
        return '少前 2 · 宿舍（无背包）'
    if outfit == 'dorm' or '_dorm_skin' in source_name.lower():
        return '少前 2 · 宿舍' + (' ' + outfit.removeprefix('outfit-') if outfit.startswith('outfit-') else '')
    return '少前 2 · 默认外观' if outfit == 'default' else '少前 2 · 外观 ' + outfit.removeprefix('outfit-')


def read_archive(actions, row, kind):
    archive = (actions / row['Archive']).resolve()
    item = row['Entry']
    if not archive.is_relative_to(actions / 'Archives') or not item.startswith(kind + '/') or not item.endswith('.json'):
        raise ValueError('Invalid source archive member')
    with ZipFile(archive) as source:
        if source.getinfo(item).file_size > 20 * 1024**2:
            raise ValueError('Source archive member exceeds byte limit')
        return json.loads(source.read(item))


def avatar_transforms(avatar, name):
    data = avatar['m_Avatar']
    skeleton = data['m_AvatarSkeleton']['data']
    pose = data['m_AvatarSkeletonPose']['data']['m_X']
    paths = dict(avatar['m_TOS'])
    nodes, world = [], []
    for index, (joint, identifier, transform) in enumerate(zip(skeleton['m_Node'], skeleton['m_ID'], pose, strict=True)):
        translation = [transform['t'][axis] * sign for axis, sign in zip('xyz', (-1, 1, 1))]
        rotation = [transform['q'][axis] * sign for axis, sign in zip('xyzw', (1, -1, -1, 1))]
        scale = [transform['s'][axis] for axis in 'xyz']
        node = {'name': paths[identifier].rsplit('/', 1)[-1] if identifier else name,
                'translation': translation, 'rotation': rotation, 'scale': scale}
        x, y, z, w = rotation
        matrix = np.eye(4)
        matrix[:3, :3] = np.array([
            [1 - 2*y*y - 2*z*z, 2*x*y - 2*z*w, 2*x*z + 2*y*w],
            [2*x*y + 2*z*w, 1 - 2*x*x - 2*z*z, 2*y*z - 2*x*w],
            [2*x*z - 2*y*w, 2*y*z + 2*x*w, 1 - 2*x*x - 2*y*y],
        ]) * scale
        matrix[:3, 3] = translation
        parent = joint['m_ParentId']
        if parent >= index or (index > 0 and parent < 0):
            raise ValueError('Invalid Avatar parent order')
        if parent >= 0:
            nodes[parent].setdefault('children', []).append(index)
            matrix = world[parent] @ matrix
        world.append(matrix)
        nodes.append(node)
    return nodes, world, {identifier: i for i, identifier in enumerate(skeleton['m_ID'])}


def texture_index(models):
    textures = defaultdict(set)
    index = json.loads((models / 'TextureSources/index.json').read_text(encoding='utf-8'))
    for record in index['textures']:
        if '_BaseMap' in record['slots'] and record['file'].startswith('Textures/') and record['file'].endswith('.png'):
            textures[record['name'].lower()].add(models / record['file'])
    return {name: next(iter(paths)) for name, paths in textures.items() if len(paths) == 1}


def part_texture(textures, mesh):
    mesh = re.sub(r'_lodm?\d+(?:_(?:dorm|fight))?$', '', mesh)
    # Exact colour-map names are safe for an otherwise unassigned single primitive.
    # Also check the convention used where source texture names omit the rarity or mode.
    names = [mesh, re.sub(r'(?:ssr|sr|r)01(?=_)', '', mesh), mesh.replace('_slg_', '_')]
    for name in names:
        for suffix in ('_d', '_da'):
            if name + suffix in textures:
                return textures[name + suffix]
    return None


def assembled_avatar(models, actions, parts, textures, binder, row, texture_edge):
    avatar = read_archive(actions, row, 'Avatar')
    name = row['Name']
    nodes, world, joints_by_hash = avatar_transforms(avatar, name)
    model = Model(models, models, {'nodes': nodes}, b'', texture_edge, collect_scene=False)
    model.visible = set(range(len(nodes)))
    model.output['nodes'] = model.nodes
    model.output['scenes'][0]['nodes'] = [0]
    model.maps['nodes'] = {i: i for i in model.visible}
    # The exported avatar's own hierarchy lists the exact parts for this appearance.
    render_parts = defaultdict(list)
    for i, node in enumerate(nodes):
        mesh = node['name'].lower()
        match = re.fullmatch(r'(.+)_lod(m?)([0-2])(?:_(fight|dorm))?', mesh)
        if not match or mesh not in parts:
            continue
        group = re.sub(r'_(?:fight|dorm)$', '', match[1])
        render_parts[group].append((int(match[3]), bool(match[2]), match[4] == 'fight', i, mesh))
    body_coverage = set()
    for group, options in render_parts.items():
        # Parts only become members of the avatar when their bind matrices agree
        # with the source rig. Other meshes with the same name are ignored.
        for _, _, _, node_index, mesh in sorted(options):
            bound = False
            for texture_count, _, path in sorted(parts[mesh], reverse=True):
                fallback_texture = None if texture_count else part_texture(textures, mesh)
                if not texture_count and fallback_texture is None:
                    continue
                document, data = binder.glb_parts(path)
                renderers = [n for n in document['nodes'] if 'mesh' in n and 'skin' in n]
                if len(renderers) != 1:
                    continue
                renderer = renderers[0]
                if fallback_texture:
                    primitives = document['meshes'][renderer['mesh']]['primitives']
                    if len(primitives) != 1 or 'TEXCOORD_0' not in primitives[0]['attributes']:
                        continue
                    document['images'] = [{'uri': '../../' + fallback_texture.relative_to(models).as_posix()}]
                    document['textures'] = [{'source': 0}]
                    document['materials'] = [{'name': mesh, 'pbrMetallicRoughness': {
                        'metallicFactor': 0, 'roughnessFactor': .85, 'baseColorTexture': {'index': 0},
                    }}]
                    primitives[0]['material'] = 0
                skin = document['skins'][renderer['skin']]
                joint_ids = [joints_by_hash.get(document['nodes'][j].get('extras', {}).get('unityBoneNameHash')) for j in skin['joints']]
                if any(j is None for j in joint_ids):
                    continue
                if any('matrix' not in document['nodes'][j]
                       or not np.allclose(world[target], np.array(document['nodes'][j]['matrix']).reshape(4, 4).T,
                                          rtol=.015, atol=.015)
                       for j, target in zip(skin['joints'], joint_ids)):
                    continue
                part = Model(path, models, document, data, texture_edge, collect_scene=False)
                part.output, part.buffer = model.output, model.buffer
                node = nodes[node_index]
                node['mesh'] = part.copy('meshes', renderer['mesh'])
                skins = model.output.setdefault('skins', [])
                node['skin'] = len(skins)
                skins.append({'joints': joint_ids, 'skeleton': 0,
                              'inverseBindMatrices': part.copy('accessors', skin['inverseBindMatrices'])})
                for component, pattern in [('face', r'face|head'), ('hair', r'hair'), ('torso', r'body|boby|cloth')]:
                    if re.search(r'_(?:' + pattern + r')(?:\d|_|$)', group):
                        body_coverage.add(component)
                bound = True
                break
            if bound:
                break
    if body_coverage != {'face', 'hair', 'torso'}:
        raise ValueError('Avatar lacks verifiable textured face, hair or body meshes')
    model.check_geometry()
    return model


def archived_actions(model, binder, rows, actions, maximum):
    roots = binder.hierarchy_paths({'nodes': model.nodes})
    roots = {i: {key: node for key, node in paths.items() if node in model.visible}
             for i, paths in roots.items() if i in model.visible and len(paths) >= 4}
    if not roots:
        return
    # Prefer distinct desktop-friendly full-body motions ahead of combat transitions.
    priority = re.compile(r'_(?:idle|wait|talk|walk|run|happy|touch|salute|standfire|die|stun|normalskill)\d*(?:_n)?$', re.I)
    unique = {(row['Archive'], row['Entry']): row for row in rows}
    candidates = sorted(unique.values(), key=lambda row: (not bool(priority.search(row['Name'])), row['Name'].lower()))
    used = set()
    for row in candidates[:max(48, maximum * 3)]:
        name = row['Name']
        if name.lower() in used:
            continue
        try:
            clip = read_archive(actions, row, 'AnimationClip')
            bindings = binder.regular_bindings(clip)
            count, root = binder.matching_root(roots, bindings)
            if count < max(4, math.ceil(len(bindings) * .9)):
                continue
            times, tracks, _ = binder.transformed_tracks(clip, roots[root])
            model.bake(name, ((node, prop, times, values) for (node, prop), values in tracks.items()),
                       {'matchedPaths': count, 'sourcePaths': len(bindings)})
        except (ValueError, KeyError, IndexError, OSError, OverflowError):
            continue
        used.add(name.lower())
        if len(model.output.get('animations', [])) >= maximum:
            break


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('models', type=Path)
    parser.add_argument('actions', type=Path)
    parser.add_argument('--binder', type=Path, required=True, help='Directory holding the source export’s bind_action_to_glb.py')
    parser.add_argument('--library', type=Path, required=True)
    parser.add_argument('--index', type=Path, required=True)
    parser.add_argument('--report', type=Path, required=True)
    parser.add_argument('--texture-edge', type=int, default=640)
    parser.add_argument('--max-actions', type=int, default=16)
    parser.add_argument('--character', action='append', help='Stage only the requested canonical GF2 IDs')
    parser.add_argument('--outfit', action='append', help='Stage only the requested character/outfit IDs')
    args = parser.parse_args()
    models, actions = args.models.resolve(), args.actions.resolve()
    sys.path.insert(0, str(args.binder.resolve()))
    import bind_action_to_glb as binder

    groups, parts = model_index(models, actions, binder)
    textures = texture_index(models)
    prefixes = {prefix_for(item[3]) for candidates in groups.values() for item in candidates}
    clips, avatars = action_index(actions, prefixes)
    roster, report, skipped = {}, [], []
    for key, outfit in sorted(groups.keys() | avatars.keys(), key=lambda item: (item[0], item[1] != 'default', item[1])):
        character = 'gf2-' + key
        if args.character and character not in args.character:
            continue
        if args.outfit and character + '/' + outfit not in args.outfit:
            continue
        preferred = PREFERRED_PREFABS.get((key, outfit))
        ordered = sorted(groups.get((key, outfit), []),
                         key=lambda entry: (entry[4].name == preferred, *entry[:5]), reverse=True)
        direct = [(name, path, selection) for priority, _, _, name, path, selection in ordered if priority >= 3]
        embedded = [(name, path, selection) for priority, _, _, name, path, selection in ordered if priority < 3]
        avatars_to_try = [(row['Name'], row, None) for row in avatars.get((key, outfit), [])]
        for name, source, selection in direct + avatars_to_try + embedded:
            try:
                if isinstance(source, Path):
                    document, data = binder.glb_parts(source)
                    if selection:
                        selection = complete_footwear(document, data, selection, key, outfit)
                    model = Model(source, models, document, data, args.texture_edge, selection=selection)
                    if key not in PEOPLE_WITH_UNUSUAL_GEOMETRY and not model.has_textured_body():
                        raise ValueError('Scene lacks a complete textured character')
                else:
                    model = assembled_avatar(models, actions, parts, textures, binder, source, args.texture_edge)
                    document = model.document
                feet = foot_coverage(model.output, model.buffer)
                if selection and feet and min(feet.values()) < 8:
                    restore_foot_mesh(model, binder, parts, selection)
                    feet = foot_coverage(model.output, model.buffer)
                if key not in PEOPLE_WITH_UNUSUAL_GEOMETRY and feet and min(feet.values()) < 8:
                    raise ValueError('Source outfit lacks rendered foot geometry')
                for animation in document.get('animations', []):
                    tracks = ((channel['target'].get('node'), channel['target']['path'],
                               model.values(animation['samplers'][channel['sampler']]['input']).reshape(-1),
                               model.values(animation['samplers'][channel['sampler']]['output']))
                              for channel in animation['channels'])
                    model.bake(animation['name'], tracks)
                if not document.get('animations'):
                    prefix = prefix_for(name)
                    candidates = clips.get(prefix, [])
                    if prefix.endswith('_slg') or DORM_CONTAINER.fullmatch(name):
                        family = prefix.removesuffix('_slg')
                        family = family if family.startswith('c_') else 'c_' + family
                        candidates = candidates + (clips.get(family, []) if family != prefix else [])
                    archived_actions(model, binder, candidates, actions, args.max_actions)
                destination = args.library / character / outfit / 'model.glb'
                model.write(destination)
                titles = [clip['name'] for clip in model.output.get('animations', [])]
                stem = SKIN.sub('', name.removesuffix('Avatar'))
                identity = DOLL.fullmatch(stem) or DORM_CONTAINER.fullmatch(stem)
                display_name = identity[1] if identity else re.sub(r'^[cC]_', '', stem).replace('_', ' ')
                item = roster.setdefault(character, {'characterId': character, 'displayName': DISPLAY_NAMES.get(key, display_name), 'outfits': []})
                label = outfit_label(outfit, name)
                item['outfits'].append([outfit, label])
                report.append({'characterId': character, 'outfitId': outfit,
                               'source': source.name if isinstance(source, Path) else source['Archive'] + '::' + source['Entry'],
                               'label': label, 'bytes': destination.stat().st_size, 'actions': titles})
                if len(report) % 20 == 0:
                    print(f'{len(report)} outfits staged', flush=True)
                break
            except (ValueError, KeyError, IndexError, OSError, OverflowError) as error:
                skipped.append({'source': source.name if isinstance(source, Path) else name, 'reason': str(error)})
    args.index.write_text(json.dumps(list(roster.values()), ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    args.report.write_text(json.dumps({'imported': report, 'skipped': skipped}, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'{len(roster)} characters, {len(report)} outfits, {sum(len(row["actions"]) for row in report)} animation clips; {len(skipped)} rejected candidates')


if __name__ == '__main__':
    main()
