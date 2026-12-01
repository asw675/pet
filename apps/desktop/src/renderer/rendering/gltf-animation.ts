import { Box3, Euler, Group, Mesh, Object3D, Quaternion, Vector3 } from 'three';

export interface GltfAnimationFrame {
  readonly seconds: number;
  readonly dt: number;
  readonly lookX: number;
  readonly lookY: number;
  readonly mouth: number;
  readonly base: string;
  readonly still: boolean;
  readonly action?: { readonly name: string; readonly progress: number };
  readonly expression?: { readonly name: string; readonly progress: number };
}

export interface GltfAvatar {
  readonly avatar: Group;
  readonly width: number;
  readonly height: number;
  readonly gestures: ReadonlySet<string>;
  readonly expressions: ReadonlySet<string>;
  animate(frame: GltfAnimationFrame): void;
  footFloor(): number | undefined;
  idleFits(): boolean;
}

interface RestJoint {
  readonly node: Object3D;
  readonly rotation: Quaternion;
  readonly parentRotation: Quaternion;
  readonly inverseParentRotation: Quaternion;
}

interface Morph { mesh: Mesh; index: number; rest: number }

const key = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/gu, '');
const bones = {
  head: 'Head', neck: 'Neck', spine: 'Spine1',
  leftShoulder: 'L UpperArm', rightShoulder: 'R UpperArm',
  leftElbow: 'L Forearm', rightElbow: 'R Forearm',
  rightHand: 'R Hand',
  leftThigh: 'L Thigh', rightThigh: 'R Thigh',
  leftCalf: 'L Calf', rightCalf: 'R Calf',
} as const;
const alternativeJoints: Partial<Record<string, readonly string[]>> = {
  Head: ['MidHeadA01', 'LeftGeneralHeadA01'],
  Neck: ['MidNeckA01', 'LeftGeneralNeckA01'],
  Spine1: ['Spine', 'MidSpineA02', 'MidSpineA01', 'LeftGeneralSpineA01'],
};
const girlsFrontlineJoints: Readonly<Record<string, string>> = {
  Head: 'Head_M', Neck: 'Neck_M', Spine1: 'Spine1_M',
  'L UpperArm': 'Shoulder_L', 'R UpperArm': 'Shoulder_R', 'L Forearm': 'Elbow_L', 'R Forearm': 'Elbow_R',
  'R Hand': 'Wrist_R', 'L Thigh': 'Hip_L', 'R Thigh': 'Hip_R', 'L Calf': 'Knee_L', 'R Calf': 'Knee_R',
  'L Toe0': 'Toes_L', 'R Toe0': 'Toes_R', 'L Foot': 'Ankle_L', 'R Foot': 'Ankle_R',
};

function armDrop(shoulder: Object3D | undefined, elbow: Object3D | undefined): number {
  if (!shoulder || !elbow) return 0;
  const arm = elbow.getWorldPosition(new Vector3()).sub(shoulder.getWorldPosition(new Vector3()));
  return Math.max(0, 1.12 - Math.atan2(-arm.y, Math.hypot(arm.x, arm.z)));
}

/** Uses named rig joints when available, with avatar-wide motion for unrigged exports. */
export function prepareGltfAvatar(model: Group, { idleDetails = false, girlsFrontline2 = false } = {}): GltfAvatar {
  const avatar = new Group();
  const pivot = new Group();
  const oriented = new Group();
  avatar.add(pivot);
  pivot.add(oriented);
  oriented.add(model);
  const nodes = new Map<string, Object3D>();
  const morphs = new Map<string, Morph[]>();
  model.traverse(node => {
    const name = key(node.name);
    if (name && !nodes.has(name)) nodes.set(name, node);
    if (!(node instanceof Mesh) || !node.morphTargetDictionary || !node.morphTargetInfluences) return;
    for (const [name, index] of Object.entries(node.morphTargetDictionary)) {
      const normalized = key(name);
      const list = morphs.get(normalized) ?? [];
      list.push({ mesh: node, index, rest: node.morphTargetInfluences[index] ?? 0 });
      morphs.set(normalized, list);
    }
  });
  const node = (name: string) => {
    for (const label of ['Bip001 ' + name, 'Bip01 ' + name, name, ...(alternativeJoints[name] ?? [])]) {
      const match = nodes.get(key(label));
      if (match && !(match instanceof Mesh)) return match;
    }
    const alias = girlsFrontline2 && girlsFrontlineJoints[name];
    const match = alias ? nodes.get(key(alias)) : undefined;
    if (match && !(match instanceof Mesh)) return match;
    return undefined;
  };
  const worldPoint = (name: string) => node(name)?.getWorldPosition(new Vector3());
  const forward = new Vector3();
  avatar.updateMatrixWorld(true);
  for (const side of ['L', 'R']) {
    const toe = worldPoint(side + ' Toe0'), foot = worldPoint(side + ' Foot');
    if (toe && foot) forward.add(toe.sub(foot));
  }
  if (Math.hypot(forward.x, forward.z) > 1e-4) oriented.rotation.y = -Math.atan2(forward.x, forward.z);
  avatar.updateMatrixWorld(true);
  const leftDrop = armDrop(node(bones.leftShoulder), node(bones.leftElbow));
  const rightDrop = armDrop(node(bones.rightShoulder), node(bones.rightElbow));
  function restJoint(object: Object3D): RestJoint {
    const parentRotation = object.parent?.getWorldQuaternion(new Quaternion()) ?? new Quaternion();
    return { node: object, rotation: object.quaternion.clone(),
      parentRotation, inverseParentRotation: parentRotation.clone().invert() };
  }
  const joints = Object.fromEntries(Object.entries(bones).map(([name, label]) => {
    const object = node(label);
    return [name, object && restJoint(object)];
  })) as Record<keyof typeof bones, RestJoint | undefined>;
  // Only turn the attachment at the top of each chain. Its children and the
  // skinned vertices follow naturally without accumulating rotations down the strand.
  const looseJoints: { joint: RestJoint; amplitude: number; phase: number }[] = [];
  if (idleDetails) {
    for (const object of nodes.values()) {
      const match = /^Bone_(Hair|Skirt)\d+_[LMR]$/u.exec(object.name);
      if (!match || object.parent?.name.startsWith('Bone_' + match[1])) continue;
      const side = object.name.endsWith('_R') ? 1 : object.name.endsWith('_L') ? -1 : 0;
      looseJoints.push({ joint: restJoint(object), amplitude: match[1] === 'Hair' ? 0.050 : 0.027, phase: side * 0.43 });
    }
  }
  const rotation = new Quaternion(), angles = new Euler(0, 0, 0, 'YXZ');
  function turn(joint: RestJoint | undefined, pitch: number, yaw: number, roll: number): void {
    if (!joint) return;
    rotation.setFromEuler(angles.set(pitch, yaw, roll, 'YXZ'));
    joint.node.quaternion.copy(joint.inverseParentRotation).multiply(rotation)
      .multiply(joint.parentRotation).multiply(joint.rotation);
  }

  const pupils = ['mesh_pupil_l', 'mesh_pupil_r'].flatMap(name => {
    const pupil = nodes.get(key(name));
    if (!pupil?.parent) return [];
    return [{ pupil, start: pupil.position.clone(), inverse: pupil.parent.getWorldQuaternion(new Quaternion()).invert() }];
  });
  const eyeDelta = new Vector3();
  const morph = (name: string) => morphs.get(key(name)) ?? [];
  const blink = [morph('eye_l_blink'), morph('eye_r_blink')];
  const closedEyes = [...morph('eye_blink'), ...(blink.some(set => set.length)
    ? blink.flat() : [...morph('eye_l_close'), ...morph('eye_r_close')])];
  const wink = morph('eye_wink'), surprise = morph('face_surprise');
  const mouthOpen = [...morph('mouth_a'), ...morph('mouth_m_open')];
  const smile = [...morph('mouth_smile'), ...morph('mouth_m_happy')];
  const pupilLeft = morph('pupil_left'), pupilRight = morph('pupil_right');
  const pupilUp = morph('pupil_up'), pupilDown = morph('pupil_down');
  const expressions = new Set([
    ...(closedEyes.length ? ['eye_blink'] : []), ...(wink.length ? ['eye_wink'] : []),
    ...(surprise.length ? ['face_surprise'] : []), ...(mouthOpen.length ? ['mouth_a'] : []),
    ...(smile.length ? ['mouth_smile'] : []),
  ]);
  const gestures = new Set<string>();
  if (joints.head) for (const name of ['nod', 'look-around', 'head-shake', 'tilt']) gestures.add(name);
  if (joints.spine) for (const name of ['bow', 'lean']) gestures.add(name);
  if (joints.rightShoulder && joints.rightElbow) for (const name of ['wave', 'salute']) gestures.add(name);
  if (joints.leftShoulder && joints.rightShoulder) for (const name of ['wake', 'shrug', 'cheer']) gestures.add(name);
  if (joints.leftThigh && joints.rightThigh) gestures.add('walk');
  function weight(items: readonly Morph[], value: number): void {
    for (const { mesh, index, rest } of items) {
      mesh.morphTargetInfluences![index] = rest + (1 - rest) * Math.max(0, Math.min(1, value));
    }
  }

  let walking = 0, dragging = 0, sleeping = 0, cheerful = 0, idleInterest = 0;
  let height = 0;
  function animate(frame: GltfAnimationFrame): void {
    const { seconds, base, still, action, expression } = frame;
    const blend = still ? 1 : 1 - Math.exp(-9 * frame.dt);
    walking += ((base === 'walk' && !still ? 1 : 0) - walking) * blend;
    dragging += ((base === 'drag' && !still ? 1 : 0) - dragging) * blend;
    sleeping += ((base === 'sleep' ? 1 : 0) - sleeping) * blend;
    cheerful += ((base === 'happy' || base === 'celebrate' ? 1 : 0) - cheerful) * blend;
    const t = still ? 0 : seconds;
    const lively = still ? 0 : 1 - sleeping * 0.75;
    const lookX = frame.lookX * lively, lookY = frame.lookY * lively;
    const breathe = Math.sin(t * 2.3) * lively;
    const freeToLook = (idleDetails || morphs.has(key('eye_blink'))) && !still && base === 'idle' && !action;
    idleInterest += ((freeToLook ? 1 - Math.max(Math.abs(lookX), Math.abs(lookY)) : 0) - idleInterest) * blend;
    const idleGlance = idleInterest * (0.15 * Math.sin(t * 0.85) + 0.07 * Math.sin(t * 1.43));
    const stride = Math.sin(t * 10.5) * walking;
    const tap = action && !still ? Math.sin(Math.PI * action.progress) : 0;
    const headTap = action?.name === 'tap.head' ? tap : 0;
    const bodyTap = action?.name === 'tap.body' ? tap : 0;
    const stretch = action?.name === 'wake' ? tap : 0;
    const progress = still ? 0 : Math.max(0, Math.min(1, action?.progress ?? 0));
    const reach = Math.min(1, progress / 0.24, (1 - progress) / 0.26);
    const hold = reach * reach * (3 - 2 * reach);
    const wave = action?.name === 'wave' ? hold : 0;
    const flick = wave * Math.sin(progress * Math.PI * 6);
    const bow = action?.name === 'bow' ? hold : 0;
    const nod = action?.name === 'nod' ? 0.5 - 0.5 * Math.cos(progress * Math.PI * 4) : 0;
    const scan = action?.name === 'look-around' ? Math.sin(progress * Math.PI * 2) * hold : 0;
    const shake = action?.name === 'head-shake' ? Math.sin(progress * Math.PI * 5) * hold : 0;
    const tilt = action?.name === 'tilt' ? hold : 0;
    const shrug = action?.name === 'shrug' ? hold : 0;
    const cheer = action?.name === 'cheer' ? hold : 0;
    const lean = action?.name === 'lean' ? hold : 0;
    const salute = action?.name === 'salute' ? hold : 0;
    const hop = cheerful * (0.5 + 0.5 * Math.sin(t * 8)) * lively;
    const bite = base === 'eat' ? (0.5 + 0.5 * Math.sin(t * 15)) * lively : 0;

    pivot.position.y = height * (0.007 * breathe + 0.033 * Math.abs(stride) + 0.047 * bodyTap + 0.014 * hop
      + 0.021 * stretch + 0.033 * cheer * Math.abs(Math.sin(progress * Math.PI * 4)));
    const wholeBodyLook = !joints.head && !joints.spine;
    pivot.rotation.set(-0.09 * dragging + 0.07 * sleeping + (wholeBodyLook ? -0.05 * lookY : 0),
      0.42 * walking + 0.13 * bodyTap + 0.32 * lean + (wholeBodyLook ? 0.11 * lookX : 0),
      -0.09 * sleeping + 0.16 * dragging + 0.065 * stride + 0.022 * breathe - (!joints.head ? 0.07 * headTap : 0) - 0.13 * lean);
    turn(joints.spine, -0.022 * breathe + 0.08 * sleeping - 0.085 * bodyTap - 0.15 * stretch + 0.80 * bow,
      -0.09 * stride + 0.065 * lookX + 0.18 * scan + 0.25 * idleGlance,
      0.028 * breathe + 0.10 * dragging - 0.10 * lean);
    turn(joints.neck, -0.048 * lookY + 0.075 * sleeping + 0.09 * nod, 0.09 * lookX + 0.11 * scan, -0.07 * headTap);
    turn(joints.head, -0.15 * lookY + 0.16 * headTap + 0.14 * sleeping + 0.11 * bite - 0.18 * stretch + 0.18 * bow + 0.36 * nod,
      0.35 * lookX + 0.065 * breathe + idleGlance + 0.46 * scan + 0.46 * shake - 0.29 * lean,
      -0.19 * headTap + 0.05 * breathe - 0.11 * sleeping + 0.11 * wave + 0.26 * tilt - 0.16 * shrug);
    turn(joints.leftShoulder, -0.30 * stride - 0.17 * bodyTap, 0.035 * dragging,
      -leftDrop + 0.13 * dragging + 0.27 * bodyTap - 0.025 * breathe + 0.47 * stretch + 0.38 * shrug + 2.0 * cheer);
    turn(joints.rightShoulder, 0.30 * stride - 0.15 * bodyTap - 0.19 * wave - 0.34 * salute, -0.035 * dragging + 0.15 * wave,
      rightDrop - 0.13 * dragging - 0.22 * bodyTap - 0.025 * breathe - 0.47 * stretch - 0.98 * wave - 0.38 * shrug - 2.0 * cheer - 1.07 * salute);
    turn(joints.leftElbow, -0.095 - 0.28 * bodyTap - 0.13 * Math.max(0, stride) - 0.88 * shrug, 0, 0.19 * cheer);
    turn(joints.rightElbow, -0.095 - 0.26 * bodyTap + 0.13 * Math.min(0, stride) - 0.88 * shrug,
      0.35 * salute, -1.78 * wave + 0.21 * flick - 0.19 * cheer - 1.84 * salute);
    turn(joints.rightHand, -0.11 * wave, 0.33 * wave, -0.08 * wave + 0.44 * flick - 0.19 * salute);
    turn(joints.leftThigh, 0.39 * stride - 0.11 * dragging, 0, 0.055 * dragging);
    turn(joints.rightThigh, -0.39 * stride - 0.07 * dragging, 0, -0.055 * dragging);
    turn(joints.leftCalf, 0.58 * Math.max(0, -stride) + 0.13 * dragging + 0.08 * sleeping, 0, 0);
    turn(joints.rightCalf, 0.58 * Math.max(0, stride) + 0.20 * dragging + 0.08 * sleeping, 0, 0);

    for (const { joint, amplitude, phase } of looseJoints) {
      const sway = Math.sin(t * 1.70 + phase) + 0.35 * Math.sin(t * 2.61 - phase);
      turn(joint, amplitude * Math.sin(t * 1.32 + phase) * lively, 0, amplitude * sway * lively);
    }

    const strength = expression && !still ? Math.sin(Math.PI * expression.progress) : 0;
    const eyeExpression = expression?.name === 'face-wink' || expression?.name === 'face-surprise';
    const blinkCycle = still || eyeExpression ? 0 : Math.max(0, 1 - Math.abs(t % 4.1 - 3.78) / 0.105);
    weight(closedEyes, Math.max(blinkCycle, sleeping, 0.75 * headTap, expression?.name === 'face-blink' ? strength : 0));
    weight(wink, expression?.name === 'face-wink' ? strength : 0);
    weight(surprise, expression?.name === 'face-surprise' ? strength : 0);
    weight(mouthOpen, still ? 0 : Math.max(frame.mouth * 0.81, 0.25 * bodyTap, 0.35 * bite, 0.63 * stretch,
      base === 'talk' ? (0.12 + 0.28 * Math.abs(Math.sin(t * 13))) : 0,
      expression?.name === 'face-mouth' ? strength : expression?.name === 'face-surprise' ? strength * .46 : 0));
    weight(smile, Math.max((0.35 * cheerful + 0.58 * headTap + 0.45 * bodyTap + 0.35 * wave + .45 * cheer) * lively,
      expression?.name === 'face-smile' ? strength : 0));
    weight(pupilLeft, Math.max(0, -lookX) * 0.75);
    weight(pupilRight, Math.max(0, lookX) * 0.75);
    weight(pupilUp, Math.max(0, lookY) * 0.66);
    weight(pupilDown, Math.max(0, -lookY) * 0.66);
    for (const { pupil, start, inverse } of pupils) {
      pupil.position.copy(start).add(eyeDelta.set(lookX * 0.008, lookY * 0.005, 0).applyQuaternion(inverse));
      pupil.visible = sleeping + blinkCycle + 0.75 * headTap < 0.8;
    }
  }

  animate({ seconds: 0, dt: 0, lookX: 0, lookY: 0, mouth: 0, base: 'idle', still: true });
  avatar.updateMatrixWorld(true);
  const bounds = new Box3().setFromObject(oriented, true);
  const size = bounds.getSize(new Vector3()), center = bounds.getCenter(new Vector3());
  if (![size.x, size.y, size.z, center.x, center.y, center.z].every(Number.isFinite)
    || size.x <= 0 || size.y <= 0 || size.z < 0 || size.length() > 1e4) throw new Error('Invalid GLB model bounds');
  height = size.y;
  const footPoints = girlsFrontline2 ? ['L Toe0', 'R Toe0', 'L Foot', 'R Foot']
    .map(name => node(name)).filter((joint): joint is Object3D => joint !== undefined) : [];
  const point = new Vector3();
  const lowestFoot = () => Math.min(...footPoints.map(joint => joint.getWorldPosition(point).y));
  const soleOffset = lowestFoot() - bounds.min.y;
  const posedBounds = new Box3();
  // Translate in stage coordinates outside the rotated source so the bottom of the model is the pivot.
  oriented.position.set(-center.x, -bounds.min.y, -center.z);
  return {
    avatar, width: size.x, height: size.y, gestures, expressions, animate,
    footFloor: () => footPoints.length && soleOffset >= -0.03 * height && soleOffset < 0.16 * height
      ? lowestFoot() - Math.max(0, soleOffset) * avatar.scale.y : undefined,
    idleFits: () => {
      avatar.updateMatrixWorld(true);
      posedBounds.setFromObject(oriented, true);
      return posedBounds.min.y >= -0.075 * height && posedBounds.max.y <= 1.12 * height
        && Math.max(-posedBounds.min.x, posedBounds.max.x) <= 0.77 * size.x;
    },
  };
}
