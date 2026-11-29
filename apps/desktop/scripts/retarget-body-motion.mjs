import { Matrix4, Quaternion, Vector3 } from 'three';

const bodyJoints = [
  'Pelvis', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head',
  ...['L', 'R'].flatMap(side => ['Clavicle', 'UpperArm', 'Forearm', 'Hand', 'Thigh', 'Calf', 'Foot', 'Toe0']
    .map(joint => side + ' ' + joint)),
];

function joint(root, label) {
  // Match full names. Jinxi has both Bip001LCalf (leg) and Bip001_L_Calf
  // (deformation helper), which would collide if we discarded punctuation.
  const names = ['Bip001' + label.replaceAll(' ', ''), 'Bip001_' + label.replaceAll(' ', '_'), 'Bip001 ' + label];
  for (const name of names) {
    const object = root.getObjectByName(name);
    if (object && !object.isMesh && object.parent) return object;
  }
  throw new Error('Missing humanoid joint: ' + label);
}

function facingYaw(root) {
  const forward = new Vector3();
  for (const side of ['L', 'R']) {
    forward.add(joint(root, side + ' Toe0').getWorldPosition(new Vector3())
      .sub(joint(root, side + ' Foot').getWorldPosition(new Vector3())));
  }
  if (Math.hypot(forward.x, forward.z) > 1e-4) return Math.atan2(forward.x, forward.z);
  const across = joint(root, 'L UpperArm').getWorldPosition(new Vector3())
    .sub(joint(root, 'R UpperArm').getWorldPosition(new Vector3()));
  if (Math.hypot(across.x, across.z) < 1e-6) throw new Error('Cannot determine the humanoid facing direction');
  return Math.atan2(-across.z, across.x);
}

function segment(root, start, end) {
  return joint(root, end).getWorldPosition(new Vector3()).sub(joint(root, start).getWorldPosition(new Vector3()));
}

function palmBasis(root, side) {
  const index = segment(root, side + ' Hand', side + ' Finger1');
  const pinky = segment(root, side + ' Hand', side + ' Finger4');
  const across = index.clone().sub(pinky).normalize();
  const normal = across.clone().cross(index.add(pinky)).normalize();
  if (normal.lengthSq() < 0.9) throw new Error('Cannot determine palm orientation: ' + side);
  const along = normal.clone().cross(across);
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(across, along, normal));
}

// A donor resting with an already bent elbow must not turn into a straight arm
// on the recipient. Align each visible arm segment and the plane of the palm.
function armCalibration(label, donor, target, alignment) {
  const [side, bone] = label.split(' ');
  if (bone === 'Hand') {
    return alignment.clone().multiply(palmBasis(donor, side)).multiply(palmBasis(target, side).invert());
  }
  const next = bone === 'UpperArm' ? 'Forearm' : bone === 'Forearm' ? 'Hand' : undefined;
  if (!next) return new Quaternion();
  const donorDirection = segment(donor, label, side + ' ' + next).normalize().applyQuaternion(alignment);
  const targetDirection = segment(target, label, side + ' ' + next).normalize();
  return new Quaternion().setFromUnitVectors(targetDirection, donorDirection);
}

/** Offline only. Bind two unposed, Y-up GLB scenes, then sample the donor's
 * evaluated pose into the target before encoding the returned local rotations. */
export function bindBodyRetarget(donorRoot, targetRoot, targetJoints) {
  const alignment = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), facingYaw(targetRoot) - facingYaw(donorRoot));
  const inverseAlignment = alignment.clone().invert();
  const paths = new Map();
  for (const [hash, object] of targetJoints) if (!paths.has(object)) paths.set(object, hash);
  const tracks = bodyJoints.map(label => {
    const source = joint(donorRoot, label);
    const target = joint(targetRoot, label);
    const path = paths.get(target);
    if (path === undefined) throw new Error('Missing target animation path: ' + label);
    const inverseSourceRest = source.getWorldQuaternion(new Quaternion()).normalize().invert();
    const targetRest = target.getWorldQuaternion(new Quaternion()).normalize()
      .premultiply(armCalibration(label, donorRoot, targetRoot, alignment));
    return { label, path, joint: target, source, inverseSourceRest, targetRest };
  });
  const rotation = new Quaternion(), parent = new Quaternion();
  function sample() {
    // Apply parents before children. Root offsets, joint translations and lengths
    // remain those of the target, so the same gesture scales to its proportions.
    for (const track of tracks) {
      track.source.getWorldQuaternion(rotation).normalize().multiply(track.inverseSourceRest);
      rotation.premultiply(alignment).multiply(inverseAlignment).multiply(track.targetRest);
      track.joint.parent.getWorldQuaternion(parent).normalize().invert();
      track.joint.quaternion.copy(parent.multiply(rotation)).normalize();
    }
  }
  return { tracks, sample };
}
