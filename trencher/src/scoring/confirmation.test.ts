import { describe, expect, it } from 'vitest';
import { onchainConfirmation } from './confirmation';

describe('onchainConfirmation', () => {
  it('is UNKNOWN without a social baseline — there is nothing to confirm', () => {
    const { label } = onchainConfirmation({ volumePct: 400, liquidityPct: 120, traderPct: 90 });
    expect(label).toBe('UNKNOWN');
  });

  it('is UNKNOWN when no on-chain series is available', () => {
    expect(onchainConfirmation({ socialPct: 300 }).label).toBe('UNKNOWN');
  });

  it('is STRONG when social growth is matched by two or more on-chain series', () => {
    expect(
      onchainConfirmation({ socialPct: 120, volumePct: 200, liquidityPct: 45, traderPct: 4 }).label,
    ).toBe('STRONG');
  });

  it('is MODERATE when only one on-chain series moves with it', () => {
    expect(
      onchainConfirmation({ socialPct: 120, volumePct: 200, liquidityPct: 2, traderPct: 1 }).label,
    ).toBe('MODERATE');
  });

  it('is WEAK when the chain moves the other way while social climbs', () => {
    expect(
      onchainConfirmation({ socialPct: 120, volumePct: -40, liquidityPct: 1 }).label,
    ).toBe('WEAK');
  });

  it('is WEAK when the chain runs without the conversation', () => {
    // Volume and liquidity up, social flat: on-chain activity with no cultural driver.
    expect(
      onchainConfirmation({ socialPct: 1, volumePct: 300, liquidityPct: 200 }).label,
    ).toBe('WEAK');
  });

  it('is NONE when nothing moves meaningfully in either place', () => {
    expect(
      onchainConfirmation({ socialPct: 2, volumePct: 3, liquidityPct: -1, traderPct: 0 }).label,
    ).toBe('NONE');
  });

  it('treats sub-threshold growth as noise rather than confirmation', () => {
    const noise = onchainConfirmation({ socialPct: 120, volumePct: 9, liquidityPct: 9 });
    expect(noise.label).toBe('NONE');
  });

  it('passes the inputs back through so the UI can show the evidence', () => {
    const out = onchainConfirmation({ socialPct: 50, volumePct: 60, liquidityPct: 70, traderPct: 80 });
    expect(out).toMatchObject({ socialPct: 50, volumePct: 60, liquidityPct: 70, traderPct: 80 });
  });
});
