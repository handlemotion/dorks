/**
 * Every icon the app draws, from Central Icons, as the desktop's (packages/ui/src/lib/icons.ts): when a new one is needed, add a line and run
 * `node scripts/central-icons.mjs`; never
 * another library's or a hand-drawn one. The floating chrome's glyphs are SF Symbols instead (`Glyph` in Glass.tsx).
 */
import type { ComponentType } from "react";
import type { SvgProps } from "react-native-svg";

export type AppIcon = ComponentType<SvgProps & { size?: number | string }>;

export { IconArrowDown as ArrowDown } from "./central/outlined";
export { IconArrowUp as ArrowUp } from "./central/outlined";
export { IconArrowUpRight as ArrowUpRight } from "./central/outlined";
export { IconArrowRotateClockwise as RefreshCw } from "./central/outlined";
export { IconBell as Bell } from "./central/outlined";
export { IconBlocks as Blocks } from "./central/outlined";
export { IconPackage as Box } from "./central/outlined";
export { IconCheckmark1 as Check } from "./central/outlined";
export { IconChevronLeftMedium as ChevronLeft } from "./central/outlined";
export { IconChevronRightMedium as ChevronRight } from "./central/outlined";
export { IconCircle as Circle } from "./central/outlined";
export { IconCircleCheck as CircleCheck } from "./central/outlined";
export { IconClock as Clock } from "./central/outlined";
export { IconCloud as Cloud } from "./central/outlined";
export { IconChip as Cpu } from "./central/outlined";
export { IconCreditCard1 as CreditCard } from "./central/outlined";
export { IconDotGrid1x3Horizontal as Ellipsis } from "./central/outlined";
export { IconGauge as Gauge } from "./central/outlined";
export { IconServer1 as Server } from "./central/outlined";
export { IconBranch as GitBranch } from "./central/outlined";
export { IconDifferenceModified as GitCompareArrows } from "./central/outlined";
export { IconMerged as GitMerge } from "./central/outlined";
export { IconPullRequest as GitPullRequest } from "./central/outlined";
export { IconPullRequestClosedSimple as GitPullRequestClosed } from "./central/outlined";
export { IconDraftSimple as GitPullRequestDraft } from "./central/outlined";
export { IconKey1 as KeyRound } from "./central/outlined";
export { IconArrowBoxLeft as LogOut } from "./central/outlined";
export { IconEmail1 as Mail } from "./central/outlined";
export { IconBubble2 as MessageCircle } from "./central/outlined";
export { IconPin as Pin } from "./central/outlined";
export { IconPlusMedium as Plus } from "./central/outlined";
export { IconPuzzle as Puzzle } from "./central/outlined";
export { IconMagnifyingGlass as Search } from "./central/outlined";
export { IconSettingsGear1 as Settings } from "./central/outlined";
export { IconNote1 as StickyNote } from "./central/outlined";
export { IconExclamationTriangle as TriangleAlert } from "./central/outlined";
export { IconUser as User } from "./central/outlined";
export { IconCrossMedium as X } from "./central/outlined";
export { IconStop as StopFilled } from "./central/filled";
export { IconApple as AppleMark } from "./central/outlined";
export { IconGithub as GithubMark } from "./central/outlined";
export { IconSidebarHiddenLeftWide as SidebarLeft } from "./central/outlined";
export { IconSidebarHiddenRightWide as SidebarRight } from "./central/outlined";
export { IconHeartBeat as Activity } from "./central/outlined";
export { IconLayersThree as Layers } from "./central/outlined";
export { IconFoldersWorktrees as FolderTree } from "./central/outlined";
export { IconStudioDisplay as Monitor } from "./central/outlined";
export { IconPhone as Smartphone } from "./central/outlined";
export { IconPeople2 as Users } from "./central/outlined";
export { IconFileBend as File } from "./central/outlined";
export { IconChevronDownMedium as ChevronDown } from "./central/outlined";
