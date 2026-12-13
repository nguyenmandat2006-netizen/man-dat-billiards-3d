export const catalog = {
  cue: { name: 'Gậy cơ', choices: [{ name: 'Gỗ phong', color: '#c29862' }, { name: 'Gỗ mun', color: '#3c4040' }, { name: 'Hổ phách', color: '#cf7d37' }] },
  glove: { name: 'Găng tay', choices: [{ name: 'Tay trần', color: '#a86e50' }, { name: 'Than chì', color: '#303437' }, { name: 'Xanh đêm', color: '#2c526e' }] },
  cabinet: { name: 'Thành bàn', choices: [{ name: 'Gỗ nguyên bản', color: '#ffffff' }, { name: 'Óc chó sẫm', color: '#9c8270' }, { name: 'Graphite', color: '#687481' }] },
  cloth: { name: 'Vải bàn', choices: [{ name: 'Theo chế độ', color: '#288069' }, { name: 'Xanh thi đấu', color: '#26668f' }, { name: 'Xanh rừng', color: '#25694b' }] },
  balls: { name: 'Bề mặt bi', choices: [{ name: 'Bóng cổ điển', color: '#ede5cf' }, { name: 'Satin', color: '#a8aaab' }, { name: 'Bóng gương', color: '#f4fbff' }] },
  room: { name: 'Phòng bida', choices: [{ name: 'Xanh đêm', color: '#141b1c' }, { name: 'Hổ phách', color: '#312522' }, { name: 'Đá xanh', color: '#1b2734' }] },
} as const;

export type Appearance = Record<keyof typeof catalog, number>;
export const original: Appearance = { cue: 0, glove: 0, cabinet: 0, cloth: 0, balls: 0, room: 0 };

export function appearanceFrom(value: Partial<Appearance>): Appearance {
  const appearance = { ...original };
  for (const key of Object.keys(catalog) as (keyof Appearance)[]) {
    const pick = value[key];
    if (pick !== undefined && Number.isInteger(pick) && catalog[key].choices[pick]) appearance[key] = pick;
  }
  return appearance;
}
