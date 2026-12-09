/**
 * Which drivers are free and what the others cost. Shared by the server (the price it charges, the
 * one source of truth) and the game (locks and price tags). Prices are in minor units (kobo).
 *
 * Tiers follow how strong a driver's kit is:
 *  STARTER   — free for everyone, signed in or not.
 *  ELITE     — a stat at 5 or an attack that hits several cars / lands from far away.
 *  LEGENDARY — kits that swing races on their own: Rage (unstoppable, 3× rams), Phase Jump (skip 45 m
 *              of track) and Solar Flare (stuns everyone ahead), each with 5s in their stat lines.
 * Unlocking is a one-time payment per account, and needs an account.
 */
export type Tier = 'starter' | 'elite' | 'legendary';
export const CURRENCY = 'NGN';
export const TIER_PRICE: Record<Tier, number> = { starter: 0, elite: 50000, legendary: 100000 }; // ₦500 · ₦1,000
export const TIER_NAME: Record<Tier, string> = { starter: 'STARTER', elite: 'ELITE', legendary: 'LEGENDARY' };

export const HERO_TIER: Record<string, Tier> = {
  valor: 'starter', viper: 'starter', hawkshot: 'starter', littleviper: 'starter', agent: 'starter', guardsman: 'starter',
  maverick: 'elite', thorvald: 'elite', wolf: 'elite', maskmaster: 'elite',
  bulk: 'legendary', glitch: 'legendary', sentinel: 'legendary',
};

export const tierOf = (heroId: string): Tier => HERO_TIER[heroId] ?? 'legendary';
export const isFree = (heroId: string) => tierOf(heroId) === 'starter';
export const priceOf = (heroId: string) => TIER_PRICE[tierOf(heroId)];
export const isHeroId = (x: unknown): x is string => typeof x === 'string' && x in HERO_TIER;
/** "₦1,500" */
export const formatPrice = (minor: number) => `₦${(minor / 100).toLocaleString('en-NG', { maximumFractionDigits: 0 })}`;
