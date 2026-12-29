export interface TalkTitleLabels {
  readonly talkingAt: (place: string) => string;
  readonly onTheWayTo: (place: string) => string;
}

const TALKING_AT = "Talking at ";
const ON_THE_WAY_TO = "On the way to ";

/**
 * Translates the backend's generated huddle titles ("Talking at <place>", "On
 * the way to <place>"), leaving custom chat titles untouched.
 */
export function formatTalkTitle(
  title: string,
  labels: TalkTitleLabels,
): string {
  if (title.startsWith(TALKING_AT) && title.length > TALKING_AT.length) {
    return labels.talkingAt(title.slice(TALKING_AT.length));
  }
  if (title.startsWith(ON_THE_WAY_TO) && title.length > ON_THE_WAY_TO.length) {
    return labels.onTheWayTo(title.slice(ON_THE_WAY_TO.length));
  }
  return title;
}
