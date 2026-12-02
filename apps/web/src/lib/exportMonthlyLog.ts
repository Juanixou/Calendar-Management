import type { ClassSession, PackTimelineEntry, SessionPackLabel, Student } from "@gestion-clases/core";
import { durationHours } from "@gestion-clases/core";
import { formatInTimeZone } from "date-fns-tz";
import { es } from "date-fns/locale";
import { TEACHER_TIMEZONE } from "./timezone";
import { MONTH_LABELS } from "./monthLabels";

const HEADERS = [
  "Alumno/a",
  "TIPO DE CLASE",
  "NIVEL",
  "N°CLASE REALIZADA",
  "DETALLES (fecha y hora)",
  "IMPORTE (RELLENA UNISPANISH)",
  "OBSERVACIÓN",
];

export interface MonthlyLogInput {
  /** Used both in the filename and left blank-safe if the teacher hasn't set their name yet. */
  teacherName: string;
  year: number;
  /** 1-12 */
  month: number;
  students: Student[];
  /** Every session in range, any status — filtered internally to completed/cancelled (billable). */
  sessions: ClassSession[];
  sessionPackLabels: Map<string, SessionPackLabel | undefined>;
  packTimelines: { student: Student; timeline: PackTimelineEntry[] | undefined }[];
  pricePerClass: number;
}

/**
 * Builds a "control de alumnos" CSV — one row per class actually given that month (completed, or
 * cancelled by the teacher, since that still bills), across every active student, sorted
 * chronologically — matching the spreadsheet format teachers copy into their own accounting Excel.
 * Split from `downloadMonthlyLogCsv` so the text-building logic is testable without a DOM.
 */
export function buildMonthlyLogCsv(input: MonthlyLogInput): { csvText: string; fileName: string } {
  const { teacherName, year, month, students, sessions, sessionPackLabels, packTimelines, pricePerClass } = input;

  const studentsById = new Map(students.map((s) => [s.id, s]));
  const timelineByStudentId = new Map(packTimelines.map(({ student, timeline }) => [student.id, timeline]));

  const relevantSessions = sessions
    .filter((s) => s.status !== "scheduled" && studentsById.has(s.studentId))
    .sort((a, b) => a.start.localeCompare(b.start) || a.createdAt.localeCompare(b.createdAt));

  const rows: string[][] = [];
  let total = 0;

  for (const session of relevantSessions) {
    const student = studentsById.get(session.studentId)!;
    const amount = round2(durationHours(session) * pricePerClass);
    total = round2(total + amount);

    rows.push([
      student.name,
      session.type === "group" ? "GRUPO" : "1V1",
      student.level,
      formatClassPosition(sessionPackLabels.get(session.id)),
      formatSessionDateTime(session),
      formatAmount(amount),
      formatObservation(session, timelineByStudentId.get(student.id)),
    ]);
  }

  // Includes the year (the original spreadsheet template didn't) so exporting the same month in a
  // different year never overwrites/confuses a previous download.
  const monthLabel = `${(MONTH_LABELS[month - 1] ?? "").toUpperCase()} ${year}`;
  rows.push(["", "", "", "", "", formatAmount(total), `TOTAL: ${monthLabel} --> ${formatAmount(total)}€`]);

  // Leading BOM so Excel on Windows renders the accented headers (Alumno/a, NIVEL...) correctly.
  // Semicolon delimiter (not comma) because Excel in Spanish/European locales uses comma as the
  // decimal separator, and infers the CSV list separator from that — a comma-separated file opened
  // by double-click lands everything in one column there. Amounts use "," as the decimal mark to match.
  const csvText = "﻿" + [HEADERS, ...rows].map((row) => row.map(csvCell).join(";")).join("\r\n");
  const fileName = `${teacherName.trim() || "Profesor"}-CONTROL DE ALUMNOS - ${monthLabel}.csv`;
  return { csvText, fileName };
}

export function downloadMonthlyLogCsv(input: MonthlyLogInput): void {
  const { csvText, fileName } = buildMonthlyLogCsv(input);
  triggerDownload(fileName, csvText);
}

function formatClassPosition(label: SessionPackLabel | undefined): string {
  if (!label) return "Fuera de bono";
  const { positionStart, positionEnd, pack } = label;
  return positionStart === positionEnd
    ? `${positionStart}-${pack.classesAmount}`
    : `${positionStart} y ${positionEnd}-${pack.classesAmount}`;
}

function formatSessionDateTime(session: ClassSession): string {
  const day = formatInTimeZone(new Date(session.start), TEACHER_TIMEZONE, "d 'de' MMMM", { locale: es });
  const startTime = formatInTimeZone(new Date(session.start), TEACHER_TIMEZONE, "HH:mm");
  const endTime = formatInTimeZone(new Date(session.end), TEACHER_TIMEZONE, "HH:mm");
  return `${day}, ${startTime}-${endTime}h`;
}

/** A session's start exactly matches a pack's activatedAt/completedAt when it's the class that first
 * touched, or fully used up, that pack — see MonthlySummaryService.getPackTimeline. */
function formatObservation(session: ClassSession, timeline: PackTimelineEntry[] | undefined): string {
  if (!timeline) return "";
  const activated = timeline.some((entry) => entry.activatedAt === session.start);
  const completed = timeline.some((entry) => entry.completedAt === session.start);
  if (activated && completed) return "empieza y termina bono";
  if (activated) return "empieza bono";
  if (completed) return "termina bono";
  return "";
}

function formatAmount(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(".", ",");
}

function csvCell(value: string): string {
  return /[";\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function triggerDownload(fileName: string, text: string): void {
  const blob = new Blob([text], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
