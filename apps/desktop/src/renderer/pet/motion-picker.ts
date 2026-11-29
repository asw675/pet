import type { SourceMotionOption } from '../rendering/adaptive-renderer-host';

export type MotionCategory = 'body' | 'face' | 'borrowed' | 'universal';
type MenuMotion = SourceMotionOption & { label: string };
type MotionGroups = Record<MotionCategory, MenuMotion[]>;

const motionLabels: Readonly<Record<string, string>> = {
  idle: '待机', walk: '走路', run: '跑步', hi: '打招呼', bye: '道别', talk: '说话',
  happy: '开心', curious: '好奇', doubt: '疑惑', scare: '受惊', scared: '受惊',
  think: '思考', lookaround: '环顾', jump: '跳跃', amazed: '惊讶', surprise: '惊讶',
  angry: '生气', sad: '难过', shy: '害羞', secret: '说悄悄话', laugh: '大笑',
  amaze: '惊讶', shakehead: '摇头', struggle: '挣扎',
  hello: '打招呼', wave: '挥手', greet: '问候', nod: '点头', applause: '鼓掌',
  clap: '拍手', dance: '跳舞', salute: '敬礼', stretch: '伸展',
  haixiu: '害羞', jinzhang: '紧张', beishang: '难过', gaoxing: '开心', jingya: '惊讶', shengqi: '生气',
  blink: '眨眼', biyan: '闭眼', zhengyan: '睁眼', common: '平静', smile: '微笑', weixiao: '微笑',
  helpless: '无奈', wunai: '无奈', shame: '难为情', sleep: '睡着', shuijiao: '睡着',
  danxin: '担心', deyi: '得意', jingxi: '惊喜', kaixin: '开心', kaixing: '开心', renzhen: '认真',
  shiluo: '失落', sikao: '思考', xinxu: '心虚', yihuo: '疑惑',
  enjoy: '享受', invite: '邀请', satisfied: '满意', entice: '引诱', expect: '期待',
  heart: '爱心', hug: '拥抱', pray: '祈祷',
  anger: '生气', stare: '注视', excited: '兴奋', shake: '摇动',
};

function motionLabel(name: string): string | undefined {
  if (name.startsWith('face_')) {
    const expression = name.slice(5);
    if (expression.startsWith('xyx_')) {
      const variant = expression.slice(4);
      return '小游戏表情 · ' + (variant === 'victory' ? '胜利' : variant === 'lose' ? '落败' : variant);
    }
    return motionLabels[expression.replace(/[ _]?\d+$/u, '')];
  }
  const speech = /(?:^|_)shuohua_([a-z]+)(?:_|$)/u.exec(name);
  if (speech?.[1] === 'idle') return '说话';
  if (speech?.[1] === 'chuaishou') return '揣手交谈';
  if (speech?.[1] === 'chayao') return '叉腰交谈';
  if (speech?.[1] === 'sikao') return '边思考边说话';
  if (speech?.[1] && motionLabels[speech[1]]) return motionLabels[speech[1]] + '地说话';
  if (name.includes('_jump_loop_')) return '跳跃（循环段）';
  return name.split(/[_\d.]+/u).map(part => motionLabels[part]).find(Boolean);
}

function optionLabel(motion: SourceMotionOption, category: MotionCategory): string {
  if (motion.label) return motion.label;
  const label = motionLabel(motion.name);
  const clipLabel = motion.clipName && motionLabel(motion.clipName);
  if (!label) return clipLabel || (category === 'face' ? '表情' : '动作');
  if (label === '说话' && clipLabel && /交谈|说话/u.test(clipLabel)) return clipLabel;
  return clipLabel && clipLabel !== label ? label + '（' + clipLabel + '）' : label;
}

export function groupMenuMotions(motions: readonly SourceMotionOption[]): MotionGroups {
  const groups: MotionGroups = { body: [], face: [], borrowed: [], universal: [] };
  for (const motion of motions) {
    const category = motion.category ?? (motion.borrowedFrom ? 'borrowed' : motion.name.startsWith('face_') ? 'face' : 'body');
    groups[category].push({ ...motion, label: optionLabel(motion, category) });
  }
  for (const group of Object.values(groups)) {
    const counts = new Map<string, number>();
    const sequence = new Map<string, number>();
    for (const { label } of group) counts.set(label, (counts.get(label) ?? 0) + 1);
    for (const row of group) {
      if (counts.get(row.label) === 1) continue;
      const index = (sequence.get(row.label) ?? 0) + 1;
      sequence.set(row.label, index);
      row.label += ' ' + index;
    }
  }
  return groups;
}

export function categoryOnOpen(groups: MotionGroups, selectedId: string | undefined, previous: MotionCategory): MotionCategory {
  const categories = ['body', 'universal', 'face', 'borrowed'] as const;
  const last = selectedId && categories.find(category => groups[category].some(option => option.id === selectedId));
  if (last) return last;
  if (groups[previous].length) return previous;
  return categories.find(category => groups[category].length) ?? 'body';
}
