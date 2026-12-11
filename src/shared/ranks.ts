/**
 * Ranked 1v1 ranks, from the Elo rating the server keeps (everyone starts at 1000).
 * Shown in the ranked lobby, on the versus screen and after a match.
 */
export interface Rank { name: string; min: number; color: string; icon: string }

export const RANKS: Rank[] = [
  { name: 'ROOKIE', min: 950, color: '#b08d6a', icon: '◇' },
  { name: 'VETERAN', min: 1050, color: '#c9d3dc', icon: '◆' },
  { name: 'PRO', min: 1150, color: '#ffcf4a', icon: '✦' },
  { name: 'MASTER', min: 1275, color: '#5fe3c0', icon: '✸' },
  { name: 'GRANDMASTER', min: 1425, color: '#c084ff', icon: '♛' },
  { name: 'LEGEND', min: 1600, color: '#ff5a5a', icon: '☀' },
];

/** The rank for a rating, the next one, and how far along the way to it (0–1; 1 at the top rank). */
export function rankOf(rating: number) {
  let i = 0;
  while (i + 1 < RANKS.length && rating >= RANKS[i + 1].min) i++;
  const rank = RANKS[i], next = RANKS[i + 1] ?? null;
  const progress = next ? Math.max(0, Math.min(1, (rating - rank.min) / (next.min - rank.min))) : 1;
  return { rank, next, progress, toNext: next ? next.min - rating : 0 };
}
