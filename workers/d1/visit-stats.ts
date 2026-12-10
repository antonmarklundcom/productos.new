// D1 replacement for src/domain/visit-stats.ts (see build-plugin.mjs).
import type { VisitReport } from "../../src/domain/visit-stats";
import { getNativeDb } from "./database";
import { paraguayDay } from "./visit-collect.mjs";
import { visitReport, periodDays as periodDaysImpl, dailyCsv as dailyCsvImpl, VISIT_PERIODS as periods } from "./visit-report.mjs";

export type { VisitReport, VisitRow } from "../../src/domain/visit-stats";
export const VISIT_PERIODS = periods as readonly number[];
export const periodDays = (value: unknown): number => periodDaysImpl(value);
export const dailyCsv = (report: VisitReport): string => dailyCsvImpl(report);

export async function getVisitReport(days: number): Promise<VisitReport> {
  const db = (getNativeDb() as unknown as { $client: unknown }).$client;
  return (await visitReport(db, periodDays(days), paraguayDay())) as VisitReport;
}
