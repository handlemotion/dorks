import { AutomationDetailSheetContent, type AutomationDetailSheetContentProps } from "@/components/automations/AutomationSheets";
import { useSheetProps, useSheetRouteLifecycle } from "@/lib/sheetStore";

export default function AutomationDetailSheetScreen() {
  const props = useSheetProps<AutomationDetailSheetContentProps>("automationDetail");
  const dismiss = useSheetRouteLifecycle("automationDetail", props?.onClose);
  if (!props) return null;
  return <AutomationDetailSheetContent {...props} onClose={dismiss} />;
}
