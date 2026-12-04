import { create } from 'zustand';
import type { InstrumentDetails } from '../lib/instrumentClass';

/**
 * What the broker's market details say about each epic; filled by
 * useInstrumentStore.requestDetails. Kept free of other stores and services so
 * that lib code (timezones, session rules) can read it.
 */
interface InstrumentDetailsState {
  details: Record<string, InstrumentDetails>;
}

export const useInstrumentDetailsStore = create<InstrumentDetailsState>(() => ({ details: {} }));
