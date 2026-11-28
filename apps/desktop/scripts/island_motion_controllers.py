"""Resolve island model and clip identities through the shipped Unity controllers."""

from collections import defaultdict
import json
import re


MODEL = re.compile(r"(?:^|/)pre_char_(\d+)_(\d+)$")
LAYER = re.compile(r"_(Upper|Lower|UpCloth|LowCloth)(?=-|$)", re.I)
PHASE = re.compile(r"-(start|loop|end)$", re.I)
DESKTOP_ACTION = re.compile(
    r"^\d+_\d+_(?:idel|idle|walk|run|hi|bye|talk|happy|curious|doubt|scare|think|lookaround|"
    r"clap|dance|salute|stretch|shy|surprise|amaze|wave|nod|shakehead|jump(?:_loop)?|laugh|struggle)"
    r"(?:_\d+)?$", re.I
)


def configured_outfits(source, identities, library):
    text = (source / "Lua/sharecfg/island_unit_character.lua").read_text(encoding="utf-8-sig")
    by_family = defaultdict(set)
    for body in re.split(r"pg\.base\.island_unit_character\[\d+\]\s*=\s*\{", text)[1:]:
        model = re.search(r'\bmodel\s*=\s*"([^"]+)"', body)
        animator = re.search(r'\banimator\s*=\s*"([^"]+)"', body)
        match = MODEL.search(model[1]) if model else None
        if not match or not animator or match[1] not in identities["island"]:
            continue
        identity = identities["island"][match[1]]
        key = identity["characterId"] + "/island-" + identity.get("variant", match[2])
        if (library / key / "model.glb").is_file():
            by_family[animator[1]].add(key)
    return by_family


def bound_groups(archive, controller, clips, sources):
    data = json.loads(archive.read(controller["file"]))["data"]
    externals = sources[controller["serial"]]["externals"]
    grouped = defaultdict(lambda: defaultdict(dict))
    conflicts = set()
    for pointer in data["m_AnimationClips"]:
        file_id = pointer["m_FileID"]
        cab = externals[file_id - 1].rsplit("/", 1)[-1] if file_id else controller["cab"]
        clip = clips.get((cab, str(pointer["m_PathID"])))
        if not clip:
            continue
        name = clip["name"]
        layer = LAYER.search(name)
        phase = PHASE.search(name)
        stem = PHASE.sub("", LAYER.sub("", name))
        if not DESKTOP_ACTION.fullmatch(stem):
            continue
        stem = stem.lower().replace("_idel_", "_idle_")
        segment = grouped[stem][phase[1].lower() if phase else "single"]
        channel = layer[1].lower() if layer else "body"
        if channel in segment and segment[channel]["file"] != clip["file"]:
            conflicts.add(stem)
        segment[channel] = clip
    return {name: {phase: list(layers.values()) for phase, layers in phases.items()}
            for name, phases in grouped.items() if name not in conflicts}


def export_island_controllers(archive, source, identities, library, target, model_paths, export_pack):
    with archive.open("objects.jsonl") as stream:
        rows = [json.loads(line) for line in stream]
    sources = json.loads(archive.read("sources.json"))
    clips = {(row["cab"], row["id"]): row for row in rows if row["kind"] == "AnimationClip"}
    controllers = {row["bundle"]: row for row in rows if row["kind"] == "AnimatorController"
                   and row["bundle"].endswith("/" + row["name"])}
    registry = {}
    for bundle, outfits in sorted(configured_outfits(source, identities, library).items()):
        if bundle not in controllers:
            continue
        controller = controllers[bundle]
        groups = bound_groups(archive, controller, clips, sources)
        if not groups:
            continue
        family = controller["name"].removeprefix("ani_role_")
        if not re.fullmatch(r"[a-z0-9_]+", family):
            raise ValueError(f"Invalid animation controller name: {family}")
        family = "island-" + family.replace("_", "-")
        paths = set.union(*(model_paths(library / outfit / "model.glb") for outfit in outfits))
        export_pack(archive, groups, paths, target / (family + ".motion"))
        for outfit in outfits:
            if outfit in registry and registry[outfit] != family:
                raise ValueError(f"Conflicting controllers for {outfit}")
            registry[outfit] = family
    if not registry:
        raise ValueError("No island outfits could be mapped to their animation controllers")
    (target / "island-controllers.json").write_text(
        json.dumps(registry, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
