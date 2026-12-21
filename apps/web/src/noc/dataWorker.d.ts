/* Functions of the console's worker, typed for tests. */
/* eslint-disable @typescript-eslint/no-explicit-any */
export function applyCsvMapping(payload: Record<string, unknown>): any;
export function buildFeatureUpdates(payload: Record<string, unknown>): any[];
export function buildSiteHierarchy(baseline: Record<string, unknown>): Record<string, any>;
export function classifyRow(metrics: Record<string, unknown>, explicitFields?: Record<string, unknown>, options?: Record<string, unknown>): any;
export function parseCsvPreview(payload: Record<string, unknown>): any;
export function parseTimestamp(value: string): Date;
