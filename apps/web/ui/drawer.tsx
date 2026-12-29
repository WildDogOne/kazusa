"use client";

import {
  Drawer as Root,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerHandle,
  DrawerTitle,
} from "@ui-sdk/react/drawer";
import { XIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cx } from "./cx";
import { useUiLabels } from "./labels";
import { BACKDROP } from "./overlay";

export { DrawerTrigger } from "@ui-sdk/react/drawer";

// Native scroll-snap sheets can snap closed when focus returns from a menu.
export function Drawer(props: ComponentProps<typeof Root>) {
  return <Root driver="pointer" {...props} />;
}

const WIDTH = {
  md: "data-[side=right]:w-[min(24rem,100vw)]",
  lg: "data-[side=right]:w-[min(32rem,100vw)]",
} as const;

/**
 * The drawer's sheet with its backdrop. `handle` names a drag grip, for a
 * drawer from the bottom. `heading` shows the title with a close button.
 */
export function DrawerPanel({
  title,
  handle,
  heading = false,
  size = "md",
  fit = false,
  children,
}: {
  title: string;
  handle?: string;
  heading?: boolean;
  size?: keyof typeof WIDTH;
  /** As tall as what is in it, like a sheet of actions, not the screen. */
  fit?: boolean;
  children: ReactNode;
}) {
  const labels = useUiLabels();
  return (
    <>
      <DrawerBackdrop className={BACKDROP} />
      <DrawerContent
        className={cx(
          "relative z-55 flex flex-col bg-ui-surface text-ui-ink shadow-ui outline-none data-[side=bottom]:mx-auto data-[side=bottom]:h-[calc(100dvh-3rem)] data-[side=bottom]:w-full data-[side=bottom]:max-w-lg data-[side=bottom]:rounded-t-[1.5rem] data-[side=bottom]:pb-[env(safe-area-inset-bottom)] data-[side=bottom]:ui-sheet-tail data-[side=right]:h-dvh data-[side=right]:rounded-none data-[side=right]:pt-[env(safe-area-inset-top)] data-[side=right]:pb-[env(safe-area-inset-bottom)]",
          WIDTH[size],
          fit &&
            "data-[side=bottom]:h-auto data-[side=bottom]:max-h-[calc(100dvh-3rem)] data-[side=bottom]:pb-[max(0.75rem,env(safe-area-inset-bottom))]",
        )}
      >
        {handle ? (
          <DrawerHandle
            className="mt-2.5 h-1.5 w-12 shrink-0 self-center rounded-full bg-ui-line"
            aria-label={handle}
          />
        ) : null}
        {heading ? (
          <header className="flex h-14 shrink-0 items-center gap-2 border-b border-ui-line ps-5 pe-2.5">
            <DrawerTitle className="flex-1 text-[0.9375rem] font-extrabold">
              {title}
            </DrawerTitle>
            <DrawerClose
              aria-label={labels.closeNamed(title)}
              className="grid size-9 place-items-center rounded-full text-ui-soft hover:bg-ui-tint hover:text-ui-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary [&_svg]:size-4"
            >
              <XIcon aria-hidden />
            </DrawerClose>
          </header>
        ) : (
          <DrawerTitle className="sr-only">{title}</DrawerTitle>
        )}
        <div
          data-drawer-no-drag={handle ? undefined : ""}
          className="flex min-h-0 flex-1 flex-col overflow-hidden *:min-h-0 *:flex-1"
        >
          {children}
        </div>
      </DrawerContent>
    </>
  );
}
