import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { formatInTimeZone } from "date-fns-tz";
import { durationHours, type ClassSession } from "@gestion-clases/core";
import { useAllClassSessions } from "../../hooks/useClassSessions";
import { compareMonthCursors, MonthSwitcher, shiftMonthCursor, type MonthCursor } from "../shared/MonthSwitcher";
import { Card } from "../ui/Card";
import { cn } from "../../lib/cn";
import { formatCurrency } from "../../lib/currency";
import { MONTH_LABELS } from "../../lib/monthLabels";
import { TEACHER_TIMEZONE } from "../../lib/timezone";

/**
 * Income over a chosen range of months, for the signed-in teacher only (it reads the teacher's own
 * session container, never an admin one). Income = billable hours (completed + cancelled by the
 * teacher, same rule as the monthly table) × the teacher's price per class. Counts every student,
 * including ones since deactivated, since their past classes were still paid.
 */

type Mode = "monthly" | "cumulative";
type PresetId = "6m" | "12m" | "thisYear" | "lastYear";

interface MonthRange {
  from: MonthCursor;
  to: MonthCursor;
}

interface MonthPoint extends MonthCursor {
  hours: number;
  income: number;
  cumulative: number;
}

const PRESETS: { id: PresetId; label: string }[] = [
  { id: "6m", label: "6 meses" },
  { id: "12m", label: "12 meses" },
  { id: "thisYear", label: "Este año" },
  { id: "lastYear", label: "Año pasado" },
];

const MODES: { id: Mode; label: string }[] = [
  { id: "monthly", label: "Por mes" },
  { id: "cumulative", label: "Acumulado" },
];

export function IncomeTrendSection({ pricePerClass }: { pricePerClass: number }) {
  const currentMonth = useMemo(() => getCurrentMonth(), []);
  const [range, setRange] = useState<MonthRange>(() => presetRange("12m", currentMonth));
  const [mode, setMode] = useState<Mode>("monthly");
  const { data: sessions = [], isPending } = useAllClassSessions();

  const points = useMemo(() => buildMonthlyPoints(range, sessions, pricePerClass), [range, sessions, pricePerClass]);
  const total = points[points.length - 1]?.cumulative ?? 0;
  const includesCurrentMonth = compareMonthCursors(range.to, currentMonth) === 0;
  // The month in progress only has the classes given so far: it shows in the chart and the total,
  // but would drag the average down, so the average uses closed months only (unless it's all there is).
  const excludeCurrentFromAverage = includesCurrentMonth && points.length > 1;
  const averagedPoints = excludeCurrentFromAverage ? points.slice(0, -1) : points;
  const average =
    averagedPoints.length > 0 ? round2(averagedPoints.reduce((sum, p) => sum + p.income, 0) / averagedPoints.length) : 0;
  const activePreset = PRESETS.find(({ id }) => sameRange(presetRange(id, currentMonth), range))?.id;
  const currentMonthName = MONTH_LABELS[currentMonth.month - 1];

  const setFrom = (from: MonthCursor) =>
    setRange((r) => ({ from, to: compareMonthCursors(from, r.to) > 0 ? from : r.to }));
  const setTo = (to: MonthCursor) =>
    setRange((r) => ({ from: compareMonthCursors(to, r.from) < 0 ? to : r.from, to }));

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-base font-semibold text-slate-800">Evolución de ingresos</h2>
        <p className="text-sm text-slate-500">
          Ingresos facturables (clases dadas y canceladas por ti) de todos tus alumnos en el rango elegido.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <SegmentedControl
          label="Rango rápido"
          options={PRESETS}
          value={activePreset}
          onChange={(id) => setRange(presetRange(id, currentMonth))}
        />
        <div className="flex items-center gap-1">
          <span className="text-sm text-slate-500">Desde</span>
          <MonthSwitcher cursor={range.from} onChange={setFrom} max={currentMonth} />
        </div>
        <div className="flex items-center gap-1">
          <span className="text-sm text-slate-500">Hasta</span>
          <MonthSwitcher cursor={range.to} onChange={setTo} max={currentMonth} />
        </div>
        <SegmentedControl label="Vista del gráfico" options={MODES} value={mode} onChange={setMode} className="sm:ml-auto" />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <StatTile label="Ingresos en el periodo" value={formatCurrency(total)} detail={formatRangeLabel(range)} />
        <StatTile
          label="Media mensual"
          value={formatCurrency(average)}
          detail={`Sobre ${averagedPoints.length} ${averagedPoints.length === 1 ? "mes" : "meses"}${excludeCurrentFromAverage ? " cerrados" : ""}`}
        />
      </div>

      <Card className={cn("space-y-3 p-5 transition-opacity", isPending && "opacity-60")}>
        <IncomeLineChart points={points} mode={mode} average={average} />
        {includesCurrentMonth ? (
          <p className="text-xs text-slate-400">
            {excludeCurrentFromAverage
              ? `${currentMonthName} está en curso: cuenta en el gráfico y en el total, pero no en la media.`
              : `${currentMonthName} está en curso: solo incluye las clases ya dadas o canceladas.`}
          </p>
        ) : null}
        <details className="text-sm">
          <summary className="cursor-pointer select-none text-slate-500 hover:text-slate-700">Ver datos en tabla</summary>
          <IncomeTable points={points} total={total} />
        </details>
      </Card>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Chart

const CHART_HEIGHT = 260;
const MARGIN = { top: 16, right: 16, bottom: 40, left: 64 };
/** Keeps the first/last dot off the plot edges. */
const X_INSET = 12;
const MIN_LABEL_SPACING = 44;
const MAX_POINTS_WITH_DOTS = 18;

const COLORS = {
  series: "#2563eb", // brand-600
  average: "#64748b", // slate-500
  grid: "#e2e8f0", // slate-200
  baseline: "#cbd5e1", // slate-300
  crosshair: "#94a3b8", // slate-400
  tickText: "#64748b", // slate-500
  labelText: "#334155", // slate-700
  surface: "#ffffff",
};

function IncomeLineChart({ points, mode, average }: { points: MonthPoint[]; mode: Mode; average: number }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(containerRef);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  // A new range can be shorter than the old one: never point past the end.
  const active = activeIndex !== null && activeIndex < points.length ? activeIndex : null;
  const showAverage = mode === "monthly" && points.length > 1;
  const values = points.map((p) => (mode === "monthly" ? p.income : p.cumulative));
  const ticks = niceTicks(Math.max(0, ...values, showAverage ? average : 0));
  const yMax = ticks[ticks.length - 1] ?? 1;
  const useCompactTicks = yMax >= 10_000;

  const plotWidth = Math.max(width - MARGIN.left - MARGIN.right, 0);
  const plotHeight = CHART_HEIGHT - MARGIN.top - MARGIN.bottom;
  const baselineY = MARGIN.top + plotHeight;
  const x = (i: number) =>
    points.length === 1
      ? MARGIN.left + plotWidth / 2
      : MARGIN.left + X_INSET + (i / (points.length - 1)) * (plotWidth - 2 * X_INSET);
  const y = (v: number) => MARGIN.top + plotHeight - (v / yMax) * plotHeight;

  const linePath = values.map((v, i) => `${i === 0 ? "M" : "L"}${x(i)},${y(v)}`).join(" ");
  const areaPath =
    values.length > 1 ? `${linePath} L${x(values.length - 1)},${baselineY} L${x(0)},${baselineY} Z` : "";
  const labelStep = Math.max(1, Math.ceil((points.length * MIN_LABEL_SPACING) / Math.max(plotWidth, 1)));
  const showAllDots = points.length <= MAX_POINTS_WITH_DOTS;
  const averageY = y(average);
  const averageLabelAbove = averageY - MARGIN.top > 18;

  const indexFromPointer = (event: PointerEvent<SVGRectElement>) => {
    const rect = event.currentTarget.ownerSVGElement?.getBoundingClientRect();
    if (!rect || points.length === 0) return null;
    const px = event.clientX - rect.left;
    let nearest = 0;
    for (let i = 1; i < points.length; i++) {
      if (Math.abs(x(i) - px) < Math.abs(x(nearest) - px)) nearest = i;
    }
    return nearest;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (points.length === 0) return;
    const last = points.length - 1;
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      setActiveIndex((i) => Math.min(last, Math.max(0, (i ?? last) + step)));
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setActiveIndex(event.key === "Home" ? 0 : last);
    }
  };

  const activePoint = active !== null ? points[active] : undefined;
  const tooltipOnLeft = active !== null && x(active) > width / 2;

  return (
    <div
      ref={containerRef}
      className="relative rounded-md outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      tabIndex={0}
      aria-label={`Gráfico de ingresos ${mode === "monthly" ? "por mes" : "acumulados"}. Usa las flechas para recorrer los meses; los datos completos están en la tabla de debajo.`}
      onKeyDown={onKeyDown}
      onFocus={() => setActiveIndex((i) => i ?? points.length - 1)}
      onBlur={() => setActiveIndex(null)}
    >
      {width > 0 ? (
        <svg width={width} height={CHART_HEIGHT} className="block select-none" aria-hidden="true">
          {/* Gridlines + y ticks */}
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                x1={MARGIN.left}
                x2={width - MARGIN.right}
                y1={y(tick)}
                y2={y(tick)}
                stroke={tick === 0 ? COLORS.baseline : COLORS.grid}
                strokeWidth={1}
                shapeRendering="crispEdges"
              />
              <text
                x={MARGIN.left - 8}
                y={y(tick)}
                dy="0.32em"
                textAnchor="end"
                fontSize={11}
                fill={COLORS.tickText}
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {formatAxisCurrency(tick, useCompactTicks)}
              </text>
            </g>
          ))}

          {/* X labels: month, plus the year on the first label and every January */}
          {points.map((p, i) =>
            i % labelStep === 0 ? (
              <text key={`${p.year}-${p.month}`} x={x(i)} y={baselineY + 16} textAnchor="middle" fontSize={11} fill={COLORS.tickText}>
                {shortMonth(p.month)}
                {i === 0 || p.month === 1 ? (
                  <tspan x={x(i)} dy="1.2em">
                    {p.year}
                  </tspan>
                ) : null}
              </text>
            ) : null,
          )}

          {/* Series */}
          {areaPath ? <path d={areaPath} fill={COLORS.series} fillOpacity={0.1} /> : null}
          <path d={linePath} fill="none" stroke={COLORS.series} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />

          {/* Monthly average reference line */}
          {showAverage ? (
            <g>
              <line
                x1={MARGIN.left}
                x2={width - MARGIN.right}
                y1={averageY}
                y2={averageY}
                stroke={COLORS.average}
                strokeWidth={1.5}
                strokeDasharray="6 4"
              />
              <text
                x={width - MARGIN.right}
                y={averageLabelAbove ? averageY - 6 : averageY + 14}
                textAnchor="end"
                fontSize={11}
                fontWeight={500}
                fill={COLORS.labelText}
                stroke={COLORS.surface}
                strokeWidth={4}
                strokeLinejoin="round"
                paintOrder="stroke"
              >
                Media {formatCurrency(average)}
              </text>
            </g>
          ) : null}

          {/* Crosshair */}
          {active !== null ? (
            <line
              x1={x(active)}
              x2={x(active)}
              y1={MARGIN.top}
              y2={baselineY}
              stroke={COLORS.crosshair}
              strokeWidth={1}
              shapeRendering="crispEdges"
            />
          ) : null}

          {/* Dots: every month when few enough, otherwise only the hovered one */}
          {values.map((v, i) =>
            showAllDots || i === active || points.length === 1 ? (
              <circle
                key={i}
                cx={x(i)}
                cy={y(v)}
                r={i === active ? 6 : 5}
                fill={COLORS.series}
                stroke={COLORS.surface}
                strokeWidth={2}
              />
            ) : null,
          )}

          {/* Hover layer: the whole plot is the hit target; the crosshair snaps to the nearest month */}
          <rect
            x={MARGIN.left}
            y={MARGIN.top}
            width={plotWidth}
            height={plotHeight}
            fill="transparent"
            onPointerMove={(e) => setActiveIndex(indexFromPointer(e))}
            onPointerDown={(e) => setActiveIndex(indexFromPointer(e))}
            onPointerLeave={(e) => {
              if (e.pointerType === "mouse") setActiveIndex(null);
            }}
          />
        </svg>
      ) : (
        <div style={{ height: CHART_HEIGHT }} />
      )}

      {activePoint && active !== null ? (
        <div
          className="pointer-events-none absolute z-10 min-w-[150px] rounded-md border border-slate-200 bg-white px-3 py-2 text-xs shadow-md"
          style={{
            top: MARGIN.top,
            left: tooltipOnLeft ? undefined : x(active) + 12,
            right: tooltipOnLeft ? width - x(active) + 12 : undefined,
          }}
        >
          <p className="text-slate-500">
            {MONTH_LABELS[activePoint.month - 1]} {activePoint.year}
          </p>
          <div className="mt-1 flex items-center gap-2">
            <span className="h-0.5 w-3 rounded-full" style={{ backgroundColor: COLORS.series }} />
            <span className="text-sm font-semibold text-slate-900">
              {formatCurrency(mode === "monthly" ? activePoint.income : activePoint.cumulative)}
            </span>
            <span className="text-slate-500">{mode === "monthly" ? "ingresos" : "acumulado"}</span>
          </div>
          <p className="mt-1 text-slate-500">
            {mode === "monthly"
              ? `${formatHours(activePoint.hours)} facturables`
              : `+${formatCurrency(activePoint.income)} este mes`}
          </p>
        </div>
      ) : null}
    </div>
  );
}

function IncomeTable({ points, total }: { points: MonthPoint[]; total: number }) {
  const totalHours = round2(points.reduce((sum, p) => sum + p.hours, 0));
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full min-w-[420px] text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-400">
            <th className="py-2 pr-4 font-medium">Mes</th>
            <th className="py-2 pr-4 text-right font-medium">Horas facturables</th>
            <th className="py-2 pr-4 text-right font-medium">Ingresos</th>
            <th className="py-2 text-right font-medium">Acumulado</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={`${p.year}-${p.month}`} className="border-b border-slate-100 text-slate-700">
              <td className="py-2 pr-4">
                {MONTH_LABELS[p.month - 1]} {p.year}
              </td>
              <td className="py-2 pr-4 text-right tabular-nums">{p.hours}</td>
              <td className="py-2 pr-4 text-right tabular-nums">{formatCurrency(p.income)}</td>
              <td className="py-2 text-right tabular-nums">{formatCurrency(p.cumulative)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-semibold text-slate-800">
            <td className="py-2 pr-4">Total</td>
            <td className="py-2 pr-4 text-right tabular-nums">{totalHours}</td>
            <td className="py-2 pr-4 text-right tabular-nums">{formatCurrency(total)}</td>
            <td className="py-2" />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Small UI pieces

function StatTile({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <Card className="px-4 py-3">
      <p className="text-sm text-slate-500">{label}</p>
      <p className="mt-1 text-xl font-semibold text-slate-900 sm:text-2xl">{value}</p>
      <p className="mt-0.5 text-xs text-slate-400">{detail}</p>
    </Card>
  );
}

function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string;
  options: { id: T; label: string }[];
  value: T | undefined;
  onChange: (id: T) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn("flex rounded-md border border-slate-200 bg-white p-1", className)}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
          className={cn(
            "rounded px-2.5 py-1 text-sm font-medium text-slate-500 transition-colors hover:text-slate-700",
            value === option.id && "bg-brand-50 text-brand-700",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function useElementWidth(ref: RefObject<HTMLElement>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

// ---------------------------------------------------------------------------------------------
// Data helpers

function buildMonthlyPoints(range: MonthRange, sessions: ClassSession[], pricePerClass: number): MonthPoint[] {
  const hoursByMonth = new Map<string, number>();
  for (const session of sessions) {
    if (session.status !== "completed" && session.status !== "cancelled") continue;
    const key = formatInTimeZone(new Date(session.start), TEACHER_TIMEZONE, "yyyy-MM");
    hoursByMonth.set(key, (hoursByMonth.get(key) ?? 0) + durationHours(session));
  }

  const points: MonthPoint[] = [];
  let cumulative = 0;
  for (let cursor = range.from; compareMonthCursors(cursor, range.to) <= 0; cursor = shiftMonthCursor(cursor, 1)) {
    const hours = round2(hoursByMonth.get(monthKey(cursor)) ?? 0);
    const income = round2(hours * pricePerClass);
    cumulative = round2(cumulative + income);
    points.push({ ...cursor, hours, income, cumulative });
  }
  return points;
}

function presetRange(id: PresetId, current: MonthCursor): MonthRange {
  switch (id) {
    case "6m":
      return { from: shiftMonthCursor(current, -5), to: current };
    case "12m":
      return { from: shiftMonthCursor(current, -11), to: current };
    case "thisYear":
      return { from: { year: current.year, month: 1 }, to: current };
    case "lastYear":
      return { from: { year: current.year - 1, month: 1 }, to: { year: current.year - 1, month: 12 } };
  }
}

function sameRange(a: MonthRange, b: MonthRange): boolean {
  return compareMonthCursors(a.from, b.from) === 0 && compareMonthCursors(a.to, b.to) === 0;
}

function getCurrentMonth(): MonthCursor {
  const [year, month] = formatInTimeZone(new Date(), TEACHER_TIMEZONE, "yyyy-MM").split("-").map(Number) as [number, number];
  return { year, month };
}

function monthKey({ year, month }: MonthCursor): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

/** Round, evenly spaced y ticks from 0 that cover `max` (e.g. 1234 → 0 / 500 / 1000 / 1500). */
function niceTicks(max: number, targetCount = 4): number[] {
  const safeMax = max > 0 ? max : 100;
  const rawStep = safeMax / targetCount;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const residual = rawStep / magnitude;
  const step = (residual > 5 ? 10 : residual > 2 ? 5 : residual > 1 ? 2 : 1) * magnitude;
  const top = Math.ceil(safeMax / step) * step;
  const ticks: number[] = [];
  for (let i = 0; i * step <= top + step / 2; i++) ticks.push(round2(i * step));
  return ticks;
}

const axisFormatter = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const compactAxisFormatter = new Intl.NumberFormat("es-ES", {
  style: "currency",
  currency: "EUR",
  notation: "compact",
  maximumFractionDigits: 1,
});

function formatAxisCurrency(amount: number, compact: boolean): string {
  return (compact ? compactAxisFormatter : axisFormatter).format(amount);
}

function formatRangeLabel({ from, to }: MonthRange): string {
  const label = (c: MonthCursor) => `${MONTH_LABELS[c.month - 1]} ${c.year}`;
  return compareMonthCursors(from, to) === 0 ? label(from) : `${label(from)} – ${label(to)}`;
}

function formatHours(hours: number): string {
  return `${hours.toLocaleString("es-ES")} h`;
}

function shortMonth(month: number): string {
  return (MONTH_LABELS[month - 1] ?? "").slice(0, 3);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
