"use client";

import { parseAsString, useQueryState } from "nuqs";
import { useTranslations } from "use-intl";
import { useMediaQuery } from "@/hooks/use-media-query";
import { IconButton } from "@/ui/button";
import { NavRail, NavRailItem } from "@/ui/nav-rail";
import { useActiveSection, useSections } from "./sections";

export function SectionNav({ className }: { className?: string }) {
  const t = useTranslations("sections");
  const sections = useSections();
  const active = useActiveSection();
  const [, setView] = useQueryState("view", parseAsString);
  const side = useMediaQuery("(min-width: 768px)");

  return (
    <NavRail
      label={t("nav")}
      vertical={side}
      current={active.id}
      currentOffBar={Boolean(active.end)}
      footer={sections
        .filter((section) => section.end)
        .map((section) => (
          <IconButton
            key={section.id}
            label={t(`${section.id}.label`)}
            tooltipSide="right"
            aria-pressed={active.id === section.id}
            className="size-12 rounded-[0.875rem] aria-pressed:bg-ui-tint aria-pressed:text-ui-primary"
            onClick={() => void setView(section.id)}
          >
            <section.icon aria-hidden />
          </IconButton>
        ))}
      className={className}
    >
      {sections
        .filter((section) => !section.end)
        .map((section) => (
          <NavRailItem
            key={section.id}
            value={section.id}
            icon={<section.icon aria-hidden />}
            label={t(`${section.id}.label`)}
            badge={section.Badge ? <section.Badge /> : undefined}
            href={`?view=${section.id}`}
            onClick={() => void setView(section.id)}
          />
        ))}
    </NavRail>
  );
}
