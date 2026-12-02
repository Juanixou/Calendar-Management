import type { ClassSession, PackTimelineEntry } from "@gestion-clases/core";
import { durationHours, getCurrentPack } from "@gestion-clases/core";
import { formatInTimeZone } from "date-fns-tz";
import { es } from "date-fns/locale";
import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import { TEACHER_TIMEZONE, dateKeyInTimeZone } from "./timezone";
import { MONTH_LABELS } from "./monthLabels";
import type { MonthlyLogInput } from "./exportMonthlyLog";

export interface DayLogEntry {
  /** "01 de junio" */
  dateLabel: string;
  /** One line per class that day, e.g. "01 de junio Rex A1" (or "... (2 clases)" for a multi-hour one). */
  classLines: string[];
  /** One line per class that day, aligned 1:1 with classLines — the price, with " (500)" appended
   * whenever that class's contribution makes the month's running total reach a new hundred. */
  priceLines: string[];
}

export interface StudentReportSection {
  studentName: string;
  /** e.g. "Bono actual (20) — Empieza 25 de marzo de 2026" (blank if the student has no pack at all). */
  headerLine: string;
  rows: { classLabel: string; dateLabel: string; amount: string }[];
  total: string;
}

export interface MonthlyReportData {
  title: string;
  fileName: string;
  dayEntries: DayLogEntry[];
  grandTotal: string;
  students: StudentReportSection[];
}

/** Same input shape as the CSV export — reuses `packTimelines` (already resolvedOnly) to find each
 * student's current pack via `getCurrentPack`, since `PackTimelineEntry` is a `PackProgress`. */
export function buildMonthlyReportData(input: MonthlyLogInput): MonthlyReportData {
  const { teacherName, year, month, students, sessions, sessionPackLabels, packTimelines, pricePerClass } = input;

  const studentsById = new Map(students.map((s) => [s.id, s]));
  const timelineByStudentId = new Map(packTimelines.map(({ student, timeline }) => [student.id, timeline]));

  const relevantSessions = sessions
    .filter((s) => s.status !== "scheduled" && studentsById.has(s.studentId))
    .sort((a, b) => a.start.localeCompare(b.start) || a.createdAt.localeCompare(b.createdAt));

  // --- Day-by-day summary, with running-total-crosses-a-hundred annotations ---
  const dayEntries: DayLogEntry[] = [];
  let dayKey: string | undefined;
  let cumulative = 0;

  for (const session of relevantSessions) {
    const student = studentsById.get(session.studentId)!;
    const hours = durationHours(session);
    const amount = round2(hours * pricePerClass);
    const before = cumulative;
    cumulative = round2(cumulative + amount);

    const key = dateKeyInTimeZone(session.start, TEACHER_TIMEZONE);
    if (key !== dayKey) {
      dayKey = key;
      dayEntries.push({ dateLabel: formatDayLabel(session), classLines: [], priceLines: [] });
    }
    const entry = dayEntries[dayEntries.length - 1]!;

    const multiClass = Number.isInteger(hours) && hours > 1 ? ` (${hours} clases)` : "";
    entry.classLines.push(`${formatDayLabel(session)} ${student.name} ${student.level}${multiClass}`);

    const crossedHundred = Math.floor(cumulative / 100) > Math.floor(before / 100);
    const milestone = crossedHundred ? ` (${Math.floor(cumulative / 100) * 100})` : "";
    entry.priceLines.push(`${formatAmount(amount)}${milestone}`);
  }

  const grandTotal = formatAmount(cumulative);

  // --- Per-student sections ---
  const studentIdsWithActivity = new Set(relevantSessions.map((s) => s.studentId));
  const studentSections: StudentReportSection[] = [...studentIdsWithActivity]
    .map((studentId) => studentsById.get(studentId)!)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((student) => {
      const studentSessions = relevantSessions.filter((s) => s.studentId === student.id);
      const timeline = timelineByStudentId.get(student.id);
      const currentPack = timeline ? (getCurrentPack(timeline) as PackTimelineEntry | undefined) : undefined;

      let studentTotal = 0;
      const rows = studentSessions.map((session) => {
        const amount = round2(durationHours(session) * pricePerClass);
        studentTotal = round2(studentTotal + amount);
        const label = sessionPackLabels.get(session.id);
        return {
          classLabel: formatClassSlashLabel(label),
          dateLabel: formatFullDate(session),
          amount: `${formatAmount(amount)}€`,
        };
      });

      return {
        studentName: `${student.name} ${student.level}`,
        headerLine: formatPackHeaderLine(currentPack),
        rows,
        total: `${formatAmount(studentTotal)}€`,
      };
    });

  const monthLabel = MONTH_LABELS[month - 1] ?? "";
  return {
    title: `BONO CLASES ${monthLabel.toUpperCase()} ${year}: ALUMNXS DE ${(teacherName || "PROFESOR").toUpperCase()}`,
    fileName: `${teacherName.trim() || "Profesor"} ${String(month).padStart(2, "0")} ${monthLabel.toUpperCase()} ${year}.pdf`,
    dayEntries,
    grandTotal,
    students: studentSections,
  };
}

const MARGIN_LEFT = 14;
const MARGIN_BOTTOM = 20;

/** jspdf-autotable attaches this at runtime but its own types don't declare it. */
function finalY(doc: jsPDF): number {
  return (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 20;
}

export function downloadMonthlyReportPdf(input: MonthlyLogInput): void {
  const data = buildMonthlyReportData(input);
  const doc = new jsPDF();
  const pageHeight = doc.internal.pageSize.getHeight();

  doc.setFontSize(13);
  doc.setFont("helvetica", "bold");
  doc.text(data.title, MARGIN_LEFT, 15);

  autoTable(doc, {
    startY: 20,
    head: [["Clases del día", "Precio"]],
    body: data.dayEntries.map((day) => [day.classLines.join("\n"), day.priceLines.join("\n")]),
    styles: { fontSize: 8, cellPadding: 2, valign: "top" },
    headStyles: { fillColor: [37, 99, 235] },
    columnStyles: { 1: { cellWidth: 32, halign: "right" } },
  });

  let y = finalY(doc) + 7;
  doc.setFontSize(10);
  doc.setFont("helvetica", "bold");
  doc.text(`TOTAL: ${data.grandTotal}€`, MARGIN_LEFT, y);
  y += 10;

  for (const student of data.students) {
    if (y + 20 > pageHeight - MARGIN_BOTTOM) {
      doc.addPage();
      y = 15;
    }

    doc.setFontSize(11);
    doc.setFont("helvetica", "bold");
    doc.text(`CLASES DE ${student.studentName.toUpperCase()}`, MARGIN_LEFT, y);
    y += 5;

    if (student.headerLine) {
      doc.setFontSize(8);
      doc.setFont("helvetica", "normal");
      doc.setTextColor(100);
      doc.text(student.headerLine, MARGIN_LEFT, y);
      doc.setTextColor(0);
      y += 5;
    }

    autoTable(doc, {
      startY: y,
      head: [["Clase", "Día", "Precio"]],
      body: [
        ...student.rows.map((r) => [r.classLabel, r.dateLabel, r.amount]),
        ["", "TOTAL", student.total],
      ],
      styles: { fontSize: 8, cellPadding: 2 },
      headStyles: { fillColor: [37, 99, 235] },
      columnStyles: { 2: { halign: "right" } },
      didParseCell: (cellData) => {
        if (cellData.section === "body" && cellData.row.index === student.rows.length) {
          cellData.cell.styles.fontStyle = "bold";
        }
      },
    });
    y = finalY(doc) + 9;
  }

  doc.save(data.fileName);
}

function formatDayLabel(session: ClassSession): string {
  return formatInTimeZone(new Date(session.start), TEACHER_TIMEZONE, "dd 'de' MMMM", { locale: es });
}

function formatFullDate(session: ClassSession): string {
  return formatInTimeZone(new Date(session.start), TEACHER_TIMEZONE, "dd 'de' MMMM 'de' yyyy", { locale: es });
}

function formatClassSlashLabel(label: { positionStart: number; positionEnd: number; pack: { classesAmount: number } } | undefined): string {
  if (!label) return "Fuera de bono";
  const { positionStart, positionEnd, pack } = label;
  return positionStart === positionEnd
    ? `Clase ${positionStart}/${pack.classesAmount}`
    : `Clase ${positionStart} y ${positionEnd}/${pack.classesAmount}`;
}

function formatPackHeaderLine(pack: PackTimelineEntry | undefined): string {
  if (!pack) return "";
  const parts = [`Bono actual (${pack.purchase.classesAmount})`];
  if (pack.activatedAt) parts.push(`Empieza ${formatInTimeZone(new Date(pack.activatedAt), TEACHER_TIMEZONE, "dd 'de' MMMM 'de' yyyy", { locale: es })}`);
  if (pack.completedAt) parts.push(`Termina ${formatInTimeZone(new Date(pack.completedAt), TEACHER_TIMEZONE, "dd 'de' MMMM 'de' yyyy", { locale: es })}`);
  return parts.join(" — ");
}

function formatAmount(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(".", ",");
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
