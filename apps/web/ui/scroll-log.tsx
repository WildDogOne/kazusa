"use client";

import {
  ScrollArea,
  ScrollAreaContent,
  ScrollAreaScrollbar,
  ScrollAreaScrollToEnd,
  ScrollAreaThumb,
  ScrollAreaViewport,
  type ScrollAreaController,
} from "@ui-sdk/react/scroll-area";
import { ArrowDownIcon, LoaderCircleIcon } from "lucide-react";
import {
  Component,
  useEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { cx } from "./cx";
import { useUiLabels } from "./labels";

export { createScrollAreaController } from "@ui-sdk/react/scroll-area";

/* Fade scrolled content with a mask so the card's outline and corners stay untouched. */
const TOP_MASK =
  "[--scroll-area-overflow-y-start:inherit] [mask-image:linear-gradient(to_bottom,transparent,black_min(1.5rem,var(--scroll-area-overflow-y-start)),black)]";
const BOTH_MASK =
  "[--scroll-area-overflow-y-start:inherit] [--scroll-area-overflow-y-end:inherit] [mask-image:linear-gradient(to_bottom,transparent,black_min(1.5rem,var(--scroll-area-overflow-y-start)),black_calc(100%-min(1.5rem,var(--scroll-area-overflow-y-end))),transparent)]";

/** How far above the view earlier lines start loading, to be there in time. */
const LOAD_AHEAD_PX = 1000;

/** The earlier lines of a log, loaded as the reader nears its top. */
export interface ScrollLogHistory {
  /** The oldest line shown: a new one means earlier lines were added above. */
  readonly first: string | undefined;
  readonly hasMore: boolean;
  readonly isLoading: boolean;
  readonly load: () => void;
  /** The attribute that holds each line's id, to find the one being read. */
  readonly lineAttribute: string;
}

/**
 * Keeps the line being read where it is when earlier ones are added above it.
 * Browsers do this too, but not at the very top, where a reader waiting for
 * more is. The line is found again by id: the run it's in can be a new element
 * once it joins earlier messages.
 */
class KeepPlace extends Component<{
  first: string | undefined;
  lineAttribute: string;
  viewport: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}> {
  override getSnapshotBeforeUpdate(previous: this["props"]) {
    const { first, lineAttribute, viewport } = this.props;
    const view = viewport.current;
    if (!view || !previous.first || previous.first === first) return null;
    const edge = view.getBoundingClientRect().top;
    for (const line of view.querySelectorAll(`[${lineAttribute}]`)) {
      const { top, bottom } = line.getBoundingClientRect();
      if (bottom > edge) return { id: line.getAttribute(lineAttribute), top };
    }
    return null;
  }

  override componentDidUpdate(
    _props: unknown,
    _state: unknown,
    reading: { id: string | null; top: number } | null,
  ) {
    const { lineAttribute, viewport } = this.props;
    const view = viewport.current;
    if (!view || !reading?.id) return;
    const line = view.querySelector(
      `[${lineAttribute}="${CSS.escape(reading.id)}"]`,
    );
    if (line) view.scrollTop += line.getBoundingClientRect().top - reading.top;
  }

  override render() {
    return this.props.children;
  }
}

/** The top of a log with more above: loads it as it comes near the view. */
function EarlierLines({
  history,
  viewport,
}: {
  history: ScrollLogHistory;
  viewport: RefObject<HTMLDivElement | null>;
}) {
  const { first, isLoading } = history;
  const row = useRef<HTMLDivElement>(null);
  const load = useRef(history.load);
  useEffect(() => {
    load.current = history.load;
  });

  // Watched anew after each page: a short one can leave the top still near.
  useEffect(() => {
    if (isLoading || !row.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        load.current();
      },
      { root: viewport.current, rootMargin: `${LOAD_AHEAD_PX}px 0px 0px` },
    );
    observer.observe(row.current);
    return () => observer.disconnect();
  }, [first, isLoading, viewport]);

  return (
    <div
      ref={row}
      aria-hidden
      className="grid h-8 shrink-0 place-items-center text-ui-soft"
    >
      {isLoading ? (
        <LoaderCircleIcon className="size-4 motion-safe:animate-ui-spin" />
      ) : null}
    </div>
  );
}

/**
 * A conversation's scroller: it opens at the newest line and keeps it in view
 * as lines arrive, lets go when you scroll up, and offers a way back down. With
 * `history`, earlier lines load as you near the top, and the line you're
 * reading stays put. The top edge fades while there's more above.
 */
export function ScrollLog({
  label,
  jumpLabel,
  className,
  contentClassName,
  history,
  overlay,
  children,
}: {
  label: string;
  jumpLabel?: string;
  className?: string;
  contentClassName?: string;
  history?: ScrollLogHistory;
  /** Laid over the log and fixed while it scrolls, in place of Jump to latest. */
  overlay?: ReactNode;
  children: ReactNode;
}) {
  const labels = useUiLabels();
  const resolvedJumpLabel = jumpLabel ?? labels.jumpToLatest;
  const viewport = useRef<HTMLDivElement>(null);
  return (
    <ScrollArea
      stickToEnd
      type="hover"
      className={cx("relative flex min-h-0 flex-1 flex-col", className)}
    >
      <ScrollAreaViewport
        ref={viewport}
        role="log"
        aria-label={label}
        aria-busy={history?.isLoading || undefined}
        className={cx(
          "size-full min-h-0 flex-1 overscroll-contain outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ui-primary",
          TOP_MASK,
        )}
      >
        <ScrollAreaContent
          className={cx("flex min-h-full flex-col", contentClassName)}
        >
          {history ? (
            <KeepPlace
              first={history.first}
              lineAttribute={history.lineAttribute}
              viewport={viewport}
            >
              {history.hasMore ? (
                <EarlierLines history={history} viewport={viewport} />
              ) : null}
              {children}
            </KeepPlace>
          ) : (
            children
          )}
        </ScrollAreaContent>
      </ScrollAreaViewport>
      <ScrollAreaScrollbar className="absolute inset-y-1 inset-e-0.5 z-20 flex w-2 touch-none opacity-0 transition-opacity duration-200 data-visible:opacity-100">
        <ScrollAreaThumb className="w-full rounded-full bg-[color-mix(in_oklch,var(--ui-soft),transparent_55%)]" />
      </ScrollAreaScrollbar>
      {overlay ?? (
        <ScrollAreaScrollToEnd
          aria-label={resolvedJumpLabel}
          className="absolute inset-s-1/2 bottom-3 z-20 inline-flex h-8 -translate-x-1/2 translate-y-3 scale-90 items-center gap-1.5 rounded-full ui-raised ps-2.5 pe-3.5 text-[0.8125rem] font-bold text-ui-ink opacity-0 transition-[opacity,translate,scale] duration-250 ease-[cubic-bezier(0.3,1.3,0.5,1)] hover:bg-ui-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary data-visible:translate-y-0 data-visible:scale-100 data-visible:opacity-100 motion-reduce:transition-none rtl:translate-x-1/2 [&:not([data-visible])]:pointer-events-none"
        >
          <ArrowDownIcon
            aria-hidden
            className="size-4 motion-safe:animate-ui-bob"
          />
          {resolvedJumpLabel}
        </ScrollAreaScrollToEnd>
      )}
    </ScrollArea>
  );
}

/**
 * A newest-first scroller that opens at the top, lets the caller jump back with
 * a controller, and exposes `onScroll` for hold-back / infinite paging.
 */
export function ScrollFeed({
  label,
  controller,
  viewportRef,
  onScroll,
  className,
  contentClassName,
  overlay,
  children,
}: {
  label: string;
  controller?: ScrollAreaController;
  viewportRef?: Ref<HTMLDivElement>;
  onScroll?: ComponentProps<typeof ScrollAreaViewport>["onScroll"];
  className?: string;
  contentClassName?: string;
  overlay?: ReactNode;
  children: ReactNode;
}) {
  return (
    <ScrollArea
      controller={controller}
      type="hover"
      className={cx("relative flex min-h-0 flex-1 flex-col", className)}
    >
      <ScrollAreaViewport
        ref={viewportRef}
        role="region"
        aria-label={label}
        onScroll={onScroll}
        className={cx(
          "size-full min-h-0 flex-1 overscroll-contain outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ui-primary",
          BOTH_MASK,
        )}
      >
        <ScrollAreaContent
          className={cx("flex min-h-full flex-col", contentClassName)}
        >
          {children}
        </ScrollAreaContent>
      </ScrollAreaViewport>
      <ScrollAreaScrollbar className="absolute inset-y-1 inset-e-0.5 z-20 flex w-2 touch-none opacity-0 transition-opacity duration-200 data-visible:opacity-100">
        <ScrollAreaThumb className="w-full rounded-full bg-[color-mix(in_oklch,var(--ui-soft),transparent_55%)]" />
      </ScrollAreaScrollbar>
      {overlay}
    </ScrollArea>
  );
}
