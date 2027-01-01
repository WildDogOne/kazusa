"use client";

import {
  Calendar,
  CalendarDay,
  CalendarGrid,
  CalendarHeading,
  CalendarNext,
  CalendarPrevious,
  CalendarWeekday,
  CalendarWeekdays,
  CalendarWeeks,
} from "@ui-sdk/react/calendar";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { cx } from "./cx";
import { useUiLabels } from "./labels";

const TURN =
  "grid size-10 place-items-center rounded-full text-ui-soft hover:bg-ui-tint hover:text-ui-ink focus-visible:outline-2 focus-visible:outline-ui-primary [&_svg]:size-4 rtl:[&_svg]:-scale-x-100";

/** One day (`YYYY-MM-DD`), picked from its month. */
export function MonthCalendar({
  value,
  onValueChange,
  className,
}: {
  value: string;
  onValueChange: (value: string) => void;
  className?: string;
}) {
  const labels = useUiLabels();
  const [shown, setShown] = useState({ value, month: value.slice(0, 7) });
  // A date set elsewhere turns to its month.
  if (shown.value !== value) setShown({ value, month: value.slice(0, 7) });
  return (
    <Calendar
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange(next);
      }}
      month={shown.month}
      onMonthChange={(month) => setShown({ value, month })}
      fixedWeeks
      showOutsideDays={false}
      weekdayFormat="narrow"
      className={cx("flex flex-col gap-1", className)}
    >
      <div className="flex items-center justify-between">
        <CalendarPrevious aria-label={labels.previousMonth} className={TURN}>
          <ChevronLeftIcon aria-hidden />
        </CalendarPrevious>
        <CalendarHeading className="text-sm font-bold text-ui-ink" />
        <CalendarNext aria-label={labels.nextMonth} className={TURN}>
          <ChevronRightIcon aria-hidden />
        </CalendarNext>
      </div>
      <CalendarGrid className="w-full grow table-fixed border-collapse [&_tbody_tr]:h-10">
        <CalendarWeekdays>
          {(index) => (
            <CalendarWeekday
              index={index}
              className="h-8 text-xs font-bold text-ui-soft"
            />
          )}
        </CalendarWeekdays>
        <CalendarWeeks>
          {(cell) => (
            <CalendarDay
              value={cell.date}
              className="group cursor-pointer p-0 outline-none"
            >
              {/* The number alone: Intl writes "8日" in Japanese. */}
              <span className="mx-auto grid size-9 place-items-center rounded-full text-sm text-ui-ink tabular-nums outline-offset-1 outline-ui-primary group-hover:bg-ui-tint group-focus-visible:outline-2 group-data-disabled:text-ui-soft/50 group-data-selected:bg-ui-primary group-data-selected:font-bold group-data-selected:text-ui-on-primary group-data-today:font-extrabold group-not-data-selected:group-data-today:text-ui-primary">
                {Number(cell.date.slice(8))}
              </span>
            </CalendarDay>
          )}
        </CalendarWeeks>
      </CalendarGrid>
    </Calendar>
  );
}
