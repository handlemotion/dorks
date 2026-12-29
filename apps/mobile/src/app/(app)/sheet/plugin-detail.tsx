import { PluginDetailSheetContent, type PluginDetailSheetContentProps } from "@/components/plugins/PluginSheets";
import { useSheetProps, useSheetRouteLifecycle } from "@/lib/sheetStore";

export default function PluginDetailSheetScreen() {
  const props = useSheetProps<PluginDetailSheetContentProps>("pluginDetail");
  const dismiss = useSheetRouteLifecycle("pluginDetail", props?.onClose);
  if (!props) return null;
  return <PluginDetailSheetContent {...props} onClose={dismiss} />;
}
