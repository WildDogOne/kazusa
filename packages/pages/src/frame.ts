import type { PortraitFrame } from "./portrait";

/** A portrait's frame from its own placement and its set's size. */
export function placedFrame(
  placement: PortraitFrame | undefined,
  size: readonly [number, number] | undefined,
  eyeline?: number,
): PortraitFrame {
  return {
    centre: placement?.centre,
    eyes: placement?.eyes ?? eyeline,
    height: size?.[1],
  };
}
