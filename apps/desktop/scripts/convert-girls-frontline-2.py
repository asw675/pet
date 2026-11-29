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
DOLL = re.compile(r"^c_(\w+?)(?:SSR|SR|R)(\d{2})(\d{2})?$", re.I)
PART = re.compile(r"(?:^|_)(?:arm|head|tentacle|leg|weapon|axe|blade|cannon|flag|shield|"
                  r"plush|led|emitter|accessory|bag|bandaid|shadow|lollipop|suitcase|bracelet|boomerang)(?:_|$)", re.I)
EXTRA_LOD = re.compile(r"_lod(?:m\d+|[1-9]\d*)(?:_|$)", re.I)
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


def model_index(models, actions):
    groups = defaultdict(list)
    parts = defaultdict(list)
    for line in (models / 'models.jsonl').open(encoding='utf-8'):
        row = json.loads(line)
        name, stats = row['container'], row['stats']
        if row['file'].startswith('MeshParts/Characters/') and stats['skins']:
            parts[name.lower()].append((stats['textures'], stats['vertices'], models / row['file']))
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
        groups[key, outfit].append((stats['vertices'], stats['textures'], name, models / row['file']))

    for row in json.loads((actions / 'Playable/index.json').read_text(encoding='utf-8')):
        key, outfit = ('mayling', 'dorm') if row['name'] == 'Mayling' else ('plds-nyto', 'default')
        groups[key, outfit].append((math.inf, math.inf, row['name'], actions / row['file']))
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
    def __init__(self, source, model, document, data, texture_edge, collect_scene=True):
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
        scene = document['scenes'][document.get('scene', 0)]
        alternatives = {child for node in self.nodes for child in node.get('extensions', {}).get('MSFT_lod', {}).get('ids', [])}
        hidden = alternatives | {i for i, node in enumerate(self.nodes) if EXTRA_LOD.search(node.get('name', '')) and 'mesh' in node}
        roots = [i for i in scene['nodes'] if i not in hidden]
        visible = set()

        def walk(i):
            if i not in visible and i not in hidden:
                visible.add(i)
                for child in self.nodes[i].get('children', []):
                    walk(child)

        for i in roots:
            walk(i)
        for i in tuple(visible):
            node = self.nodes[i]
            if 'skin' not in node:
                continue
            skin = document['skins'][node['skin']]
            dependencies = skin['joints'] + ([skin['skeleton']] if 'skeleton' in skin else [])
            for index in dependencies:
                while index not in visible:
                    visible.add(index)
                    if index not in self.parents:
                        roots.append(index)
                        break
                    index = self.parents[index]
        self.visible, self.hidden = visible, hidden
        self.output['scenes'][0]['nodes'] = [self.copy('nodes', i) for i in dict.fromkeys(roots)]
        self.check_geometry()

    def check_geometry(self):
        if not self.output.get('meshes') or not self.output.get('images'):
            raise ValueError('No textured mesh in visible scene')
        if len(self.output['nodes']) > 1024 or len(self.output.get('skins', [])) > 32 or len(self.output['textures']) > 24:
            raise ValueError('Model exceeds runtime resource limits')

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
                if (prefix in prefixes or DOLL.fullmatch(re.sub(r'_(?:slg|dorm)$', '', prefix, flags=re.I))
                        or re.fullmatch(r'c_[a-z0-9]+dorm(?:_slg)?', prefix)):
                    found[prefix].append(row)
    return found, avatars


def prefix_for(name):
    return re.sub(r'_?(?:nobag|skin)$', '', name.removesuffix('Avatar'), flags=re.I).rstrip('_').lower()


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
    roots = {i: paths for i, paths in roots.items() if i in model.visible and len(paths) >= 4}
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
    args = parser.parse_args()
    models, actions = args.models.resolve(), args.actions.resolve()
    sys.path.insert(0, str(args.binder.resolve()))
    import bind_action_to_glb as binder

    groups, parts = model_index(models, actions)
    textures = texture_index(models)
    prefixes = {prefix_for(item[2]) for candidates in groups.values() for item in candidates}
    clips, avatars = action_index(actions, prefixes)
    roster, report, skipped = {}, [], []
    for key, outfit in sorted(groups.keys() | avatars.keys(), key=lambda item: (item[0], item[1] != 'default', item[1])):
        character = 'gf2-' + key
        models_to_try = [(name, path) for _, _, name, path in sorted(groups.get((key, outfit), []), reverse=True)]
        avatars_to_try = [(row['Name'], row) for row in avatars.get((key, outfit), [])]
        for name, source in models_to_try + avatars_to_try:
            try:
                if isinstance(source, Path):
                    document, data = binder.glb_parts(source)
                    model = Model(source, models, document, data, args.texture_edge)
                else:
                    model = assembled_avatar(models, actions, parts, textures, binder, source, args.texture_edge)
                    document = model.document
                for animation in document.get('animations', []):
                    tracks = ((channel['target'].get('node'), channel['target']['path'],
                               model.values(animation['samplers'][channel['sampler']]['input']).reshape(-1),
                               model.values(animation['samplers'][channel['sampler']]['output']))
                              for channel in animation['channels'])
                    model.bake(animation['name'], tracks)
                if not document.get('animations'):
                    prefix = prefix_for(name)
                    candidates = clips.get(prefix, [])
                    if prefix.endswith('_slg'):
                        candidates = candidates + clips.get(prefix.removesuffix('_slg'), [])
                    archived_actions(model, binder, candidates, actions, args.max_actions)
                destination = args.library / character / outfit / 'model.glb'
                model.write(destination)
                titles = [clip['name'] for clip in model.output.get('animations', [])]
                item = roster.setdefault(character, {'characterId': character, 'displayName': DISPLAY_NAMES.get(
                    key, re.sub(r'^[cC]_', '', DOLL.fullmatch(SKIN.sub('', name.removesuffix('Avatar')))[1]
                                if DOLL.fullmatch(SKIN.sub('', name.removesuffix('Avatar')))
                                else SKIN.sub('', name.removesuffix('Avatar'))).replace('_', ' ')), 'outfits': []})
                label = {'default': '少前 2 · 默认外观', 'dorm': '少前 2 · 宿舍', 'dorm-no-bag': '少前 2 · 宿舍（无背包）'}.get(
                    outfit, '少前 2 · 外观 ' + outfit.removeprefix('outfit-'))
                item['outfits'].append([outfit, label])
                report.append({'characterId': character, 'outfitId': outfit,
                               'source': source.name if isinstance(source, Path) else source['Archive'] + '::' + source['Entry'],
                               'bytes': destination.stat().st_size, 'actions': titles})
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
