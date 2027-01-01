"use client";

import { useTranslations } from "use-intl";
import { useFormatters } from "@/lib/i18n/format";
import { simPhase } from "@/lib/time/sim";
import { DaySlider } from "@/ui/day-slider";
import { DateField, TimeField } from "@/ui/field";
import { MonthCalendar } from "@/ui/month-calendar";

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * This moment on the viewer's own clock, as a world's start is written: on
 * `day`, the date or only the year its creator chose, when there is one.
 */
export function startNow(day?: string, now = new Date()): string {
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  if (day && day.length > 4) return `${day}T${time}`;
  const year = day ? Number(day) : now.getFullYear();
  const month = now.getMonth() + 1;
  // February 29 only comes in some years.
  const last = new Date(0);
  // `Date.UTC` reads the years 0 to 99 as the 1900s.
  last.setUTCFullYear(year, month, 0);
  const years = String(year).padStart(4, "0");
  return `${years}-${pad(month)}-${pad(Math.min(now.getDate(), last.getUTCDate()))}T${time}`;
}

/** When a new world's time begins, as `YYYY-MM-DDTHH:mm` on its own clock. */
export function StartTimePicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslations("setup.startTimePicker");
  const fmt = useFormatters();
  const [date, time] = value.split("T");
  const setDate = (next: string | null) => next && onChange(`${next}T${time}`);
  const setTime = (next: string | null) => next && onChange(`${date}T${next}`);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-7">
      <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2">
        <DateField label={t("date")} value={date} onValueChange={setDate} />
        <TimeField label={t("time")} value={time} onValueChange={setTime} />
      </div>
      <div className="flex flex-col gap-3 sm:grid sm:min-h-0 sm:flex-1 sm:grid-cols-[minmax(0,1fr)_21rem] sm:gap-4">
        <DaySlider
          label={t("timeOfDay")}
          value={time}
          onValueChange={setTime}
          className="h-44 rounded-[1.25rem] inset-ring inset-ring-ui-line/70 sm:h-auto"
        >
          <span className="text-sm font-bold text-ui-ink">
            {fmt.phase(simPhase(Date.parse(`${value}Z`)))}
          </span>
        </DaySlider>
        <MonthCalendar
          value={date}
          onValueChange={setDate}
          className="rounded-[1.25rem] p-3 inset-ring inset-ring-ui-line/70"
        />
      </div>
    </div>
  );
}
