import {
  render as renderBare,
  type RenderOptions,
} from "@testing-library/react";
import { createElement, Fragment, type ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { SOURCE_LOCALE, type Locale } from "./locales";
import { messagesFor } from "./messages";
import { TranslatedUiLabels } from "./ui-labels";

/** Testing Library's `render`, for components that read messages. */
export function render(
  ui: ReactNode,
  {
    locale = SOURCE_LOCALE,
    wrapper: Wrapper = Fragment,
    ...options
  }: RenderOptions & { locale?: Locale } = {},
) {
  return renderBare(ui, {
    ...options,
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(IntlProvider, {
        locale,
        messages: messagesFor(locale),
        timeZone: "UTC",
        children: createElement(
          TranslatedUiLabels,
          null,
          createElement(Wrapper, null, children),
        ),
      }),
  });
}
