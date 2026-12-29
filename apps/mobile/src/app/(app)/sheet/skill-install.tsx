import { SkillInstallSheetContent, type SkillInstallSheetContentProps } from "@/components/plugins/PluginSheets";
import { useSheetProps, useSheetRouteLifecycle } from "@/lib/sheetStore";

export default function SkillInstallSheetScreen() {
  const props = useSheetProps<SkillInstallSheetContentProps>("skillInstall");
  const dismiss = useSheetRouteLifecycle("skillInstall", props?.onClose);
  if (!props) return null;
  return <SkillInstallSheetContent {...props} onClose={dismiss} />;
}
