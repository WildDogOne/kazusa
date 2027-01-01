"use client";

import { createContext, use, type ReactNode } from "react";

export interface UiLabels {
  readonly cancel: string;
  readonly confirm: string;
  readonly close: string;
  readonly closeNamed: (name: string) => string;
  readonly dismiss: string;
  readonly notifications: string;
  readonly actions: string;
  readonly backTo: (label: string) => string;
  readonly saveChanges: string;
  readonly discard: string;
  readonly unsavedChanges: string;
  readonly jumpToLatest: string;
  readonly searchByName: string;
  readonly picked: string;
  readonly removeItem: (name: string) => string;
  readonly nobodyByThatName: string;
  readonly nothingByThatName: string;
  readonly nothingByThatNameYet: string;
  readonly typeToAddOne: string;
  readonly newItem: (query: string) => string;
  readonly clearField: (label: string) => string;
  readonly messageActions: string;
  readonly showAll: string;
  readonly showLess: string;
  readonly moreCount: (count: number) => string;
  readonly looking: string;
  readonly showField: (label: string) => string;
  readonly decreaseField: (label: string) => string;
  readonly increaseField: (label: string) => string;
  readonly previousMonth: string;
  readonly nextMonth: string;
}

export const DEFAULT_UI_LABELS: UiLabels = {
  cancel: "Cancel",
  confirm: "Confirm",
  close: "Close",
  closeNamed: (name) => `Close ${name.toLowerCase()}`,
  dismiss: "Dismiss",
  notifications: "Notifications",
  actions: "Actions",
  backTo: (label) => `Back to ${label.toLowerCase()}`,
  saveChanges: "Save changes",
  discard: "Discard",
  unsavedChanges: "Unsaved changes",
  jumpToLatest: "Jump to latest",
  searchByName: "Search by name",
  picked: "Picked",
  removeItem: (name) => `Remove ${name}`,
  nobodyByThatName: "Nobody by that name.",
  nothingByThatName: "Nothing by that name.",
  nothingByThatNameYet: "Nothing by that name yet.",
  typeToAddOne: "Type to add one.",
  newItem: (query) => `New “${query}”`,
  clearField: (label) => `Clear ${label.toLowerCase()}`,
  messageActions: "Message actions",
  showAll: "Show all",
  showLess: "Show less",
  moreCount: (count) => `${count} more`,
  looking: "Looking…",
  showField: (label) => `Show ${label.toLowerCase()}`,
  decreaseField: (label) => `Decrease ${label}`,
  increaseField: (label) => `Increase ${label}`,
  previousMonth: "Previous month",
  nextMonth: "Next month",
};

const UiLabelsContext = createContext<UiLabels>(DEFAULT_UI_LABELS);

export function UiLabelsProvider({
  value,
  children,
}: {
  value: UiLabels;
  children: ReactNode;
}) {
  return <UiLabelsContext value={value}>{children}</UiLabelsContext>;
}

export function useUiLabels(): UiLabels {
  return use(UiLabelsContext);
}
