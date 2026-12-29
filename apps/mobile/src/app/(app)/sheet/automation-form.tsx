import { AutomationFormSheetContent, type AutomationFormSheetContentProps } from "@/components/automations/AutomationSheets";
import { useSheetProps, useSheetRouteLifecycle } from "@/lib/sheetStore";

export default function AutomationFormSheetScreen() {
  const props = useSheetProps<AutomationFormSheetContentProps>("automationForm");
  const dismiss = useSheetRouteLifecycle("automationForm", props?.onClose);
  if (!props) return null;
  return <AutomationFormSheetContent {...props} onClose={dismiss} />;
}
