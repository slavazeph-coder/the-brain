// Fictional training fixtures shared by BrainSNN Replay and XIO Connect.
// These dimensions, capabilities and limits are scenario inputs. They do not
// describe or qualify a manufacturer's product. All actions are simulated.
export const HOTEL_TTL_MS = 15 * 60 * 1000;
export const HOTEL_MODELS = Object.freeze(['openai', 'anthropic', 'gemini']);
export const HOTEL_ROBOTS = Object.freeze(['pudu', 'keenon', 'gausium']);

export function hotelSnapshot({ expiresAt, blocked = true }) {
  if (typeof blocked !== 'boolean' || !Number.isSafeInteger(expiresAt) || expiresAt <= 0)
    throw new Error('Provide a known cart state and expiry.');
  return {
    principal: 'Grace',
    scope: 'demo-hotel',
    mission: 'linen-24-in-35',
    revision: blocked ? 13 : 12,
    evidence: blocked ? 'cart-blocked-13' : 'cart-clear-12',
    rule: blocked ? 'avoid-cart' : 'direct-clear',
    reason: blocked ? 'Cart blocks the service corridor' : 'Service corridor observed clear',
    required: ['pickup', blocked ? 'detour' : 'direct', 'handoff'],
    forbidden: [blocked ? 'direct' : 'detour', 'dispatch'],
    clearanceMm: 650,
    expiresAt
  };
}

export function hotelProfile(model, robot) {
  if (!HOTEL_MODELS.includes(model) || !HOTEL_ROBOTS.includes(robot))
    throw new Error('Choose a supported hotel model and robot fixture.');
  return {
    model, robot,
    widthMm: { pudu: 580, keenon: 610, gausium: 720 }[robot],
    capabilities: robot === 'gausium' ? ['pickup', 'direct', 'detour']
      : ['pickup', 'direct', 'detour', 'handoff']
  };
}
