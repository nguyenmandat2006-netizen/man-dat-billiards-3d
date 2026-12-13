export const poolColors = [
  '#f3ecda', '#f5c928', '#2457b7', '#d72a31', '#7441a5',
  '#ed6d21', '#103d2c', '#661d34', '#18191c',
] as const;

export const stripeCream = '#f6f0e5';
export const caromColors = ['#f3ecda', '#c2222d', '#edb829'] as const;

export function ballColor(id: number, pool: boolean) {
  return pool ? poolColors[id > 8 ? id - 8 : id] : caromColors[id];
}
