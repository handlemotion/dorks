/**
 * Every icon the app draws, from Central Icons, as the desktop's (packages/ui/src/lib/icons.ts): add a line when a new one is needed, never
 * another library's or a hand-drawn one. The floating chrome's glyphs are SF Symbols instead (`Glyph` in Glass.tsx).
 */
import type { ComponentType } from "react";
import type { SvgProps } from "react-native-svg";

export type AppIcon = ComponentType<SvgProps & { size?: number | string }>;

export { IconArrowDown as ArrowDown } from "central-icons-native/IconArrowDown";
export { IconArrowUp as ArrowUp } from "central-icons-native/IconArrowUp";
export { IconBell as Bell } from "central-icons-native/IconBell";
export { IconCheckmark1 as Check } from "central-icons-native/IconCheckmark1";
export { IconChevronLeftMedium as ChevronLeft } from "central-icons-native/IconChevronLeftMedium";
export { IconChevronRightMedium as ChevronRight } from "central-icons-native/IconChevronRightMedium";
export { IconCircle as Circle } from "central-icons-native/IconCircle";
export { IconCircleCheck as CircleCheck } from "central-icons-native/IconCircleCheck";
export { IconClock as Clock } from "central-icons-native/IconClock";
export { IconCloud as Cloud } from "central-icons-native/IconCloud";
export { IconChip as Cpu } from "central-icons-native/IconChip";
export { IconCreditCard1 as CreditCard } from "central-icons-native/IconCreditCard1";
export { IconDotGrid1x3Horizontal as Ellipsis } from "central-icons-native/IconDotGrid1x3Horizontal";
export { IconBranch as GitBranch } from "central-icons-native/IconBranch";
export { IconDifferenceModified as GitCompareArrows } from "central-icons-native/IconDifferenceModified";
export { IconMerged as GitMerge } from "central-icons-native/IconMerged";
export { IconPullRequest as GitPullRequest } from "central-icons-native/IconPullRequest";
export { IconPullRequestClosedSimple as GitPullRequestClosed } from "central-icons-native/IconPullRequestClosedSimple";
export { IconDraftSimple as GitPullRequestDraft } from "central-icons-native/IconDraftSimple";
export { IconKey1 as KeyRound } from "central-icons-native/IconKey1";
export { IconArrowBoxLeft as LogOut } from "central-icons-native/IconArrowBoxLeft";
export { IconEmail1 as Mail } from "central-icons-native/IconEmail1";
export { IconBubble2 as MessageCircle } from "central-icons-native/IconBubble2";
export { IconPin as Pin } from "central-icons-native/IconPin";
export { IconPlusMedium as Plus } from "central-icons-native/IconPlusMedium";
export { IconPuzzle as Puzzle } from "central-icons-native/IconPuzzle";
export { IconMagnifyingGlass as Search } from "central-icons-native/IconMagnifyingGlass";
export { IconSettingsGear1 as Settings } from "central-icons-native/IconSettingsGear1";
export { IconNote1 as StickyNote } from "central-icons-native/IconNote1";
export { IconExclamationTriangle as TriangleAlert } from "central-icons-native/IconExclamationTriangle";
export { IconUser as User } from "central-icons-native/IconUser";
export { IconCrossMedium as X } from "central-icons-native/IconCrossMedium";
export { IconStop as StopFilled } from "central-icons-native-filled/IconStop";
export { IconApple as AppleMark } from "central-icons-native/IconApple";
export { IconGithub as GithubMark } from "central-icons-native/IconGithub";
