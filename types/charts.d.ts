// Type declarations for "miniui-gen/charts" (src/charts/index.js): an optional,
// zero-dependency SVG charts pack registered as custom MiniUI components.

/// <reference lib="dom" />

import type { ComponentDef, Registry, Row } from "./core";

/** Names the pack registers. */
export type ChartName = "bar_chart" | "line_chart" | "distribution";

export interface BarChartOptions {
  /** Bars drawn at most (default 30); the rest are summarised in the label. */
  maxBars?: number;
  /** Default: horizontal for more than 10 bars or labels longer than 12 characters. */
  orientation?: "horizontal" | "vertical" | "auto";
}

export interface LineChartOptions {
  /** Points drawn at most (default 500). */
  maxPoints?: number;
  /** Series drawn when the spec names no metric_field (1 or 2, default 2). */
  maxSeries?: 1 | 2;
}

export interface DistributionChartOptions {
  /** Categories drawn at most (default 12); the smallest are folded into "Other (n)". */
  maxGroups?: number;
  /** Also report the clicked category's first row through ctx.onSelect (default false). */
  selectFirstRow?: boolean;
}

export interface RegisterChartsOptions {
  /** Register only these charts (default: all three). */
  only?: ChartName[];
  /** Replace entries already registered under the same name (default: keep the host's). */
  override?: boolean;
  bar?: BarChartOptions;
  line?: LineChartOptions;
  distribution?: DistributionChartOptions;
}

/** Detail of the `genui:chart-select` event a distribution chart dispatches when a category is activated. */
export interface ChartSelectDetail {
  chart: "distribution";
  /** The categorical field that was counted. */
  field: string;
  /** The category's display value. */
  value: string;
  /** The records in that category. */
  rows: Row[];
}

/** Bar chart of `metric_field` (or the first non-id numeric field) per `primary` label. Eligible for ≥ 2 rows and a numeric field. */
export const barChart: Readonly<ComponentDef>;
/** Smooth line + tinted area of `metric_field` (or up to two numeric fields) over `date`. Eligible for ≥ 3 rows, a date and a numeric field. */
export const lineChart: Readonly<ComponentDef>;
/** Count (and average `metric_field`) per category of `group_by` / `badge` / a 2–12 value text field. Groups rows itself. */
export const distributionChart: Readonly<ComponentDef>;

export const CHART_COMPONENTS: Readonly<Record<ChartName, Readonly<ComponentDef>>>;
export const CHART_NAMES: readonly ChartName[];

/** Registers bar_chart, line_chart and distribution on the registry and returns it. */
export function registerCharts<R extends Registry>(registry: R, opts?: RegisterChartsOptions): R;
export default registerCharts;

// ---- helpers the components use, exported for hosts that build their own charts ----

/** Numeric columns of the rows (≥ 90 % numbers), identifier-like keys last. */
export function numericFields(rows: Row[]): string[];
/** Columns whose values read as ISO-like dates (≥ 75 %). */
export function dateFields(rows: Row[]): string[];
/** Short-text (≤ maxLength chars, default 48) or boolean columns with min–max (default 2–12) distinct values, not unique per row. */
export function categoryFields(rows: Row[], opts?: { min?: number; max?: number; maxLength?: number }): string[];
/** Round axis tick values covering [min, max]. */
export function niceTicks(min: number, max: number, count?: number): number[];
/** SVG path data for a monotone cubic curve through the points (sorted by x). */
export function monotonePath(points: Array<{ x: number; y: number }>): string;

declare global {
  interface HTMLElementEventMap {
    "genui:chart-select": CustomEvent<ChartSelectDetail>;
  }
}
