"""Resolve dorm outfit body and face clips through Unity prefabs and animator layers."""

from collections import defaultdict
import json
import re


PHASE = re.compile(r"[_-](start|loop|end)$", re.I)


def pointer(owner, reference, sources):
    file_id = reference["m_FileID"]
    cab = sources[owner["serial"]]["externals"][file_id - 1].rsplit("/", 1)[-1] if file_id else owner["cab"]
    return cab, str(reference["m_PathID"])


def clip_groups(archive, owner, objects, sources, body_pattern):
    def resolve(row, reference):
        return objects.get(pointer(row, reference, sources))

    data = json.loads(archive.read(owner["file"]))["data"]
    replacements = {}
    if owner["kind"] == "AnimatorOverrideController":
        replacements = {pointer(owner, pair["m_OriginalClip"], sources): resolve(owner, pair["m_OverrideClip"])
                        for pair in data["m_Clips"] if pair["m_OverrideClip"]["m_PathID"]}
        owner = resolve(owner, data["m_Controller"])
        if not owner or owner["kind"] != "AnimatorController":
            return {}
        data = json.loads(archive.read(owner["file"]))["data"]
    controller = data["m_Controller"]
    names = dict(data["m_TOS"])
    groups = defaultdict(dict)
    conflicts = set()
    for entry in controller["m_LayerArray"]:
        layer = entry["data"]
        label = names.get(layer["m_Binding"])
        face_layer = label in {"Face", "Face Base"}
        if not face_layer and label != "Base Layer":
            continue
        machine = controller["m_StateMachineArray"][layer["m_StateMachineIndex"]]["data"]
        for state_index, item in enumerate(machine["m_StateConstantArray"]):
            state = item["data"]
            trees = state["m_BlendTreeConstantArray"]
            if len(trees) != 1 or len(trees[0]["data"]["m_NodeArray"]) != 1:
                continue
            node = trees[0]["data"]["m_NodeArray"][0]["data"]
            index = node["m_ClipID"]
            if index >= len(data["m_AnimationClips"]):
                continue
            ref = pointer(owner, data["m_AnimationClips"][index], sources)
            base = objects.get(ref)
            clip = replacements.get(ref, base)
            if not base or not clip or clip["kind"] != "AnimationClip":
                continue
            name = base["name"].casefold()
            if face_layer:
                if not names.get(state["m_NameID"], "").casefold().startswith("face_") or not name.startswith("face_"):
                    continue
            elif state_index != machine["m_DefaultState"] and not body_pattern.fullmatch(PHASE.sub("", name)):
                continue
            group = PHASE.sub("", name)
            match = PHASE.search(name)
            segment = match[1] if match else "single"
            prior = groups[group].get(segment)
            if prior and prior[0]["file"] != clip["file"]:
                conflicts.add(group)
            groups[group][segment] = [clip]
    result = {}
    for name, phases in groups.items():
        if name in conflicts:
            continue
        # Group the original state's phases before substituting outfit clips.
        # Aegir's bunny talk starts with two stare clips, then its own talk end.
        names = [row["name"].casefold() for rows in phases.values() for row in rows]
        key = "bunny_" + name if not name.startswith("bunny_") and all(n.startswith("bunny_") for n in names) else name
        if key in result and result[key] != phases:
            raise ValueError(f"Conflicting dorm states for {key}")
        result[key] = phases
    return result


def export_dorm_controllers(archive, identities, library, target, bindings, body_pattern, write_pack):
    with archive.open("objects.jsonl") as stream:
        rows = [json.loads(line) for line in stream]
    objects = {(r["cab"], r["id"]): r for r in rows
               if r["kind"] in {"AnimationClip", "AnimatorController", "AnimatorOverrideController"}}
    sources = json.loads(archive.read("sources.json"))
    registry = {}
    for folder, character in identities["dorm"].items():
        directory = f"dorm3d/character/{folder}/prefabs/"
        models = {}
        by_avatar = defaultdict(set)
        for row in rows:
            if row["kind"] != "Animator" or not row["bundle"].startswith(directory):
                continue
            data = json.loads(archive.read(row["file"]))["data"]
            controller = pointer(row, data["m_Controller"], sources)
            avatar = pointer(row, data["m_Avatar"], sources)
            models[row["bundle"]] = (controller, avatar)
            if controller in objects and data["m_Avatar"]["m_PathID"]:
                by_avatar[avatar].add(controller)
        by_controller = defaultdict(list)
        for key, _, prefab in character["outfits"]:
            model = models.get(directory + prefab)
            if not model:
                continue
            controller, avatar = model
            # Some exported model-only prefabs have an unassigned controller.
            # Use a gameplay wrapper only when its exact Avatar asset uniquely
            # identifies the controller in this character's shipped prefabs.
            if controller not in objects:
                matches = by_avatar[avatar]
                if len(matches) != 1:
                    continue
                controller = next(iter(matches))
            by_controller[controller].append(key)
        for controller, keys in by_controller.items():
            character_id = character["characterId"]
            family = f"{character_id}-dorm" + ("" if "noshoes" in keys else "-" + keys[0])
            outfits = [f"{character_id}/dorm-{key}" for key in keys]
            models_in_pack = [bindings[library / outfit / "model.glb"] for outfit in outfits]
            paths = set.union(*(item[0] for item in models_in_pack))
            targets = set.union(*(item[2] for item in models_in_pack))
            groups = clip_groups(archive, objects[controller], objects, sources, body_pattern)
            if not groups:
                continue
            write_pack(archive, groups, paths, target / (family + ".motion"), face_targets=targets)
            registry.update(dict.fromkeys(outfits, family))
    if not registry:
        raise ValueError("No dorm outfits could be mapped to their animation controllers")
    (target / "dorm-controllers.json").write_text(
        json.dumps(registry, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
